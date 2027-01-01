import { useCallback, useEffect, useState } from "react";
import { strToU8, zipSync } from "fflate";
import {
  AlertCircle, CheckCircle2, Download, FolderOpen, Info, LayoutGrid, Loader2, Lock, Monitor, Sun,
  RotateCcw, Save, Shield, SlidersHorizontal, Sparkles, Trash2, Wand2, Zap,
} from "lucide-react";
import {
  discordLogin, fivemSkyInstall, fivemSkyReadBase, fivemSkyRestore, fivemSkyStatus, isNative,
  openFivemFolder, saveFivemPackZip, uninstallFivemPack,
  type NativeFivemSkyFile, type NativeFivemSkyStatus,
} from "@/lib/tauri-bridge";
import { loginWithDiscord } from "@/hooks/use-auth";
import { apiUrl } from "@/lib/api-base";
import { getNativeAuthHeaders } from "@/lib/queryClient";
import { AppLayout } from "@/components/layout/app-layout";
import GraphicsStudioReleasePanel from "@/components/graphics-studio/GraphicsStudioReleasePanel";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { showLoginError, showLoginSuccess } from "@/lib/auth-feedback";
import {
  buildLocalLooks, cloneLook, DEFAULT_LOOK, LOOK_CATEGORIES, LOOK_CATEGORY_LABELS, LOOK_COLOR_KEYS,
  LOOK_COLOR_LABELS, LOOK_LIBRARY, LOOK_MOMENT_LABELS, LOOK_MOMENTS, LOOK_SLIDERS, lookColorsAtHour,
  mixHex, MOMENT_HOURS, NEUTRAL_SLIDERS, patchTimecycleXml, sanitizeLook,
  type GraphicsLook, type LookCategory, type LookColorKey, type LookMomentKey,
} from "@shared/graphics-look";

// ── Small helpers ─────────────────────────────────────────────────────────────
const CURRENT_KEY = "og_graphics_look_v1";
const SAVED_KEY = "og_graphics_my_looks_v1";
const MAX_SAVED = 24;

function loadJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is full or blocked. The look still works until the app closes.
  }
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : typeof error === "string" ? error : "Something went wrong.";

const formatHour = (hour: number) => {
  const whole = Math.floor(hour);
  return `${String(whole).padStart(2, "0")}:${String(Math.round((hour - whole) * 60)).padStart(2, "0")}`;
};

const alphaHex = (alpha: number) =>
  Math.round(Math.min(1, Math.max(0, alpha)) * 255).toString(16).padStart(2, "0");

type Notice = { kind: "ok" | "error" | "info"; text: string };

const primaryBtn =
  "flex items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40";
const ghostBtn =
  "flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-bold text-zinc-200 transition-colors hover:border-red-500/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-40";
const chip = (active: boolean) =>
  cn(
    "rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
    active ? "border-red-500 bg-red-500/15 text-red-300" : "border-white/10 text-zinc-400 hover:border-red-500/40 hover:text-zinc-200",
  );
const card = "rounded-2xl border border-white/10 bg-[#0b0b0c]";

// ── Building the files for a look ─────────────────────────────────────────────
function buildSkyFiles(base: NativeFivemSkyFile[], look: GraphicsLook) {
  const files: NativeFivemSkyFile[] = [];
  let settings = 0;
  let skipped = 0;
  for (const file of base) {
    try {
      const result = patchTimecycleXml(file.content, look);
      files.push({ name: file.name, content: result.xml });
      settings += result.settingsChanged;
    } catch {
      // Not a weather sky file in the expected shape. It is left exactly as it is and counted.
      skipped++;
    }
  }
  if (!files.length) {
    throw new Error("None of FiveM's sky files on this PC could be read as weather sky files, so nothing was changed.");
  }
  if (!settings) throw new Error("This look changes nothing in your current sky files, so nothing was changed.");
  return { files, settings, skipped };
}

/** A pack that removed clouds leaves nothing for the Clouds slider to scale. */
function cloudNote(base: NativeFivemSkyFile[], look: GraphicsLook): string {
  if (look.cloudAmount <= 0) return "";
  const clear = base.find((file) => /^w_(extrasunny|clear)\.xml$/i.test(file.name));
  const row = clear?.content.match(/<sky_cloud_density_mult>([^<]*)</);
  const noClouds = !!row && row[1].trim().split(/\s+/).every((value) => Number(value) === 0);
  return noClouds
    ? "Note: your current sky files have clouds switched off (a pack installed earlier removed them), so the Clouds slider has nothing to scale."
    : "";
}

function buildReadme(look: GraphicsLook): string {
  return [
    `OPTI GODS - FiveM look: ${look.name}`,
    `Made ${new Date().toISOString().split("T")[0]} with the Opti Gods Graphics Pack Maker (optigods.com)`,
    "",
    "WHAT THIS IS",
    "FiveM's own weather sky files from the PC that made this pack, with the sky, sun, cloud,",
    "haze, light and image settings changed. Nothing else is in the pack.",
    "",
    "INSTALL",
    "1. Close FiveM.",
    "2. Open %LOCALAPPDATA%\\FiveM\\FiveM.app\\citizen\\common\\data\\timecycle",
    "3. Copy the w_*.xml files in that folder somewhere safe first. They are your originals.",
    "4. Copy the files from this ZIP's citizen\\common\\data\\timecycle folder over them.",
    "5. Start FiveM.",
    "",
    "REMOVE",
    "Copy your saved originals back into the same folder.",
    "",
    "GOOD TO KNOW",
    "- The server still controls the time of day and the weather.",
    "- A FiveM update can replace these files. Copy them in again if the look disappears.",
  ].join("\r\n");
}

function describeStatus(native: boolean, status: NativeFivemSkyStatus | null): Notice {
  if (!native) {
    return {
      kind: "info",
      text: "Website preview. Installing and exporting need the Opti Gods Windows app, because a look is applied to the sky files already on your PC.",
    };
  }
  if (!status) return { kind: "info", text: "Checking FiveM…" };
  if (!status.fivem_found) return { kind: "error", text: status.message || "FiveM was not found on this PC." };
  if (status.fivem_running) {
    return { kind: "error", text: "FiveM is open. Close it before you install a look or take one out." };
  }
  if (status.installed_pack) {
    return {
      kind: "ok",
      text:
        `In the game now: ${status.installed_pack} (${status.installed_files} weather files).` +
        (status.replaced ? " Some files were replaced by something else since. Install again to cover them." : ""),
    };
  }
  if (status.replaced) {
    return {
      kind: "info",
      text: "FiveM replaced the sky files since your last install (this happens after FiveM updates). Install the look again.",
    };
  }
  return { kind: "info", text: `FiveM found: ${status.files.length} weather sky files ready. No Opti Gods look is installed.` };
}

// ── Sky preview ───────────────────────────────────────────────────────────────
// Fixed positions so the stars and clouds do not jump between renders.
const STARS = Array.from({ length: 46 }, (_, i) => ({
  x: (i * 73 + 11) % 100,
  y: (i * 37 + 5) % 58,
  size: 1 + (i % 3) * 0.6,
  dim: 0.45 + ((i * 17) % 50) / 100,
}));
const CLOUDS = [
  { x: 10, y: 24, w: 26, h: 7 },
  { x: 44, y: 14, w: 32, h: 8 },
  { x: 68, y: 32, w: 24, h: 6 },
  { x: 28, y: 40, w: 20, h: 5 },
  { x: 82, y: 18, w: 16, h: 5 },
];
const SKYLINE =
  "M0 60V40H14V32H26V40H34V24H50V40H60V34H72V20H88V40H100V28H110V40H128V36H136V16H154V40H164V30H178V40H188V26H200V40H216V34H226V40H238V22H254V40H264V30H276V40H292V36H302V40H316V18H332V40H342V28H356V40H372V34H384V40H400V60Z";

function Palm({ x, scale = 1 }: { x: number; scale?: number }) {
  return (
    <g transform={`translate(${x} 60) scale(${scale})`} stroke="#050506" strokeLinecap="round" fill="none">
      <path d="M0 0C1 -14 -1 -28 2 -40" strokeWidth="2.6" />
      <path
        d="M2 -40q-9 -7 -19 -1M2 -40q-7 -11 -16 -10M2 -40q2 -11 12 -12M2 -40q10 -6 19 1M2 -40q8 0 14 8M2 -40q-7 1 -12 9"
        strokeWidth="2.2"
      />
    </g>
  );
}

/** An approximation of the look. The game adds its own lighting, clouds and weather. */
function SkyPreview({ look, hour, detail = true, className }: {
  look: GraphicsLook;
  hour: number;
  detail?: boolean;
  className?: string;
}) {
  const colors = lookColorsAtHour(look, hour);
  const h = ((hour % 24) + 24) % 24;
  // The sun is up from 05:30 to 20:30 and follows an arc. The clock, not the look, moves it.
  const dayT = (h - 5.5) / 15;
  const sunUp = dayT > 0 && dayT < 1;
  const discX = sunUp ? 8 + dayT * 84 : 74;
  const discY = sunUp ? 80 - Math.sin(dayT * Math.PI) * 64 : 20;
  const discSize = 3.5 + (sunUp ? look.sunSize : look.moonSize) * 0.07;
  const glow = 10 + look.sunGlow * 0.6 + look.bloom * 0.2;
  const cloudOpacity = Math.min(0.9, (look.cloudAmount / 100) * 1.1);
  return (
    <div
      className={cn("relative overflow-hidden bg-black", className)}
      style={{
        filter: `saturate(${0.55 + (look.saturation / 100) * 0.9}) brightness(${0.8 + (look.brightness / 100) * 0.4})`,
      }}
    >
      <div
        className="absolute inset-0"
        style={{ background: `linear-gradient(to bottom, ${colors.zenith} 0%, ${colors.mid} 52%, ${colors.horizon} 88%)` }}
      />
      {detail && colors.night > 0.05 && look.stars > 0 && (
        <div className="absolute inset-0" style={{ opacity: colors.night * Math.min(1, look.stars / 50) }}>
          {STARS.map((star, i) => (
            <span
              key={i}
              className="absolute rounded-full bg-zinc-100"
              style={{ left: `${star.x}%`, top: `${star.y}%`, width: star.size, height: star.size, opacity: star.dim }}
            />
          ))}
        </div>
      )}
      <div
        className="absolute rounded-full"
        style={{
          left: `${discX}%`,
          top: `${discY}%`,
          width: `${discSize}%`,
          aspectRatio: "1",
          transform: "translate(-50%, -50%)",
          background: sunUp ? colors.sun : mixHex(colors.sun, "#ffffff", 0.3),
          boxShadow: sunUp
            ? `0 0 ${detail ? glow : glow * 0.4}px ${detail ? glow * 0.45 : glow * 0.15}px ${colors.sun}cc`
            : `0 0 10px 1px ${colors.sun}66`,
        }}
      />
      {detail && cloudOpacity > 0.02 &&
        CLOUDS.map((cloud, i) => (
          <div
            key={i}
            className="absolute rounded-full"
            style={{
              left: `${cloud.x}%`,
              top: `${cloud.y}%`,
              width: `${cloud.w}%`,
              height: `${cloud.h}%`,
              background: colors.clouds,
              opacity: cloudOpacity * (0.7 + (i % 3) * 0.15),
              filter: "blur(6px)",
            }}
          />
        ))}
      <div
        className="absolute inset-x-0 bottom-0 h-[55%]"
        style={{ background: `linear-gradient(to top, ${colors.fog}${alphaHex((look.haze / 100) * 0.85)} 0%, ${colors.fog}00 100%)` }}
      />
      <svg viewBox="0 0 400 60" preserveAspectRatio="none" className="absolute inset-x-0 bottom-0 h-[24%] w-full" aria-hidden>
        <path d={SKYLINE} fill="#050506" />
        <Palm x={44} />
        <Palm x={206} scale={0.8} />
        <Palm x={348} scale={1.1} />
      </svg>
    </div>
  );
}

function LookCard({ look, active, badge, onPick, onDelete }: {
  look: GraphicsLook;
  active: boolean;
  badge?: string;
  onPick: () => void;
  onDelete?: () => void;
}) {
  return (
    <div className="relative">
      <button
        type="button"
        data-testid={`card-look-${look.id}`}
        onClick={onPick}
        className={cn(
          "block w-full overflow-hidden rounded-xl border bg-[#0b0b0c] text-left transition-colors",
          active ? "border-red-500 ring-1 ring-red-500/40" : "border-white/10 hover:border-red-500/50",
        )}
      >
        <SkyPreview look={look} hour={MOMENT_HOURS[look.heroMoment]} detail={false} className="aspect-[16/8]" />
        <div className="p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-sm font-bold text-white">{look.name}</p>
            {badge && (
              <span className="shrink-0 rounded border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-red-400">
                {badge}
              </span>
            )}
          </div>
          <p className="mt-1 line-clamp-2 min-h-[2.4em] text-[11px] leading-snug text-zinc-500">{look.tagline}</p>
        </div>
      </button>
      {onDelete && (
        <button
          type="button"
          data-testid={`button-delete-look-${look.id}`}
          onClick={onDelete}
          title="Delete this saved look"
          className="absolute right-2 top-2 rounded-lg border border-white/10 bg-black/70 p-1.5 text-zinc-300 transition-colors hover:border-red-500/60 hover:text-red-400"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

function NoticeBox({ notice, testId }: { notice: Notice; testId: string }) {
  const Icon = notice.kind === "error" ? AlertCircle : notice.kind === "ok" ? CheckCircle2 : Info;
  return (
    <div
      data-testid={testId}
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed",
        notice.kind === "error" && "border-red-500/40 bg-red-500/10 text-red-200",
        notice.kind === "ok" && "border-red-500/25 bg-[#120708] text-zinc-200",
        notice.kind === "info" && "border-white/10 bg-white/[0.03] text-zinc-400",
      )}
    >
      <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", notice.kind === "info" ? "text-zinc-500" : "text-red-400")} />
      <span>{notice.text}</span>
    </div>
  );
}

const lockBadge = (look: GraphicsLook) =>
  look.lockMoment === "none" ? undefined : `Always ${LOOK_MOMENT_LABELS[look.lockMoment].toLowerCase()}`;

// ── ReShade presets (unchanged downloads) ─────────────────────────────────────
const RESHADE_PRESETS = [
  {
    id: "mylik", file: "/reshade-presets/mylik.ini", name: "mylik",
    label: "leaq's Daily Driver",
    badge: "Personal", badgeCls: "bg-red-500/15 border-red-500/25 text-red-400",
    btnCls: "bg-red-600 hover:bg-red-500",
    desc: "Exact ReShade leaq runs for FiveM — DPX colour grading, Technicolor2, LumaSharpen, and a custom crosshair. Sharpest without looking over-processed.",
    techniques: "DPX · Technicolor2 · LumaSharpen · xhair",
    perf: "Low impact", perfCls: "bg-emerald-500/15 border-emerald-500/20 text-emerald-400",
  },
  {
    id: "15", file: "/reshade-presets/15.ini", name: "15",
    label: "15 — Sharp & Clean",
    badge: "Balanced", badgeCls: "bg-emerald-500/15 border-emerald-500/25 text-emerald-400",
    btnCls: "bg-emerald-600 hover:bg-emerald-500",
    desc: "LumaSharpen + CAS double-sharpen with Technicolor2 colour boost. Clean look with a green-circle crosshair. Good all-rounder for daytime RP.",
    techniques: "LumaSharpen · Technicolor2 · CAS · xhair",
    perf: "Very low impact", perfCls: "bg-emerald-500/15 border-emerald-500/20 text-emerald-400",
  },
  {
    id: "Aeirdv2", file: "/reshade-presets/Aeirdv2.ini", name: "Aeirdv2",
    label: "Aeird v2 — Full Cinematic",
    badge: "Cinematic", badgeCls: "bg-amber-500/15 border-amber-500/25 text-amber-400",
    btnCls: "bg-amber-600 hover:bg-amber-500",
    desc: "Full cinematic stack: DPX, FilmicSharpen, Vignette, Technicolor2. The heaviest of the four. Suited to recording and screenshots.",
    techniques: "DPX · FilmicSharpen · Vignette · Technicolor2",
    perf: "Moderate impact", perfCls: "bg-amber-500/15 border-amber-500/20 text-amber-400",
  },
  {
    id: "bango_rs", file: "/reshade-presets/bango_rs.ini", name: "bango_rs",
    label: "Bango RS — Minimal",
    badge: "Lightweight", badgeCls: "bg-blue-500/15 border-blue-500/25 text-blue-400",
    btnCls: "bg-blue-600 hover:bg-blue-500",
    desc: "Curves + Technicolor2 + LumaSharpen only — the lightest of the four. Subtle colour correction. Best for low-end GPUs.",
    techniques: "Curves · Technicolor2 · LumaSharpen · xhair",
    perf: "Minimal impact", perfCls: "bg-blue-500/15 border-blue-500/20 text-blue-400",
  },
];

// ── Discord Gate ──────────────────────────────────────────────────────────────
type GateState = "checking" | "granted" | "not_logged_in" | "not_granted";

function DiscordGate({ notGranted = false }: { notGranted?: boolean }) {
  const [loading, setLoading] = useState(false);

  const handleLogin = useCallback(async () => {
    if (loading) return;
    setLoading(true);
    try {
      if (isNative()) {
        const cfgRes = await fetch(apiUrl("/api/auth/discord/config"));
        if (!cfgRes.ok) throw new Error("Discord login is unavailable right now.");
        const { clientId } = await cfgRes.json();
        await discordLogin(clientId);
        showLoginSuccess("Discord");
      } else {
        loginWithDiscord();
      }
    } catch (error) {
      showLoginError(error);
      setLoading(false);
    }
  }, [loading]);

  return (
    <div className="min-h-[70vh] flex items-center justify-center">
      <div className="w-80 rounded-2xl border border-red-500/20 bg-[#0a0a0a] shadow-2xl shadow-red-900/20 p-8 text-center">
        <div className="w-14 h-14 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto mb-5">
          <Lock className="w-6 h-6 text-red-500" />
        </div>
        <p className="text-[10px] uppercase tracking-[0.2em] text-red-500 font-bold mb-1">Restricted Access</p>
        <h2 className="text-xl font-display font-black text-white mb-1">Graphics Studio</h2>
        {notGranted ? (
          <>
            <p className="text-xs text-zinc-400 mb-3">You're logged in but haven't been granted access yet.</p>
            <p className="text-xs text-zinc-500 mb-6">
              Contact the admin to have your Discord account added to the allowlist,
              or grant yourself access in the Admin Panel → Graphics Studio tab.
            </p>
          </>
        ) : (
          <>
            <p className="text-xs text-zinc-400 mb-3">This feature is granted per-user by admins.</p>
            <p className="text-xs text-zinc-500 mb-6">
              You must be logged in with the Discord account that has been granted access.
              If you believe you have access, log out and log back in via Discord.
            </p>
            <button
              data-testid="button-graphics-discord-login"
              onClick={handleLogin}
              disabled={loading}
              className="block w-full bg-[#5865F2] hover:bg-[#4752c4] disabled:opacity-60 text-white font-bold rounded-xl py-2.5 text-sm transition-colors"
            >
              {loading ? "Opening Discord…" : "Log in with Discord"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function GateChecking() {
  return (
    <div className="min-h-[70vh] flex items-center justify-center">
      <div className="flex flex-col items-center gap-3 text-zinc-500">
        <div className="w-6 h-6 border-2 border-zinc-700 border-t-red-500 rounded-full animate-spin" />
        <p className="text-xs">Checking access…</p>
      </div>
    </div>
  );
}

// ── Pack Maker ────────────────────────────────────────────────────────────────
export type PackMakerTab = "realistic" | "realistic-builder" | "looks" | "ai" | "tune" | "reshade" | "info";

const TABS: Array<{ id: PackMakerTab; label: string; icon: typeof Info }> = [
  { id: "realistic", label: "Realistic sky packs", icon: Sun },
  { id: "realistic-builder", label: "Build a realistic pack", icon: Sparkles },
  { id: "looks", label: "Looks", icon: LayoutGrid },
  { id: "ai", label: "AI assistant", icon: Wand2 },
  { id: "tune", label: "Fine-tune", icon: SlidersHorizontal },
  { id: "reshade", label: "ReShade presets", icon: Monitor },
  { id: "info", label: "How it works", icon: Info },
];

const IDEA_EXAMPLES = [
  "GTA 6 Vice City sunset with pink clouds",
  "always purple night full of stars",
  "clean bright blue, no clouds, no haze",
  "blood red horror sky",
  "foggy green swamp morning",
  "golden hour forever",
];

const HOW_IT_WORKS: Array<{ title: string; body: string }> = [
  {
    title: "What a look changes",
    body: "FiveM reads its sky from its own weather files (citizen\\common\\data\\timecycle\\w_<weather>.xml). A look rewrites numbers inside those files: the sky colours, the sun and its light, cloud and haze colour and amount, bloom, saturation, brightness, stars and the moon. Everything else in the files stays exactly as it was.",
  },
  {
    title: "Install and take out",
    body: "Close FiveM, then press Install in FiveM. The app first saves the files that are there now, swaps in the edited ones, and reads them back to check they landed. Take pack out puts your saved files back. Installing a second look starts from your saved files again, so looks never pile up on each other.",
  },
  {
    title: "It works on top of what you have",
    body: "A look recolours the sky files that are on your PC right now, including ones from another graphics pack. If that pack removed clouds, the Clouds slider has nothing to scale. The amount sliders are multiples of what your files already use: 50 changes nothing, 100 doubles it.",
  },
  {
    title: "What it cannot do",
    body: "The server still decides the time of day and the weather. \"Always sunset\" gives every hour the sunset sky and light, but the sun and moon keep moving with the server's clock. A look does not add new textures, and it does not change other players' screens.",
  },
  {
    title: "After a FiveM update",
    body: "FiveM updates can replace its sky files. When that happens this tab tells you, and installing the look again brings it back. Storm, fog and snow weathers take a look at half strength so they still look like themselves.",
  },
  {
    title: "The preview is a guide",
    body: "The picture on the right shows the colours a look will use at each hour. The game adds its own lighting, clouds and weather on top, so check the result in FiveM before you share a pack.",
  },
];

export function GraphicsPackMaker({ initialTab = "looks" }: { initialTab?: PackMakerTab }) {
  const native = isNative();
  const [tab, setTab] = useState<PackMakerTab>(initialTab);
  const [look, setLook] = useState<GraphicsLook>(() => {
    const saved = loadJson(CURRENT_KEY);
    return saved ? sanitizeLook(saved) : cloneLook(DEFAULT_LOOK);
  });
  const [hour, setHour] = useState(() => MOMENT_HOURS[look.heroMoment]);
  const [category, setCategory] = useState<LookCategory | "all" | "mine">("all");
  const [myLooks, setMyLooks] = useState<GraphicsLook[]>(() => {
    const saved = loadJson(SAVED_KEY);
    return Array.isArray(saved) ? saved.slice(0, MAX_SAVED).map((entry) => sanitizeLook(entry)) : [];
  });
  const [status, setStatus] = useState<NativeFivemSkyStatus | null>(null);
  const [busy, setBusy] = useState<"" | "install" | "restore" | "export" | "cleanup">("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [idea, setIdea] = useState("");
  const [ideaBusy, setIdeaBusy] = useState(false);
  const [ideaLooks, setIdeaLooks] = useState<GraphicsLook[]>([]);
  const [ideaSource, setIdeaSource] = useState<"ai" | "local" | null>(null);

  useEffect(() => saveJson(CURRENT_KEY, look), [look]);
  useEffect(() => saveJson(SAVED_KEY, myLooks), [myLooks]);

  const refreshStatus = useCallback(() => {
    if (!isNative()) return;
    fivemSkyStatus()
      .then(setStatus)
      .catch((error) => setNotice({ kind: "error", text: errorText(error) }));
  }, []);

  useEffect(() => {
    refreshStatus();
    window.addEventListener("focus", refreshStatus);
    return () => window.removeEventListener("focus", refreshStatus);
  }, [refreshStatus]);

  const pickLook = (source: GraphicsLook) => {
    setLook(cloneLook(source));
    setHour(MOMENT_HOURS[source.heroMoment]);
    setNotice(null);
  };
  const update = (patch: Partial<GraphicsLook>) => setLook((current) => ({ ...current, ...patch }));
  const setColor = (moment: LookMomentKey, key: LookColorKey, hex: string) =>
    setLook((current) => ({
      ...current,
      moments: { ...current.moments, [moment]: { ...current.moments[moment], [key]: hex } },
    }));

  const handleInstall = async () => {
    setBusy("install");
    setNotice(null);
    try {
      const base = await fivemSkyReadBase();
      const built = buildSkyFiles(base, look);
      const result = await fivemSkyInstall(look.name, built.files);
      setStatus(result);
      setNotice({
        kind: "ok",
        text: [
          `${look.name} is installed: ${built.files.length} weather files, ${built.settings} settings changed.`,
          "Your originals are saved. Start FiveM to see it.",
          built.skipped ? `${built.skipped} files were skipped because they are not in the expected format.` : "",
          cloudNote(base, look),
        ].filter(Boolean).join(" "),
      });
    } catch (error) {
      setNotice({ kind: "error", text: errorText(error) });
      refreshStatus();
    } finally {
      setBusy("");
    }
  };

  const handleRestore = async () => {
    setBusy("restore");
    setNotice(null);
    try {
      const result = await fivemSkyRestore();
      setStatus(result);
      setNotice({ kind: "ok", text: result.message });
    } catch (error) {
      setNotice({ kind: "error", text: errorText(error) });
      refreshStatus();
    } finally {
      setBusy("");
    }
  };

  const handleExport = async () => {
    setBusy("export");
    setNotice(null);
    try {
      const base = await fivemSkyReadBase();
      const built = buildSkyFiles(base, look);
      const entries: Record<string, Uint8Array> = { "README.txt": strToU8(buildReadme(look)) };
      for (const file of built.files) entries[`citizen/common/data/timecycle/${file.name}`] = strToU8(file.content);
      const savedAs = await saveFivemPackZip(look.name, zipSync(entries, { level: 6 }));
      setNotice({ kind: "ok", text: `Saved to your Downloads folder as ${savedAs}. Nothing in FiveM was changed.` });
    } catch (error) {
      setNotice({ kind: "error", text: errorText(error) });
    } finally {
      setBusy("");
    }
  };

  const handleOpenFolder = () => {
    openFivemFolder().catch((error) => setNotice({ kind: "error", text: errorText(error) }));
  };

  const handleOldCleanup = async () => {
    setBusy("cleanup");
    setNotice(null);
    try {
      const result = await uninstallFivemPack();
      setNotice({ kind: "ok", text: `Old Pack Maker files were removed. ${result.message}` });
    } catch (error) {
      setNotice({ kind: "info", text: errorText(error) });
    } finally {
      setBusy("");
    }
  };

  const handleIdea = async (text = idea) => {
    const description = text.trim();
    if (!description || ideaBusy) return;
    setIdea(description);
    setIdeaBusy(true);
    try {
      const response = await fetch(apiUrl("/api/ai/graphics-looks"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getNativeAuthHeaders() },
        body: JSON.stringify({ description, count: 6 }),
      });
      const data = (await response.json()) as { looks?: unknown[]; source?: string };
      if (!response.ok || !Array.isArray(data.looks) || !data.looks.length) throw new Error("No looks came back.");
      setIdeaLooks(data.looks.map((entry, index) => sanitizeLook({ ...(entry as object), id: `idea-${index + 1}`, category: "custom" })));
      setIdeaSource(data.source === "ai" ? "ai" : "local");
    } catch {
      // The AI service did not answer. The built-in rules still turn the idea into six looks,
      // and the label under the results says which one made them.
      setIdeaLooks(buildLocalLooks(description, 6));
      setIdeaSource("local");
    } finally {
      setIdeaBusy(false);
    }
  };

  const saveToMyLooks = () => {
    const entry: GraphicsLook = {
      ...cloneLook(look),
      id: `my-${Date.now().toString(36)}`,
      category: "custom",
      tagline: look.tagline || "Saved look",
    };
    setMyLooks((current) => [entry, ...current.filter((saved) => saved.name !== entry.name)].slice(0, MAX_SAVED));
    setNotice({ kind: "ok", text: `${entry.name} was saved to My looks.` });
  };

  const visibleLooks =
    category === "mine" ? myLooks : category === "all" ? LOOK_LIBRARY : LOOK_LIBRARY.filter((entry) => entry.category === category);
  const statusNotice = describeStatus(native, status);
  const working = busy !== "";
  const canWrite = native && !working && status?.fivem_found !== false;
  const showStudio = tab === "looks" || tab === "ai" || tab === "tune";

  return (
    <div className="w-full px-4 py-6 space-y-5">
      {/* Header */}
      <div>
        <div className="flex items-center gap-2 mb-1">
          <span className="text-[10px] uppercase tracking-[0.2em] text-red-500 font-bold">Opti Gods</span>
          <span className="text-zinc-700">·</span>
          <span className="text-[10px] uppercase tracking-[0.15em] text-zinc-600 font-bold">Graphics Studio</span>
        </div>
        <h1 className="text-3xl font-display font-black text-white mb-1">
          FiveM <span className="text-red-500">Graphics Pack Maker</span>
        </h1>
        <p className="text-sm text-zinc-400">
          Recolour FiveM's own sky files: sky, sun, clouds, haze, light and bloom. Your originals are saved and one click puts them back.
        </p>
      </div>

      {/* Tab bar */}
      <div className="flex gap-1 border-b border-white/5 overflow-x-auto">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            data-testid={`tab-fivem-${id}`}
            onClick={() => setTab(id)}
            className={cn(
              "flex items-center gap-2 px-4 py-2.5 text-sm font-semibold transition-colors border-b-2 -mb-px shrink-0",
              tab === id ? "text-red-400 border-red-500" : "text-zinc-500 border-transparent hover:text-zinc-300",
            )}
          >
            <Icon className="w-4 h-4" />
            {label}
          </button>
        ))}
      </div>

      {showStudio && (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
          <div className="min-w-0 space-y-5">
            {/* ── Looks ── */}
            {tab === "looks" && (
              <section className="space-y-4">
                <div className="flex flex-wrap gap-2">
                  <button type="button" data-testid="chip-looks-all" className={chip(category === "all")} onClick={() => setCategory("all")}>
                    All {LOOK_LIBRARY.length}
                  </button>
                  {LOOK_CATEGORIES.filter((entry) => entry !== "custom").map((entry) => (
                    <button
                      key={entry}
                      type="button"
                      data-testid={`chip-looks-${entry}`}
                      className={chip(category === entry)}
                      onClick={() => setCategory(entry)}
                    >
                      {LOOK_CATEGORY_LABELS[entry]}
                    </button>
                  ))}
                  <button type="button" data-testid="chip-looks-mine" className={chip(category === "mine")} onClick={() => setCategory("mine")}>
                    My looks {myLooks.length}
                  </button>
                </div>
                {visibleLooks.length === 0 ? (
                  <div className={cn(card, "px-5 py-8 text-center text-sm text-zinc-500")}>
                    No saved looks yet. Pick a look, change it in Fine-tune, then press Save to my looks.
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3 xl:grid-cols-3 2xl:grid-cols-4">
                    {visibleLooks.map((entry) => (
                      <LookCard
                        key={entry.id}
                        look={entry}
                        active={look.id === entry.id}
                        badge={lockBadge(entry)}
                        onPick={() => pickLook(entry)}
                        onDelete={
                          category === "mine"
                            ? () => setMyLooks((current) => current.filter((saved) => saved.id !== entry.id))
                            : undefined
                        }
                      />
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* ── AI assistant ── */}
            {tab === "ai" && (
              <section className="space-y-4">
                <div className={cn(card, "p-5 space-y-3")}>
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-red-400" />
                    <h2 className="text-base font-display font-black text-white">Describe the sky you want</h2>
                  </div>
                  <p className="text-xs text-zinc-500">
                    Any idea works: a colour, a mood, a time of day, a place. You get six different looks back. Say "always" or "forever" to keep one sky all day.
                  </p>
                  <textarea
                    data-testid="input-graphics-idea"
                    value={idea}
                    onChange={(event) => setIdea(event.target.value.slice(0, 500))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) void handleIdea();
                    }}
                    rows={3}
                    placeholder="Example: Vice City sunset, hot pink horizon, purple sky, pink clouds, soft glow"
                    className="w-full resize-none rounded-xl border border-white/10 bg-black px-3 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-red-500/60 focus:outline-none"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="button-graphics-idea"
                      onClick={() => void handleIdea()}
                      disabled={ideaBusy || !idea.trim()}
                      className={primaryBtn}
                    >
                      {ideaBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
                      {ideaBusy ? "Designing six looks…" : "Make six looks"}
                    </button>
                    <span className="text-[11px] text-zinc-600">{idea.length}/500</span>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {IDEA_EXAMPLES.map((example) => (
                      <button
                        key={example}
                        type="button"
                        data-testid={`chip-idea-${example.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`}
                        className={chip(false)}
                        disabled={ideaBusy}
                        onClick={() => void handleIdea(example)}
                      >
                        {example}
                      </button>
                    ))}
                  </div>
                </div>
                {ideaLooks.length > 0 && (
                  <>
                    <p data-testid="text-idea-source" className="text-xs text-zinc-500">
                      {ideaSource === "ai"
                        ? "Designed by the AI from your idea. Pick one to preview it, then fine-tune or install it."
                        : "The AI service did not answer, so the built-in rules made these from your idea. Pick one to preview it, then fine-tune or install it."}
                    </p>
                    <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
                      {ideaLooks.map((entry) => (
                        <LookCard
                          key={entry.id}
                          look={entry}
                          active={look.id === entry.id && look.name === entry.name}
                          badge={lockBadge(entry)}
                          onPick={() => pickLook(entry)}
                        />
                      ))}
                    </div>
                  </>
                )}
              </section>
            )}

            {/* ── Fine-tune ── */}
            {tab === "tune" && (
              <section className="space-y-4">
                <div className={cn(card, "p-5 space-y-3")}>
                  <h2 className="text-base font-display font-black text-white">Time of day</h2>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" data-testid="chip-lock-none" className={chip(look.lockMoment === "none")} onClick={() => update({ lockMoment: "none" })}>
                      Follows the clock
                    </button>
                    {LOOK_MOMENTS.map((moment) => (
                      <button
                        key={moment}
                        type="button"
                        data-testid={`chip-lock-${moment}`}
                        className={chip(look.lockMoment === moment)}
                        onClick={() => {
                          update({ lockMoment: moment, heroMoment: moment });
                          setHour(MOMENT_HOURS[moment]);
                        }}
                      >
                        Always {LOOK_MOMENT_LABELS[moment].toLowerCase()}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-zinc-500">
                    "Always" gives every hour the same sky and light. The sun and moon still move with the server's clock.
                  </p>
                </div>

                <div className={cn(card, "p-5 space-y-3")}>
                  <h2 className="text-base font-display font-black text-white">Colours</h2>
                  <div className="overflow-x-auto">
                    <div className="grid min-w-[520px] grid-cols-[84px_repeat(5,minmax(0,1fr))] items-center gap-2">
                      <span />
                      {LOOK_COLOR_KEYS.map((key) => (
                        <span key={key} className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                          {LOOK_COLOR_LABELS[key]}
                        </span>
                      ))}
                      {LOOK_MOMENTS.map((moment) => {
                        const unused = look.lockMoment !== "none" && look.lockMoment !== moment;
                        return [
                          <button
                            key={`${moment}-label`}
                            type="button"
                            data-testid={`button-moment-row-${moment}`}
                            onClick={() => setHour(MOMENT_HOURS[moment])}
                            className={cn("text-left text-xs font-bold hover:text-red-400", unused ? "text-zinc-600" : "text-zinc-200")}
                          >
                            {LOOK_MOMENT_LABELS[moment]}
                          </button>,
                          ...LOOK_COLOR_KEYS.map((key) => (
                            <input
                              key={`${moment}-${key}`}
                              type="color"
                              data-testid={`input-color-${moment}-${key}`}
                              aria-label={`${LOOK_MOMENT_LABELS[moment]}: ${LOOK_COLOR_LABELS[key]}`}
                              value={look.moments[moment][key]}
                              onChange={(event) => setColor(moment, key, event.target.value)}
                              onFocus={() => setHour(MOMENT_HOURS[moment])}
                              className={cn(
                                "h-9 w-full cursor-pointer rounded-md border border-white/10 bg-black p-0.5",
                                unused && "opacity-35",
                              )}
                            />
                          )),
                        ];
                      })}
                    </div>
                  </div>
                  {look.lockMoment !== "none" && (
                    <p className="text-xs text-zinc-500">
                      Only the {LOOK_MOMENT_LABELS[look.lockMoment].toLowerCase()} row is used while the look is set to "Always".
                    </p>
                  )}
                </div>

                <div className={cn(card, "p-5 space-y-4")}>
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="text-base font-display font-black text-white">Amounts</h2>
                    <button type="button" data-testid="button-reset-sliders" className={ghostBtn} onClick={() => update({ ...NEUTRAL_SLIDERS })}>
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reset amounts
                    </button>
                  </div>
                  <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
                    {LOOK_SLIDERS.map((slider) => (
                      <div key={slider.key}>
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-xs font-bold text-zinc-200">{slider.label}</span>
                          <span data-testid={`text-slider-${slider.key}`} className="text-xs font-mono text-red-400">
                            {look[slider.key]}
                          </span>
                        </div>
                        <Slider
                          data-testid={`slider-${slider.key}`}
                          value={[look[slider.key]]}
                          onValueChange={([value]) => update({ [slider.key]: value } as Partial<GraphicsLook>)}
                          min={0}
                          max={100}
                          step={1}
                        />
                        <div className="mt-1.5 flex justify-between text-[10px] text-zinc-600">
                          <span>{slider.low}</span>
                          <span>{slider.high}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}
          </div>

          {/* ── Preview and install ── */}
          <aside className={cn(card, "space-y-4 p-4 lg:sticky lg:top-4")}>
            <div className="relative">
              <SkyPreview look={look} hour={hour} className="aspect-video rounded-xl" />
              <span className="absolute left-2 top-2 rounded-md bg-black/70 px-2 py-0.5 text-[11px] font-mono font-bold text-white">
                {formatHour(hour)}
              </span>
              <span className="absolute right-2 top-2 rounded-md bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-zinc-300">
                Approximate preview
              </span>
            </div>
            <div className="space-y-2">
              <Slider
                data-testid="slider-preview-hour"
                value={[hour]}
                onValueChange={([value]) => setHour(value)}
                min={0}
                max={23.75}
                step={0.25}
              />
              <div className="flex flex-wrap gap-1.5">
                {LOOK_MOMENTS.map((moment) => (
                  <button
                    key={moment}
                    type="button"
                    data-testid={`button-preview-${moment}`}
                    className={chip(Math.abs(hour - MOMENT_HOURS[moment]) < 0.01)}
                    onClick={() => setHour(MOMENT_HOURS[moment])}
                  >
                    {LOOK_MOMENT_LABELS[moment]}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="look-name" className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                Look name
              </label>
              <div className="flex gap-2">
                <input
                  id="look-name"
                  data-testid="input-look-name"
                  value={look.name}
                  onChange={(event) => update({ name: event.target.value.replace(/[<>]/g, "").slice(0, 40) })}
                  className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black px-3 py-2 text-sm font-semibold text-white focus:border-red-500/60 focus:outline-none"
                />
                <button type="button" data-testid="button-save-look" className={ghostBtn} onClick={saveToMyLooks} disabled={!look.name.trim()}>
                  <Save className="h-3.5 w-3.5" />
                  Save
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <button type="button" data-testid="button-install-look" className={cn(primaryBtn, "w-full")} onClick={handleInstall} disabled={!canWrite || !look.name.trim()}>
                {busy === "install" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                {busy === "install" ? "Installing…" : "Install in FiveM"}
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" data-testid="button-restore-look" className={ghostBtn} onClick={handleRestore} disabled={!canWrite}>
                  {busy === "restore" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                  Take pack out
                </button>
                <button type="button" data-testid="button-export-look" className={ghostBtn} onClick={handleExport} disabled={!canWrite || !look.name.trim()}>
                  {busy === "export" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  Export ZIP
                </button>
              </div>
              <button type="button" data-testid="button-open-appdata" className={cn(ghostBtn, "w-full")} onClick={handleOpenFolder} disabled={!native}>
                <FolderOpen className="h-3.5 w-3.5" />
                Open FiveM folder
              </button>
            </div>

            <NoticeBox notice={statusNotice} testId="status-fivem-sky" />
            {notice && <NoticeBox notice={notice} testId={`notice-graphics-${notice.kind}`} />}
          </aside>
        </div>
      )}

      {tab === "realistic" && <GraphicsStudioReleasePanel mode="packs" />}
      {tab === "realistic-builder" && <GraphicsStudioReleasePanel mode="builder" />}

      {/* ── ReShade ── */}
      {tab === "reshade" && (
        <section className="space-y-5">
          <GraphicsStudioReleasePanel mode="reshade" />
          <div className={cn(card, "px-6 py-5")}>
            <div className="flex items-center gap-2 mb-2">
              <Monitor className="w-4 h-4 text-red-400" />
              <span className="text-[10px] uppercase tracking-[0.2em] text-red-400 font-bold">leaq's ReShade Collection</span>
            </div>
            <h2 className="text-xl font-display font-black text-white leading-tight mb-1">Post-process presets</h2>
            <p className="text-xs text-zinc-500">Four preset files for ReShade. They work alongside any look from the Pack Maker.</p>
          </div>

          <div className="rounded-xl border border-red-500/15 bg-red-500/[0.04] px-4 py-3">
            <div className="flex items-center gap-2 mb-2">
              <Shield className="w-3.5 h-3.5 text-red-400 shrink-0" />
              <p className="text-xs font-bold text-red-300">Quick install</p>
            </div>
            <div className="flex items-start gap-3 flex-wrap text-[11px] text-zinc-400">
              {[
                "Install ReShade from reshade.me → target FiveM.exe",
                "Download a preset .ini below",
                "Drop into %LOCALAPPDATA%\\FiveM\\FiveM Application Data\\plugins\\",
                "In-game: Home key → preset dropdown → select file",
              ].map((step, i) => (
                <div key={i} className="flex items-start gap-1.5 min-w-[45%]">
                  <span className="w-4 h-4 rounded-full bg-red-500/20 border border-red-500/30 text-red-400 flex items-center justify-center text-[9px] font-bold shrink-0 mt-0.5">{i + 1}</span>
                  <span className="leading-relaxed">{step}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {RESHADE_PRESETS.map((preset) => (
              <div key={preset.id} className="rounded-2xl border border-white/8 overflow-hidden hover:border-white/20 transition-all">
                <div className="bg-zinc-900 border-b border-white/6 px-4 py-4 flex items-center justify-between">
                  <div>
                    <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-zinc-500 mb-0.5">ReShade Preset</p>
                    <h3 className="text-base font-display font-black text-white leading-tight">{preset.label}</h3>
                  </div>
                  <span className={cn("text-[9px] font-bold px-2 py-1 rounded-full border uppercase shrink-0", preset.badgeCls)}>
                    {preset.badge}
                  </span>
                </div>
                <div className="bg-zinc-900/95 p-4 space-y-3">
                  <p className="text-[11px] text-zinc-400 leading-relaxed">{preset.desc}</p>
                  <div className="flex flex-wrap gap-1.5">
                    <span className="text-[9px] font-semibold px-2 py-0.5 rounded-full bg-white/5 border border-white/8 text-zinc-300">
                      {preset.techniques}
                    </span>
                    <span className={cn("text-[9px] font-semibold px-2 py-0.5 rounded-full border", preset.perfCls)}>
                      {preset.perf}
                    </span>
                  </div>
                  <a
                    href={preset.file}
                    download={`${preset.name}.ini`}
                    data-testid={`button-download-reshade-${preset.id}`}
                    className={cn("flex items-center justify-center gap-2 py-2.5 rounded-xl text-white text-xs font-bold transition-all w-full", preset.btnCls)}
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download {preset.name}.ini
                  </a>
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-white/5 bg-zinc-950/30 px-4 py-3 flex items-start gap-3">
            <Zap className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
            <p className="text-[11px] text-zinc-500 leading-relaxed">
              ReShade adds a small amount of GPU work on top of the game. Lighter presets cost less. Try them and keep the one that feels best on your PC.
            </p>
          </div>
        </section>
      )}

      {/* ── How it works ── */}
      {tab === "info" && (
        <section className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            {HOW_IT_WORKS.map((item, index) => (
              <div key={item.title} className={cn(card, "p-5")}>
                <div className="mb-2 flex items-center gap-2">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full border border-red-500/30 bg-red-500/15 text-[10px] font-bold text-red-400">
                    {index + 1}
                  </span>
                  <h3 className="text-sm font-display font-black text-white">{item.title}</h3>
                </div>
                <p className="text-xs leading-relaxed text-zinc-400">{item.body}</p>
              </div>
            ))}
          </div>
          {native && (
            <div className={cn(card, "space-y-3 p-5")}>
              <h3 className="text-sm font-display font-black text-white">Used the old Pack Maker?</h3>
              <p className="text-xs leading-relaxed text-zinc-400">
                Before this version, packs were written to two files that FiveM does not read, so they had no effect in the game. This button removes those files and puts back anything they replaced.
              </p>
              <button type="button" data-testid="button-old-pack-cleanup" className={ghostBtn} onClick={handleOldCleanup} disabled={working}>
                {busy === "cleanup" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                Remove old Pack Maker files
              </button>
              {notice && <NoticeBox notice={notice} testId={`notice-graphics-${notice.kind}`} />}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────
export default function FivemGraphics() {
  const [gateState, setGateState] = useState<GateState>("checking");

  useEffect(() => {
    fetch(apiUrl("/api/graphics-studio/status"), { credentials: "include", headers: getNativeAuthHeaders() })
      .then((r) => r.json())
      .then((data: { granted: boolean; reason?: string }) => {
        if (data.granted) setGateState("granted");
        else if (data.reason === "not_logged_in") setGateState("not_logged_in");
        else setGateState("not_granted");
      })
      .catch(() => setGateState("not_logged_in"));
  }, []);

  if (gateState === "checking") {
    return <AppLayout><GateChecking /></AppLayout>;
  }
  if (gateState === "not_logged_in") {
    return <AppLayout><DiscordGate /></AppLayout>;
  }
  if (gateState === "not_granted") {
    return <AppLayout><DiscordGate notGranted /></AppLayout>;
  }
  return <AppLayout><GraphicsPackMaker /></AppLayout>;
}
