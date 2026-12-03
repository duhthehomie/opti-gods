import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppLayout } from "@/components/layout/app-layout";
import { useAuth } from "@/hooks/use-auth";
import { useGta6Access } from "@/hooks/use-gta6-access";
import {
  isNative, gta6StreamBounds, gta6StreamClose, gta6StreamFullscreen, gta6StreamOpen, gta6StreamSettings, gta6StreamStart, gta6StreamFocus, gta6StreamReload, gta6StreamController, gta6StreamSignIn, gta6StreamSignOut, gta6GamingFocus, gta6StreamUnfreeze, gta6StreamHudMove, gta6XboxStatus, gta6XboxSignout, nvidiaSmoothMotion, type XboxAuthState, gamingModeStatus, enableGamingMode, disableGamingMode,
  listenGta6Fullscreen, listenGta6LayerError, listenGta6LayerLog, listenGta6LayerUser, type Gta6LayerSettings,
} from "@/lib/tauri-bridge";
import {
  clearGta6LastError, downloadGta6Log, logGta6Action, getGta6LastError, guard, reportGta6Error, subscribeGta6Errors,
} from "@/lib/gta6-errors";
import { Zap, Lock, Maximize2, AlertTriangle, Download, X, Play, ArrowLeft, SlidersHorizontal, RefreshCw, Gamepad2, LogIn, LogOut, Eye, EyeOff } from "lucide-react";
import { FrameGenPopup } from "@/components/gta6-framegen";
import { isNvidiaRtx, mixOf, mixName, methodOf, MIX_ALL, MIX_TRACK, MIX_AWARE, MIX_BLEND } from "@/lib/gta6-framegen";
import { XboxCodePopup } from "@/components/gta6-xbox-code";
import { XhomePlayer, type XhomePlayerHandle, type Gta6Stats } from "@/components/gta6-xhome-player";
import { Gta6StatsPanel } from "@/components/gta6-stats-panel";
import { PlayStationSetup } from "@/components/gta6-playstation";
import { playOptimizationActionSound } from "@/lib/action-sound";
import { cn } from "@/lib/utils";

/**
 * GTA 6 streaming tab (early access, owner and invited accounts only).
 * Xbox: Microsoft's official web player runs in an embedded view inside this
 * tab (sign-in, console list and Wake/Refresh are Microsoft's pages). Once the
 * video starts, the Opti Gods layer upscales it and multiplies the frames.
 * PlayStation: setup screen only (search, Account ID, pairing steps); streaming is not built yet.
 */
const MULTS = [1, 2, 3, 4, 5, 6, 8];
const SETTINGS_KEY = "optigods.gta6.layer";
const HEAD = { fontFamily: "'Bowlby One', 'DM Sans', sans-serif" } as const;
const GRAD = "linear-gradient(90deg,#3ec6ff,#b45cff,#ff4fa3,#ff9a3d)";

function loadSettings(): Gta6LayerSettings {
  const d: Gta6LayerSettings = { enabled: true, mult: 2, method: 2, sharpen: 0.5, scale: 1, hud: true, autoLimit: true, vsr: false, out: 0, mix: MIX_ALL };
  try {
    const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "");
    // Motion tracking became the default frame generator in 5.2.131; switch saved settings over once.
    if (v && typeof v.mult === "number") { const m = { ...d, ...v }; if (!v.mt1) { m.method = 2; m.mt1 = true; }
      // 5.2.140: all three frame generators together became the default; switch saved settings over once.
      if (!v.mx1) { m.mix = MIX_ALL; m.method = 2; m.mx1 = true; }
      return m; }
  } catch { /* default */ }
  return d;
}

function Toggle({ on, onChange, label, id }: { on: boolean; onChange: (v: boolean) => void; label: string; id: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} data-testid={`toggle-gta6-${id}`} onClick={() => onChange(!on)}
      className="flex items-center gap-2 text-xs text-white/90 select-none">
      <span className="relative inline-block h-5 w-9 rounded-full transition-colors duration-200" style={{ background: on ? GRAD : "rgba(255,255,255,.15)" }}>
        <span className="absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all duration-200" style={{ left: on ? "1.15rem" : "0.125rem" }} />
      </span>
      {label}
    </button>
  );
}

export default function Gta6Page() {
  const allowed = useGta6Access();
  const native = isNative();
  const holder = useRef<HTMLDivElement>(null);
  const [s, setS] = useState<Gta6LayerSettings>(loadSettings);
  const [fs, setFs] = useState(false);
  const [platform, setPlatform] = useState<null | "xbox" | "playstation">(null);
  const [pad, setPad] = useState(true);
  const [user, setUser] = useState<{ n: string; i: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 640, h: 360 });
  const [areaW, setAreaW] = useState(0);
  const sRef = useRef(s); sRef.current = s;
  // The Xbox view is a separate native window that always draws above the app, so any
  // app popup (update prompt etc., marked data-og-blocks-native) must close it while shown.
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const check = () => setBlocked(!!document.querySelector("[data-og-blocks-native]"));
    check();
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);
  const { user: account } = useAuth();
  const [xb, setXb] = useState<XboxAuthState | null>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const [moveHud, setMoveHud] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [fgOpen, setFgOpen] = useState(false);
  // With the code sign-in, Opti Gods plays the stream itself; the Microsoft page is only a fallback.
  const [usePage, setUsePage] = useState(false);
  const [ownStatus, setOwnStatus] = useState("");
  const [starting, setStarting] = useState(false);
  const [gpu, setGpu] = useState<{ name: string; motionOk: boolean } | null>(null);
  const onGpu = useCallback((name: string, motionOk: boolean) => setGpu({ name, motionOk }), []);
  const nativeH = Math.round(window.screen.height * (window.devicePixelRatio || 1));
  const own = useRef<XhomePlayerHandle>(null);
  const ownMode = !!xb && !usePage;
  useEffect(() => { if (native) void gta6XboxStatus().then(st => setXb(st.signed_in ? st : null)).catch(() => {}); }, [native]);
  const [gm, setGm] = useState(false);
  const [gmBusy, setGmBusy] = useState(false);
  // Multiplier button: going from the top multiplier to Off asks first.
  const [confirmOff, setConfirmOff] = useState(false);
  const [stats, setStats] = useState<Gta6Stats | null>(null);
  useEffect(() => { if (!confirmOff) return; const t = window.setTimeout(() => setConfirmOff(false), 5000); return () => window.clearTimeout(t); }, [confirmOff]);
  // NVIDIA Smooth Motion (global NVIDIA profile): undefined = not read yet, null = this driver does not have it.
  const [sm, setSm] = useState<boolean | null | undefined>(undefined);
  const [smBusy, setSmBusy] = useState(false);
  useEffect(() => {
    if (!allowed || !native || !gpu || !/nvidia/i.test(gpu.name)) return;
    void nvidiaSmoothMotion().then(setSm).catch(e => { logGta6Action(`Smooth Motion read: ${String(e)}`); setSm(null); });
  }, [allowed, native, gpu]);
  useEffect(() => {
    if (!allowed || !native) return;
    void gamingModeStatus().then(st => setGm(!!st?.enabled)).catch(() => {});
  }, [allowed, native]);
  const lastError = useSyncExternalStore(subscribeGta6Errors, getGta6LastError);

  useEffect(() => {
    const id = "gta6-font";
    if (document.getElementById(id)) return;
    const l = document.createElement("link"); l.id = id; l.rel = "stylesheet";
    l.href = "https://fonts.googleapis.com/css2?family=Bowlby+One&display=swap";
    document.head.appendChild(l);
  }, []);

  const rect = useCallback(() => {
    const r = holder.current?.getBoundingClientRect();
    return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  }, []);

  // Keep the stream box 16:9 and centered in the free space, so it never needs page scrolling.
  useEffect(() => {
    const a = area.current; if (!a) return;
    const fit = () => {
      const r = a.getBoundingClientRect();
      setAreaW(r.width);
      const w = Math.max(320, Math.min(r.width, (r.height * 16) / 9));
      setBox({ w: Math.floor(w), h: Math.floor((w * 9) / 16) });
    };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(a);
    return () => ro.disconnect();
  }, [platform]);

  useEffect(() => {
    if (!allowed || !native || platform !== "xbox" || blocked || !usePage) return;
    const onErr = (ev: ErrorEvent) => reportGta6Error("page error", ev.error ?? ev.message);
    const onRej = (ev: PromiseRejectionEvent) => reportGta6Error("unhandled promise", ev.reason);
    window.addEventListener("error", onErr); window.addEventListener("unhandledrejection", onRej);
    setPad(true);
    const b = rect();
    if (b) gta6StreamOpen(b).catch(e => reportGta6Error("open Xbox view", e));
    const sync = () => { const r = rect(); if (r) void gta6StreamBounds(r).catch(e => reportGta6Error("resize Xbox view", e)); };
    const ro = new ResizeObserver(sync);
    if (holder.current) ro.observe(holder.current);
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    // The layer loads after Microsoft's page; push our saved settings a few times, then only on change.
    const timers = [2500, 6000, 12000].map(ms => window.setTimeout(() => { void gta6StreamSettings(sRef.current).catch(() => {}); }, ms));
    let u1: (() => Promise<void>) | null = null, u2: (() => Promise<void>) | null = null, u3: (() => Promise<void>) | null = null, u4: (() => Promise<void>) | null = null;
    void listenGta6LayerUser(j => { try { setUser(j ? JSON.parse(j) : null); } catch { setUser(null); } }).then(u => { u4 = u; });
    void listenGta6LayerLog(m => { logGta6Action(`stream view: ${m}`); if (m === "open framegen") setFgOpen(true);
      if (m.startsWith("Start streaming: clicked")) { playOptimizationActionSound(); setPlaying(true); } }).then(u => { u3 = u; });
    void listenGta6Fullscreen(setFs).then(u => { u1 = u; });
    void listenGta6LayerError(m => reportGta6Error("stream layer", m)).then(u => { u2 = u; });
    return () => {
      window.removeEventListener("error", onErr); window.removeEventListener("unhandledrejection", onRej);
      ro.disconnect(); window.removeEventListener("resize", sync); window.removeEventListener("scroll", sync, true); timers.forEach(window.clearTimeout);
      void u1?.(); void u2?.(); void u3?.(); void u4?.();
      void gta6StreamClose().catch(() => {});
    };
  }, [allowed, native, rect, platform, blocked, usePage]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    if (allowed && native && platform === "xbox") void gta6StreamSettings(s).catch(() => { /* view not open yet */ });
  }, [s, allowed, native, platform]);

  if (!allowed) {
    return (
      <AppLayout>
        <div className="max-w-xl mx-auto p-10 text-center space-y-3" data-testid="gta6-locked">
          <Lock className="w-8 h-8 mx-auto text-zinc-500" />
          <p className="text-sm text-zinc-400">The GTA 6 tab is not available on this account.</p>
        </div>
      </AppLayout>
    );
  }
  // The Microsoft page only knows one method, so it follows the strongest mode turned on.
  // Changing one of the settings a preset controls by hand turns the presets off (their buttons go dark).
  const set = (p: Partial<Gta6LayerSettings>) => setS(prev => ({ ...prev, ...p, ...(p.mix !== undefined ? { method: methodOf(p.mix) } : {}),
    ...(p.presets === undefined && ["mult", "pace", "autoLimit", "mix", "blur", "lowDelay"].some(k => k in p) ? { presets: 0 } : {}) }));
  const mix = mixOf(s);
  const MIXES = [MIX_ALL, MIX_TRACK, MIX_AWARE, MIX_BLEND];
  const shortMix = (m: number) => (m === MIX_ALL ? "All 3 modes" : mixName(m));
  // Presets are separate switches that work together; each lights up red while it is on.
  //  Smoothest: 8x, frame pacing, motion blur (RSMB style).   Max FPS: 8x Uncapped (game FPS x 8).
  //  Lowest delay: light pacing (only bunched-up frames are held, briefly); alone it is 2x without pacing.
  const pre = s.presets ?? 0;
  const smoothOn = !!(pre & 1), maxOn = !!(pre & 2), fastOn = !!(pre & 4);
  const presetSettings = (f: number): Partial<Gta6LayerSettings> => !f ? { presets: 0, blur: 0, lowDelay: false } : {
    presets: f, enabled: true, mix: MIX_ALL, mult: f & 3 ? 8 : 2, autoLimit: !(f & 2), pace: !!(f & 3), lowDelay: !!(f & 4), blur: f & 1 ? 0.6 : 0,
  };
  const togglePreset = (bit: number) => set(presetSettings(pre ^ bit));
  const presetCls = (on: boolean) => cn("rounded-full px-3 py-1 text-xs font-bold text-white", on ? "" : "bg-white/10 hover:bg-white/20");
  const presetStyle = (on: boolean) => (on ? { background: "#d4121f", boxShadow: "0 0 12px rgba(255,30,50,.6)" } : undefined);
  // Quick buttons in the top row: each click moves to the next choice (same settings as the Settings panel).
  const next = <T,>(list: T[], cur: T) => list[(list.indexOf(cur) + 1) % list.length];
  const METHOD_NAMES = ["Blend", "Motion-aware", "Motion tracking"];
  const methods = ownMode ? [2, 1, 0] : [1, 0];
  const outs = [0, 1080, 1440, 2160].filter(v => v === 0 || v <= nativeH + 8);
  const outName = (v: number) => (v === 0 ? "Fit" : v === 2160 ? "4K" : `${v}p`);
  const rtxOk = ownMode && (!gpu || isNvidiaRtx(gpu.name));
  const quick = (
    <span className="flex items-center gap-1 rounded-full border border-white/25 p-1" data-testid="gta6-quick">
                <button type="button" data-testid="button-gta6-quick-method" title={s.vsr ? "Frame generation mode (works together with RTX upscaling)" : "Frame generation mode (click for the next one)"} onClick={guard("quick mode", () => ownMode ? set({ mix: next(MIXES, MIXES.includes(mix) ? mix : MIXES[0]) }) : set({ method: next(methods, methods.includes(s.method) ? s.method : methods[0]) }))} className="rounded-full px-3 py-1 text-xs font-bold text-white disabled:opacity-40" style={{ backgroundImage: GRAD }}>{ownMode ? shortMix(mix) : METHOD_NAMES[s.method < 2 ? s.method : 1]}</button>
                {confirmOff ? (
                  <span className="flex items-center gap-1 rounded-full bg-black/40 px-2 py-0.5 text-[11px] font-bold text-white" data-testid="gta6-mult-confirm">
                    Turn off frame rate multiplier?
                    <button type="button" data-testid="button-gta6-mult-off-yes" onClick={guard("multiplier off (confirmed)", () => { setConfirmOff(false); set({ mult: 1 }); })} className="rounded-full px-2 py-0.5" style={{ background: "#d4121f" }}>Yes</button>
                    <button type="button" data-testid="button-gta6-mult-off-no" onClick={() => setConfirmOff(false)} className="rounded-full bg-white/15 px-2 py-0.5 hover:bg-white/25">No</button>
                  </span>
                ) : (
                  <button type="button" data-testid="button-gta6-quick-mult" title={s.vsr ? "Frame multiplier (works together with RTX upscaling; Off = RTX upscaling only)" : "Frame multiplier (click for the next one)"} onClick={guard("quick multiplier", () => { const n = next(MULTS, s.mult); if (n === 1 && s.mult > 1) setConfirmOff(true); else set({ mult: n }); })} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white disabled:opacity-40", s.mult > 1 ? "" : "bg-white/10")} style={s.mult > 1 ? { backgroundImage: GRAD } : undefined}>{s.mult === 1 ? "Multiplier off" : `${s.mult}x`}</button>
                )}
                {ownMode && <button type="button" data-testid="button-gta6-quick-out" title={s.vsr ? "Output resolution (not used while RTX is on: NVIDIA upscales to your screen size)" : "Output resolution (click for the next one)"} onClick={guard("quick output", () => set({ out: next(outs, outs.includes(s.out ?? 0) ? (s.out ?? 0) : 0) }))} className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 disabled:opacity-40">{outName(s.out ?? 0)}</button>}
                {rtxOk && <button type="button" data-testid="button-gta6-quick-rtx" aria-pressed={!!s.vsr} title="NVIDIA RTX upscaling (works together with frame generation, pacing and the multiplier)" onClick={guard("quick NVIDIA RTX upscaling", () => set({ vsr: !s.vsr }))} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", s.vsr ? "" : "bg-white/10 hover:bg-white/20")} style={s.vsr ? { background: "#76b900" } : undefined}>RTX {s.vsr ? "ON" : "OFF"}</button>}
                {ownMode && <button type="button" data-testid="button-gta6-quick-pace" aria-pressed={!!s.pace} title="Frame pacing: shows the Xbox's real frames on an even clock before making the in-between frames (adds about one game frame of delay)" onClick={guard("quick frame pacing", () => set({ pace: !s.pace }))} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", s.pace ? "" : "bg-white/10 hover:bg-white/20")} style={s.pace ? { backgroundImage: GRAD } : undefined}>Pacing {s.pace ? "ON" : "OFF"}</button>}
                {ownMode && <button type="button" data-testid="button-gta6-quick-cap" aria-pressed={!s.autoLimit} title={s.autoLimit ? "Capped to your monitor's refresh rate. Click for Uncapped (game FPS x multiplier, can go above your refresh rate)" : "Uncapped: makes game FPS x multiplier frames. Click to cap to your monitor's refresh rate"} onClick={guard("quick cap", () => set({ autoLimit: !s.autoLimit }))} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", s.autoLimit ? "bg-white/10 hover:bg-white/20" : "")} style={s.autoLimit ? undefined : { backgroundImage: GRAD }}>{s.autoLimit ? "Capped" : "Uncapped"}</button>}
                {ownMode && <button type="button" data-testid="button-gta6-preset-smooth" aria-pressed={smoothOn} title="Smoothest: all 3 modes, 8x, Frame pacing ON and motion blur (like RSMB) so fast camera turns smear smoothly instead of tearing. Works together with Max FPS and Lowest delay. RTX stays as it is." onClick={guard("preset smoothest", () => togglePreset(1))} className={presetCls(smoothOn)} style={presetStyle(smoothOn)}>Smoothest</button>}
                {ownMode && <button type="button" data-testid="button-gta6-preset-max" aria-pressed={maxOn} title="Max FPS: all 3 modes, 8x Uncapped. Makes game FPS x 8 frames (240 from a 30 FPS game); your monitor still shows up to its refresh rate, without tearing. Works together with Smoothest and Lowest delay." onClick={guard("preset max fps", () => togglePreset(2))} className={presetCls(maxOn)} style={presetStyle(maxOn)}>Max FPS</button>}
                {ownMode && <button type="button" data-testid="button-gta6-preset-fast" aria-pressed={fastOn} title="Lowest delay: light frame pacing (only bunched-up frames are held, briefly). Alone: all 3 modes, 2x (60 FPS), pacing OFF. Works together with Smoothest and Max FPS. RTX stays as it is." onClick={guard("preset lowest delay", () => togglePreset(4))} className={presetCls(fastOn)} style={presetStyle(fastOn)}>Lowest delay</button>}
                <button type="button" data-testid="button-gta6-framegen" title="Frame generation help" onClick={guard("frame generation help", () => setFgOpen(true))} className="rounded-full p-1.5 text-white hover:bg-white/10"><Zap className="w-4 h-4" /></button>
    </span>
  );
  const SHARP = [0, 0.25, 0.5, 0.75, 1];
  const fsBar = (
    <>
      {quick}
      <span className="flex items-center gap-1 rounded-full border border-white/25 p-1" data-testid="gta6-fs-extra">
        <button type="button" data-testid="button-gta6-fs-unfreeze" title="Unfreeze: restarts the video and asks the Xbox for a fresh picture" onClick={guard("fullscreen unfreeze", () => own.current?.unfreeze())} className="rounded-full px-3 py-1 text-xs font-bold text-white" style={{ background: "#0e7a3a" }}>Unfreeze</button>
        <button type="button" data-testid="button-gta6-fs-layer" aria-pressed={s.enabled} title="Opti Gods layer (frame gen + sharpen). OFF shows the Xbox picture untouched." onClick={guard("fullscreen layer switch", () => set({ enabled: !s.enabled }))} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", s.enabled ? "" : "bg-white/10 hover:bg-white/20")} style={s.enabled ? { backgroundImage: GRAD } : undefined}>Layer {s.enabled ? "ON" : "OFF"}</button>
        <button type="button" data-testid="button-gta6-fs-controller" aria-pressed={pad} onClick={guard("fullscreen controller switch", () => { const n = !pad; own.current?.controller(n); setPad(n); })} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", pad ? "" : "bg-white/10 hover:bg-white/20")} style={pad ? { backgroundImage: GRAD } : undefined}>Controller {pad ? "ON" : "OFF"}</button>
        <button type="button" data-testid="button-gta6-fs-fps" aria-pressed={s.hud} onClick={guard("fullscreen fps counter", () => set({ hud: !s.hud }))} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", s.hud ? "" : "bg-white/10 hover:bg-white/20")} style={s.hud ? { backgroundImage: GRAD } : undefined}>FPS {s.hud ? "ON" : "OFF"}</button>
        <button type="button" data-testid="button-gta6-fs-sharp" title="Sharpness (click for the next step)" onClick={guard("fullscreen sharpness", () => set({ sharpen: next(SHARP, SHARP.reduce((b, v) => (Math.abs(v - s.sharpen) < Math.abs(b - s.sharpen) ? v : b), 0)) }))} className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20">Sharp {Math.round(s.sharpen * 100)}%</button>
        {sm !== undefined && sm !== null && <button type="button" data-testid="button-gta6-fs-smooth-motion" aria-pressed={sm} disabled={smBusy} onClick={guard("fullscreen NVIDIA Smooth Motion", async () => { setSmBusy(true); try { setSm(await nvidiaSmoothMotion(!sm)); } finally { setSmBusy(false); } })} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white disabled:opacity-50", sm ? "" : "bg-white/10 hover:bg-white/20")} style={sm ? { background: "#76b900" } : undefined}>Smooth Motion {sm ? "ON" : "OFF"}</button>}
      </span>
    </>
  );
  const target = Math.round(30 * s.mult);
  // Stats box beside the picture when there is room on the side, so the picture keeps its full height.
  const statsSide = areaW - box.w >= 440;
  const pill = "flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold text-white";
  return (
    <AppLayout>
      <div className="relative p-3 flex flex-col gap-2 overflow-hidden" style={{ height: "calc(100vh - 104px)", background: "radial-gradient(120% 80% at 50% 0%, #2d0a4a 0%, #1D002E 55%, #12001c 100%)" }}>
        <div className="shrink-0 flex justify-center"><button type="button" data-testid="button-gta6-gaming-mode" aria-pressed={gm} disabled={gmBusy}
            onClick={guard("gaming mode", async () => {
              setGmBusy(true);
              try {
                if (gm) { await gta6GamingFocus(false); await disableGamingMode(); setGm(false); }
                else { const st = await enableGamingMode(); await gta6GamingFocus(true); setGm(!!st?.enabled || true); playOptimizationActionSound(); }
              } finally { setGmBusy(false); }
            })}
            className="flex items-center gap-2 rounded-full px-5 py-2 text-xs font-black uppercase tracking-wider text-white disabled:opacity-60 transition-all"
            style={gm ? { background: "#d4121f", boxShadow: "0 0 22px 4px rgba(255,30,50,.75)", border: "1px solid #ff5a6a" } : { background: "transparent", border: "1px solid rgba(255,255,255,.3)" }}>
            <Zap className="w-4 h-4" />Gaming Mode {gm ? "ON" : "OFF"}
          </button></div>
        {(user || xb || account) && (
                <span data-testid="gta6-profile" className="absolute top-2 right-3 z-10 flex items-center gap-2 text-xs font-bold text-white" title={user ? "Xbox profile" : "Opti Gods account (Xbox profile not detected)"}>
                  <img src={user?.i || xb?.picture || account?.avatarUrl || ""} alt="" className="h-8 w-8 rounded-full border-2 border-white/60 object-cover" referrerPolicy="no-referrer" />
                  <span className="max-w-[120px] truncate">{xb?.gamertag || user?.n || account?.globalName || account?.username || ""}</span>
                </span>
              )}
        <div className="flex items-end justify-between shrink-0">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-[0.35em] text-white/70">{platform === "xbox" ? "Xbox" : platform === "playstation" ? "PlayStation" : "Choose a console"}</div>
            <h1 className="text-3xl leading-none text-transparent bg-clip-text" style={{ ...HEAD, backgroundImage: GRAD }}>GTA VI Streaming</h1>
          </div>
          {platform === "xbox" && (
            <div className="flex items-center gap-2 flex-wrap justify-end">
              <button type="button" data-testid="button-gta6-signin-code" onClick={() => setCodeOpen(true)} className={cn(pill, "border border-white/25 hover:bg-white/10")}><LogIn className="w-4 h-4" />{xb ? "Xbox: " + xb.gamertag : "Sign in to Xbox (shows gamertag and profile picture)"}</button>
              {xb && <button type="button" data-testid="button-gta6-code-signout" onClick={guard("remove Xbox code sign-in", async () => { await gta6XboxSignout(); setXb(null); })} className={cn(pill, "border border-white/25 hover:bg-white/10")}>Forget</button>}
              {usePage && (user ? (
                <button type="button" data-testid="button-gta6-signout" onClick={guard("sign out", async () => { await gta6StreamSignOut(); setUser(null); playOptimizationActionSound(); })} className={pill} style={{ background: "#d4121f" }}><LogOut className="w-4 h-4" />Sign out</button>
              ) : (
                <button type="button" data-testid="button-gta6-signin" onClick={guard("sign in", () => gta6StreamSignIn())} className={pill} style={{ background: "#d4121f" }}><LogIn className="w-4 h-4" />Sign in to Microsoft page</button>
              ))}
              <button type="button" data-testid="button-gta6-back" onClick={() => { setShowSettings(false); setPlaying(false); setPlatform(null); }} className={cn(pill, "border border-white/25 hover:bg-white/10")}><ArrowLeft className="w-4 h-4" />Consoles</button>
              {playing ? (
                <button type="button" data-testid="button-gta6-stop" onClick={guard("stop streaming", async () => { if (ownMode) await own.current?.stop(); else await gta6StreamReload(); setPlaying(false); })} className={pill} style={{ background: "#d4121f" }}><X className="w-4 h-4" />Stop streaming</button>
              ) : (
                <button type="button" data-testid="button-gta6-start" disabled={starting} onClick={guard("start streaming", async () => { if (!ownMode) { if (!usePage) { setCodeOpen(true); return; } return gta6StreamStart(); } setStarting(true); try { await own.current?.start(); } finally { setStarting(false); } })} className={cn(pill, "disabled:opacity-60")} style={{ backgroundImage: GRAD }}><Play className="w-4 h-4" />{starting ? "Starting…" : "Start streaming"}</button>
              )}
              <span className={cn(pill, "gap-1.5 !pr-2", s.hud ? "" : "border border-white/25")} style={s.hud ? { backgroundImage: GRAD } : undefined}>
                <button type="button" data-testid="button-gta6-fps" aria-pressed={s.hud} onClick={guard("toggle fps counter", () => { if (s.hud && moveHud) { setMoveHud(false); void gta6StreamHudMove(false); } set({ hud: !s.hud }); })} className="flex items-center gap-2">FPS {s.hud ? "ON" : "OFF"}</button>
                <button type="button" data-testid="button-gta6-fps-move" title={moveHud ? "Locked in place when you click again" : "Click to move the FPS counter, click again to lock it"} disabled={!s.hud} aria-pressed={moveHud} onClick={guard("move fps counter", async () => { const n = !moveHud; await gta6StreamHudMove(n); setMoveHud(n); })} className={cn("rounded-full p-1 disabled:opacity-40", moveHud ? "bg-white text-black" : "bg-black/30 hover:bg-black/50")}>{moveHud ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}</button>
              </span>
              {quick}
              <button type="button" data-testid="button-gta6-unfreeze" onClick={guard("unfreeze", async () => { if (ownMode) own.current?.unfreeze(); else await gta6StreamUnfreeze(); })} className={pill} style={{ background: "#0e7a3a" }}><Zap className="w-4 h-4" />Unfreeze</button>
              <button type="button" data-testid="button-gta6-refresh" onClick={guard("refresh stream page", async () => { setPlaying(false); if (ownMode) await own.current?.stop(); else await gta6StreamReload(); })} className={cn(pill, "border border-white/25 hover:bg-white/10")}><RefreshCw className="w-4 h-4" />Refresh</button>
              <button type="button" data-testid="button-gta6-controller" aria-pressed={pad} onClick={guard("controller switch", async () => { const next = !pad; if (ownMode) own.current?.controller(next); else await gta6StreamController(next); setPad(next); })} className={cn(pill, pad ? "" : "border border-white/25 hover:bg-white/10")} style={pad ? { backgroundImage: GRAD } : undefined}><Gamepad2 className="w-4 h-4" />Controller {pad ? "ON" : "OFF"}</button>
              <button type="button" data-testid="button-gta6-fullscreen" onClick={guard("fullscreen", async () => { if (ownMode) own.current?.fullscreen(true); else await gta6StreamFullscreen(true); })} className={cn(pill, "border border-white/25 hover:bg-white/10")}><Maximize2 className="w-4 h-4" />Fullscreen</button>
              <button type="button" data-testid="button-gta6-settings" onClick={() => setShowSettings(v => !v)} className={cn(pill, "border border-white/25 hover:bg-white/10")}><SlidersHorizontal className="w-4 h-4" />Settings</button>
              <button type="button" data-testid="button-gta6-download-log-top" onClick={guard("download error log", () => downloadGta6Log({ settings: s, fullscreen: fs }))} className={cn(pill, "border border-white/25 hover:bg-white/10")}><Download className="w-4 h-4" />Error log</button>
            </div>
          )}
        </div>
        {!native ? (
          <p className="text-sm text-amber-300">Streaming needs the Opti Gods Windows app.</p>
        ) : platform === null ? (
          <div className="flex-1 min-h-0 flex items-center justify-center gap-6 flex-wrap" data-testid="gta6-platform-picker">
            {([{ id: "xbox", name: "Xbox", note: "Stream from your Xbox with Microsoft's Remote Play", c: "#10c24a" }, { id: "playstation", name: "PlayStation", note: "Remote Play from your PlayStation", c: "#3a7bff" }] as const).map(p => (
              <button key={p.id} type="button" data-testid={`button-gta6-platform-${p.id}`} onClick={() => setPlatform(p.id)}
                className="w-64 rounded-2xl p-6 text-left text-white transition-transform hover:scale-[1.03]" style={{ background: "rgba(255,255,255,.05)", border: `1px solid ${p.c}99`, boxShadow: `0 0 30px ${p.c}33` }}>
                <div className="text-2xl" style={HEAD}>{p.name}</div>
                <div className="mt-2 text-xs text-white/60">{p.note}</div>
              </button>
            ))}
          </div>
        ) : platform === "playstation" ? (
          <PlayStationSetup onBack={() => setPlatform(null)} fullscreen={fs} />
        ) : (
          <>
            {!ownMode && (
            <p className="text-xs text-white/60 shrink-0 flex items-center gap-3 flex-wrap">
              {xb ? "Microsoft page mode: sign in to Microsoft in the box, pick your Xbox, then press Start streaming." : "Press Sign in to Xbox, enter the code, then press Start streaming."}
              {<button type="button" data-testid="button-gta6-mode" onClick={guard("switch player", async () => { setPlaying(false); setUsePage(v => !v); })} className="underline text-white/70 hover:text-white">{usePage ? (xb ? "Use the Opti Gods player" : "Hide the Microsoft page") : "Use the Microsoft page instead"}</button>}
            </p>
            )}
            <div ref={area} className="relative flex-1 min-h-0 flex items-center justify-center">
              <div ref={holder} data-testid="gta6-stream-holder" className="rounded-2xl bg-black flex items-center justify-center text-xs text-white/50" style={{ width: box.w, height: box.h, border: "1px solid rgba(255,90,170,.5)", boxShadow: "0 0 40px rgba(255,60,150,.15)" }}
                onMouseEnter={() => { if (!ownMode) void gta6StreamFocus().catch(() => {}); }}>
                {ownMode ? (
                  <div className="relative h-full w-full">
                    <XhomePlayer ref={own} settings={s} controllerOn={pad} onPlaying={setPlaying} onStatus={setOwnStatus} onFullscreen={setFs} onGpu={onGpu} onStats={fs ? undefined : setStats} bar={fsBar} />
                    {!playing && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-white/60" data-testid="gta6-own-status">{ownStatus}</div>}
                  </div>
                ) : !usePage ? null : blocked ? "Paused while a popup is open" : null}</div>
              {ownMode && playing && !fs && stats && statsSide && <div className="absolute left-0 bottom-0 z-10"><Gta6StatsPanel st={stats} s={s} side /></div>}
            </div>
            {ownMode && playing && !fs && stats && !statsSide && <Gta6StatsPanel st={stats} s={s} />}
            {showSettings && (
            <div className="shrink-0 overflow-auto grid sm:grid-cols-2 gap-4 rounded-2xl p-4" style={{ maxHeight: "36vh", background: "rgba(255,255,255,.04)", border: "1px solid rgba(180,92,255,.35)" }}>
              <div className="space-y-2">
                <div className="text-sm text-white" style={HEAD}>Frame multiplier · {s.mult === 1 ? "Off" : `${s.mult}x → ${target} FPS from 30`}</div>
                <div className="flex gap-1.5 flex-wrap">
                  {MULTS.map(m => (
                    <button key={m} data-testid={`button-gta6-mult-${m}`} onClick={guard(`multiplier ${m}x`, () => set({ mult: m, ...(m > 1 ? { enabled: true } : {}) }))}
                      className={cn("px-3 py-1 text-xs font-bold rounded-full border text-white", s.mult === m ? "border-transparent" : "border-white/20 hover:bg-white/10")}
                      style={s.mult === m ? { backgroundImage: GRAD } : undefined}>
                      {m === 1 ? "Off" : `${m}x`}
                    </button>
                  ))}
                </div>
                <div className="flex gap-1.5">
                  {[{ v: MIX_TRACK, l: "Motion tracking" }, { v: MIX_AWARE, l: "Motion-aware" }, { v: MIX_BLEND, l: "Blend" }].map(o => {
                    const on = (mix & o.v) !== 0;
                    // Each mode turns on and off on its own (all three together by default); one always stays on.
                    return <button key={o.v} data-testid={`button-gta6-method-${o.v}`} aria-pressed={on} onClick={guard(`mode ${o.l} ${on ? "off" : "on"}`, () => { const n = on ? mix & ~o.v : mix | o.v; if (n) set({ mix: n, enabled: true }); })}
                      className={cn("px-3 py-1 text-xs font-bold rounded-full border text-white", on ? "border-transparent" : "border-white/20 hover:bg-white/10")}
                      style={on ? { backgroundImage: GRAD } : undefined}>{o.l}</button>;
                  })}
                </div>
                <p className="text-[11px] text-white/50">Turn on any mix of the three (all three is the default and works on NVIDIA, AMD and Intel): still parts of the picture are crossfaded, moving parts are tracked, and where tracking is unsure (fast camera turns, things showing up or hiding) a smooth motion-blurred smear is shown instead of tearing. The player in front (your character and its feet) is kept over the background behind it. Motion tracking (Opti Gods player) finds where each part of the picture moves between the Xbox's real frames and draws it at the in-between spot; where it can't tell, it shows the real frame instead of ghosting. Works on any graphics card{gpu && !gpu.motionOk ? " (not on this card: it uses Motion-aware instead)" : ""}. Motion-aware and Blend only crossfade. All three add about one stream frame of delay, and Auto-limit keeps it at your monitor's refresh rate.</p>
              </div>
              <div className="space-y-3">
                <label className="block text-xs text-white/80">Sharpness {Math.round(s.sharpen * 100)}%
                  <input type="range" min={0} max={1} step={0.05} value={s.sharpen} onChange={e => set({ sharpen: Number(e.target.value) })} className="w-full accent-pink-500" />
                </label>
                <div className="space-y-1">
                  <div className="text-xs text-white/80">Output resolution</div>
                  <div className="flex gap-1.5 flex-wrap">
                    {[{ v: 0, l: "Fit screen" }, { v: 1080, l: "1080p" }, { v: 1440, l: "1440p" }, { v: 2160, l: "4K" }].filter(o => o.v === 0 || o.v <= nativeH + 8).map(o => (
                      <button key={o.v} type="button" data-testid={`button-gta6-out-${o.v}`} onClick={guard(`output ${o.l}`, () => set({ out: o.v, enabled: true }))}
                        className={cn("px-3 py-1 text-xs font-bold rounded-full border text-white", (s.out ?? 0) === o.v ? "border-transparent" : "border-white/20 hover:bg-white/10")}
                        style={(s.out ?? 0) === o.v ? { backgroundImage: GRAD } : undefined}>{o.l}</button>
                    ))}
                  </div>
                  <p className="text-[11px] text-white/50">The Xbox sends up to 1080p; Opti Gods upscales and sharpens it to this size. 4K shows when your monitor is 4K.</p>
                </div>
                {ownMode && (s.blur ?? 0) > 0 && <label className="block text-xs text-white/80">Motion blur {Math.round((s.blur ?? 0) * 100)}%
                  <input type="range" min={0.1} max={1} step={0.05} value={s.blur ?? 0} onChange={e => set({ blur: Number(e.target.value) })} className="w-full accent-pink-500" />
                </label>}
                {!s.out && <label className="block text-xs text-white/80">Render scale {s.scale.toFixed(2)}x
                  <input type="range" min={0.5} max={2} step={0.25} value={s.scale} onChange={e => set({ scale: Number(e.target.value) })} className="w-full accent-pink-500" />
                </label>}
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <Toggle id="layer" on={s.enabled} label="Opti Gods layer" onChange={v => guard("toggle layer", () => set({ enabled: v }))()} />
                  <Toggle id="fps" on={s.hud} label="FPS counter" onChange={v => guard("toggle fps", () => set({ hud: v }))()} />
                  <Toggle id="autolimit" on={s.autoLimit} label="Auto-limit to refresh rate" onChange={v => guard("toggle auto-limit", () => set({ autoLimit: v }))()} />
                  {ownMode && <Toggle id="pace" on={!!s.pace} label="Frame pacing" onChange={v => guard("toggle frame pacing", () => set({ pace: v }))()} />}
                  {ownMode && <Toggle id="blur" on={(s.blur ?? 0) > 0} label="Motion blur (RSMB style)" onChange={v => guard("toggle motion blur", () => set({ blur: v ? 0.6 : 0 }))()} />}
                  {(!gpu || isNvidiaRtx(gpu.name)) && <Toggle id="vsr" on={!!s.vsr} label="NVIDIA RTX upscaling" onChange={v => guard("toggle NVIDIA RTX upscaling", () => set({ vsr: v }))()} />}
                </div>
                {s.vsr && <p className="text-[11px] text-white/50">NVIDIA RTX upscaling (RTX 20 series or newer, Opti Gods player): the stream is shown directly so NVIDIA's RTX Video Super Resolution upscales it to your screen, up to 4K on a 4K monitor in fullscreen. Turn it on in NVIDIA Control Panel, Adjust video image settings, RTX video enhancement, Super resolution (quality 1 to 4); it says Active there while it works. It works together with Opti Gods frame generation: Opti Gods makes the in-between frames at the stream's own size, then feeds them to a video that NVIDIA upscales, so mode, multiplier, pacing, Capped/Uncapped and sharpness all still apply. Output resolution is not used while RTX is on (NVIDIA upscales to your screen). With the multiplier Off, the stream is shown directly and you see the game's own FPS (30 on most console games). If your PC can't run both, the FPS counter says RTX only.</p>}
                {ownMode && <p className="text-[11px] text-white/50">Frame pacing: a 30 FPS console game sends its frames unevenly (some 17 ms apart, some 50 ms). Pacing shows each real frame exactly one game frame after the last before making the in-between frames, so motion is even. Adds about one game frame of delay. Uncapped (Auto-limit off): makes game FPS × multiplier frames, for example 240 at 8x; your monitor still only shows up to its refresh rate.</p>}
              </div>
              <div className="sm:col-span-2 flex items-center justify-between gap-3">
                <div className="flex gap-2 flex-wrap"><button type="button" data-testid="button-gta6-smooth-motion" aria-pressed={!!sm} disabled={smBusy} title={sm === null ? "This NVIDIA driver has no Smooth Motion setting (needs driver 571.86 or newer). Click for help." : "NVIDIA Smooth Motion: NVIDIA's driver frame generation, set on your global NVIDIA profile"} onClick={guard("NVIDIA Smooth Motion", async () => { if (sm === null || sm === undefined) { setFgOpen(true); return; } setSmBusy(true); try { setSm(await nvidiaSmoothMotion(!sm)); } finally { setSmBusy(false); } })} className="shrink-0 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50" style={sm ? { background: "#76b900" } : { backgroundImage: GRAD }}><Zap className="w-3.5 h-3.5" />NVIDIA Smooth Motion{sm === true ? " ON" : sm === false ? " OFF" : ""}</button><button type="button" data-testid="button-gta6-fluid-motion" onClick={guard("frame generation help", () => setFgOpen(true))} className="shrink-0 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold text-white" style={{ backgroundImage: GRAD }}><Zap className="w-3.5 h-3.5" />AMD Fluid Motion Frames</button></div>
                <p className="text-[11px] text-white/50">{ownMode && <> <button type="button" data-testid="button-gta6-mode" onClick={guard("switch player", async () => { await own.current?.stop(); setPlaying(false); setUsePage(true); })} className="underline text-white/70 hover:text-white">Use the Microsoft page instead</button></>}</p>
                <button type="button" data-testid="button-gta6-download-log" onClick={guard("download error log", () => downloadGta6Log({ settings: s, fullscreen: fs }))}
                  className="shrink-0 flex items-center gap-1.5 rounded-full border border-white/25 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/10">
                  <Download className="w-3.5 h-3.5" />Download error log
                </button>
              </div>
            </div>
            )}
          </>
        )}
        {fgOpen && <FrameGenPopup onClose={() => setFgOpen(false)} />}
        {codeOpen && <XboxCodePopup onClose={() => setCodeOpen(false)} onSignedIn={st => setXb(st)} />}
        {fs && platform === "xbox" && usePage && (
          <div data-testid="gta6-fs-strip" className="fixed top-0 left-0 right-0 z-[300] flex items-center justify-center gap-3" style={{ height: 38, background: "#1D002E", borderBottom: "1px solid rgba(255,90,170,.5)" }}>
            <button type="button" data-testid="button-gta6-exit-fullscreen" onClick={guard("exit fullscreen", () => gta6StreamFullscreen(false))} className="rounded-full px-4 py-1 text-xs font-bold text-white" style={{ background: "#d4121f" }}>Exit fullscreen</button>
            <span className="text-[11px] text-white/60">Opti Gods</span>
          </div>
        )}
        {lastError && (
          <div role="alert" data-testid="gta6-error-popup" data-og-blocks-native="true" className="fixed top-24 left-1/2 -translate-x-1/2 z-[250] w-[min(92vw,460px)] rounded-xl p-4 text-white shadow-2xl animate-in fade-in slide-in-from-bottom-4 duration-300" style={{ background: "#b00020", border: "2px solid #ff4d6d" }}>
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-black uppercase tracking-wider">Opti Gods error</div>
                <div className="text-xs mt-1 break-words">{lastError.action}: {lastError.message}</div>
                <button type="button" onClick={() => downloadGta6Log({ settings: s, fullscreen: fs })} className="mt-2 flex items-center gap-1.5 rounded-full bg-white/15 hover:bg-white/25 px-3 py-1 text-[11px] font-bold">
                  <Download className="w-3.5 h-3.5" />Download error log
                </button>
              </div>
              <button type="button" aria-label="Dismiss" onClick={clearGta6LastError}><X className="w-4 h-4" /></button>
            </div>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
