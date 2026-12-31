import { useHardwareInfo } from "@/hooks/use-hardware-info";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AppLayout } from "@/components/layout/app-layout";
import { useAuth } from "@/hooks/use-auth";
import { useGta6Access } from "@/hooks/use-gta6-access";
import {
  isNative, gta6StreamBounds, gta6StreamClose, gta6StreamFullscreen, gta6StreamOpen, gta6StreamSettings, gta6StreamStart, gta6StreamFocus, gta6StreamReload, gta6StreamController, gta6StreamSignIn, gta6StreamSignOut, gta6GamingFocus, gta6StreamUnfreeze, gta6StreamHudMove, gta6XboxStatus, gta6XboxSignout, gta6UncappedStatus, gta6UncappedRestart, gta6SettingsSave, gta6SettingsLoad, gta6PresetsSave, gta6PresetsLoad, type Gta6UncappedStatus, readFpsCapture, startFpsCapture, stopFpsCapture, readWebviewPresents, nvidiaSmoothMotion, nvidiaSmoothMotionRestore, amdAfmfOffForStream, amdAfmfRestore, type XboxAuthState, gamingModeStatus, enableGamingMode, disableGamingMode,
  listenGta6Fullscreen, listenGta6LayerError, listenGta6LayerLog, listenGta6LayerUser, type Gta6LayerSettings,
} from "@/lib/tauri-bridge";
import {
  clearGta6LastError, downloadGta6Log, logGta6Action, logGta6Setup, markGta6Moment, getGta6LastError, guard, reportGta6Error, subscribeGta6Errors, carryGta6LogOverRestart, setGta6StreamStart, fmtStreamTime } from "@/lib/gta6-errors";
import { Zap, Lock, Maximize2, AlertTriangle, Download, X, Play, ArrowLeft, SlidersHorizontal, RefreshCw, Gamepad2, LogIn, LogOut, Eye, EyeOff } from "lucide-react";
import { FrameGenPopup } from "@/components/gta6-framegen";
import { isNvidiaRtx, ogssAllowedOn, mixOf, mixName, methodOf, MIX_ALL, MIX_TRACK, MIX_AWARE, MIX_BLEND } from "@/lib/gta6-framegen";
import { XboxCodePopup } from "@/components/gta6-xbox-code";
import { XhomePlayer, fgOn, UNCAPPED, uncappedTip, savedHz, type XhomePlayerHandle, type Gta6Stats, type Gta6Notice } from "@/components/gta6-xhome-player";
import { Gta6HudZones } from "@/components/gta6-hud-zones";
import { GTA_HUD_ZONES } from "@/lib/framegen-v2";
import { Gta6StatsPanel } from "@/components/gta6-stats-panel";
import { PS_PICKER_NOTE, PS_SETUP_PLAYER } from "@/lib/gta6-stat-labels";
import Gta6PresetManager from "@/components/gta6-presets/gta6-preset-manager";
import { PlayStationSetup, loadPsSaved } from "@/components/gta6-playstation";
import {
  createGta6PresetId, emptyGta6PresetCollection, exportGta6Preset, freeGta6PresetName, GTA6_PRESETS_AT_KEY, GTA6_PRESETS_LIMIT,
  GTA6_PRESETS_STORAGE_KEY, importGta6Preset, parseGta6PresetCollection, presetSettingsMatch, presetSnapshot, presetToApply, type Gta6PresetCollection,
} from "@/lib/gta6-presets";
import { pacingRule, pacingRuleText } from "@/lib/gta6-pacing-rule";
import { applySettingsChange, blurButtonChange, isMotionBlurEnabled, lowEndChange, maxFpsChange, pickModeChange, togglePacingPreset, LOW_END_SEARCH_RANGE } from "@/lib/gta6-preset-buttons";
import { reportGta6Stream } from "@/lib/gta6-presence";
import { setGta6Live } from "@/lib/gta6-keepalive";
import { playOptimizationActionSound } from "@/lib/action-sound";
import { cn } from "@/lib/utils";
import { BRAND } from "@/components/branding/assets";

/**
 * GTA 6 streaming tab (early access, owner and invited accounts only).
 * Xbox: Microsoft's official web player runs in an embedded view inside this
 * tab (sign-in, console list and Wake/Refresh are Microsoft's pages). Once the
 * video starts, the Opti Gods layer upscales it and multiplies the frames.
 * PlayStation: no streaming engine is built into Opti Gods. The setup screen finds the console and saves its
 * details; the picture comes from chiaki-ng, a separate open-source player that Opti Gods downloads and starts,
 * and whose window it captures into this page (frame generation runs on that capture).
 */
// 0 = Max FPS: one new frame for every screen refresh (165 on a 165 Hz monitor). 2x-8x are caps.
// Uncapped (9): 8 new frames per game frame (240 from 30), above the refresh rate; the screen still shows up to its Hz.
const MULTS = [0, 1, 2, 3, 4, 5, 6, 8, UNCAPPED];
const multName = (m: number) => (m === 0 ? "Match screen" : m === 1 ? "Off" : m === UNCAPPED ? "Uncapped" : `${m}x`);
// The Microsoft page layer has no Uncapped mode: it gets 8x there.
const pageSettings = (x: Gta6LayerSettings): Gta6LayerSettings => ((x.mult | 0) === UNCAPPED ? { ...x, mult: 8 } : x);
const SM_TIP = "NVIDIA Smooth Motion (driver frame gen). Applies to all NVIDIA apps while on. Opti Gods turns it back off when you stop streaming.";
const RTX_TIP = "RTX Video Super Resolution. Upscales the picture. Best with Output 1440p/4K. Can reduce smoothness on some PCs.";
// Debug views for frame generation v2 (motion, match error, occlusion, HUD mask): only with localStorage optigods.dev = 1.
const DEV = (() => { try { return localStorage.getItem("optigods.dev") === "1"; } catch { return false; } })();
const SETTINGS_KEY = "optigods.gta6.layer";
/** Set after the user chooses whether to use the optional AMD settings suggestion. */
const AMD_DEFAULTS_KEY = "optigods.gta6.amdDefaults";
const HEAD = { fontFamily: "'Bowlby One', 'DM Sans', sans-serif" } as const;
const GRAD = "linear-gradient(90deg,#3ec6ff,#b45cff,#ff4fa3,#ff9a3d)";

// Frame generation defaults (Settings > Advanced > Reset to defaults, and the one-time reset in 5.2.143). RTX stays as the user set it.
/** Popups inside the player's fullscreen (the browser only shows the fullscreen element and what is inside it). */
function InFullscreen({ children }: { children: ReactNode }) {
  const host = typeof document !== "undefined" ? document.fullscreenElement : null;
  return host ? createPortal(children, host) : <>{children}</>;
}
const FG_DEFAULTS: Partial<Gta6LayerSettings> = { enabled: true, mult: 0, method: 2, mix: MIX_ALL, engine: "v2", sharpen: 0.35, autoLimit: true, pace: false, lowDelay: false, blur: 0, presets: 0,
  jitterMs: 6, occl: 0.5, ghost: 5, charLock: 0.015, searchRange: 10, temporal: true, flowSmooth: true, hudAuto: true, hudZones: undefined, debugView: 0, autoQ: true, antiSmear: true };
// Mode (simple view) is a view of the hotbar presets: Smoothest = preset bit 1, Lowest delay = bit 4, Balanced = neither
// (your own pacing buffer, 6 ms unless changed). Both bits = Custom. Picking a Mode sets/clears bits 1 and 4 and leaves
// Max FPS, Low-end GPU and the multiplier alone.
const MODES = [{ l: "Smoothest", bits: 1, tip: "10 ms pacing buffer (starts at 16 ms in Uncapped) and light 15% motion blur" }, { l: "Balanced", bits: 0, tip: "your own pacing buffer and motion blur (6 ms and no blur unless you changed them)" }, { l: "Lowest delay", bits: 4, tip: "2 ms pacing buffer" }] as const;

// 5.2.175: leaq's settings reset after stopping or closing the app (the logs always had them right while playing), so
// they are also saved to a file in the Opti Gods AppData folder with the time of the change; at start the newer copy wins.
const SETTINGS_AT_KEY = "optigods.gta6.layer.at";
const localSettingsAt = (() => { try { return Number(localStorage.getItem(SETTINGS_AT_KEY)) || 0; } catch { return 0; } })();
const settingsText = (x: Gta6LayerSettings) => `multiplier ${multName(x.mult)} (${x.mult}), presets ${x.presets ?? 0}, jitter buffer ${x.jitterMs ?? 6} ms, blur ${x.blur ?? 0}, sharpen ${x.sharpen}`;
// Every tuning setting in words, for the top of the downloaded log (5.2.204).
const PRESET_NAMES: [number, string][] = [[1, "Smoothest"], [2, "Max FPS"], [4, "Lowest delay"], [8, "Low-end GPU"]];
const onOff = (v: boolean) => (v ? "on" : "off");
const settingsParts = (x: Gta6LayerSettings): string[] => {
  const lit = PRESET_NAMES.filter(([b]) => (x.presets ?? 0) & b).map(([, n]) => n);
  return [`multiplier ${multName(x.mult)}`, `preset buttons on: ${lit.length ? lit.join(" + ") : "none"}`, `pacing buffer ${x.jitterMs ?? 6} ms`, `sharpness ${Math.round(x.sharpen * 100)}%`,
    `brightness ${Math.round((x.bright ?? 0) * 100)}%`, `motion blur ${Math.round((x.blur ?? 0) * 100)}%`, `ghost suppression ${x.ghost ?? 5}`, `character lock ${Math.round((x.charLock ?? 0.015) * 2000)}%`,
    `occlusion strictness ${Math.round((x.occl ?? 0.5) * 100)}%`, `search range ${x.searchRange ?? 10}`, `auto quality ${onOff(x.autoQ ?? true)}`, `temporal predictor ${onOff(x.temporal ?? true)}`,
    `flow smoothing ${onOff(x.flowSmooth ?? true)}`, `auto HUD protection ${onOff(x.hudAuto ?? true)}`, `adaptive anti-smear ${onOff(x.antiSmear ?? true)}`,
    `HUD boxes ${x.hudZones ? `${x.hudZones.length} of your own` : "standard"}`, `output ${x.out ? `${x.out}p` : `fit, render scale ${x.scale}x`}`, `RTX upscaling ${onOff(!!x.vsr)}`, `Opti Gods layer ${onOff(x.enabled)}`, `OGSS ${Math.round((x.look ?? 0) * 100)}%`];
};
const settingsWords = (x: Gta6LayerSettings) => settingsParts(x).join(", ");
// What Low-end GPU limits while it is on (nothing is saved for it; the player applies these when it runs).
const lowEndWords = (x: Gta6LayerSettings) => ((x.presets ?? 0) & 8
  ? `on (motion search at most ${LOW_END_SEARCH_RANGE}, saved ${x.searchRange ?? 10}; auto quality stays at level 2 or lower quality; far ring of the search skipped)` : "off");
const smWords = (sm: boolean | null | undefined) => (sm === true ? "on" : sm === false ? "off" : sm === null ? "not in this driver" : "not read");

function loadSettings(raw?: string | null): Gta6LayerSettings {
  const d: Gta6LayerSettings = { enabled: true, mult: 0, method: 2, sharpen: 0.35, scale: 1, hud: true, autoLimit: true, vsr: false, out: 0, mix: MIX_ALL, engine: "v2", jitterMs: 6, autoQ: true, antiSmear: true, fgv: 3 };
  (d as Gta6LayerSettings & { le1?: boolean }).le1 = true;
  try {
    const v = JSON.parse(raw !== undefined ? raw ?? "" : localStorage.getItem(SETTINGS_KEY) ?? "");
    // Motion tracking became the default frame generator in 5.2.131; switch saved settings over once.
    if (v && typeof v.mult === "number") { const m = { ...d, ...v, engine: "v2" as const }; if (!v.mt1) { m.method = 2; m.mt1 = true; }
      // 5.2.140: all three frame generators together became the default; switch saved settings over once.
      if (!v.mx1) { m.mix = MIX_ALL; m.method = 2; m.mx1 = true; }
      // 5.2.142: frame generation v2 with Match screen became the default and Uncapped was removed; switch saved settings over once.
      if (!v.fg2) { m.engine = "v2"; if (m.mult > 1) m.mult = 0; m.autoLimit = true; m.presets = 0; m.fg2 = true; }
      // 5.2.143 (frame gen settings version 3): reset the saved frame generation settings to the new defaults once:
      // v2, Max FPS, no presets (the old Max FPS bit is cleared), blur 0, auto quality and anti-smear on, RTX off.
      if ((v.fgv ?? 0) < 3) { Object.assign(m, FG_DEFAULTS); m.vsr = false; m.fgv = 3; }
      // 5.2.204: Low-end GPU no longer writes 25% sharpening and search range 7 into the settings (it limits the
      // search when it is used). Settings saved with it on still hold those written values: marked once, so turning
      // it off puts them back the way the old button did.
      if (!v.le1) { if ((m.presets ?? 0) & 8) m.leOld = true; m.le1 = true; }
      // The previous Smoothest + Lowest delay combination wrote 4 ms. With both buttons on, the saved setting is
      // now 16 ms; this is preset-owned, not a slider value (moving the slider turns both pacing buttons off).
      if (((m.presets ?? 0) & 5) === 5 && m.jitterMs === 4) m.jitterMs = 16;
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

export default function Gta6Page({ away = false, outlet = null }: { away?: boolean; outlet?: ReactNode } = {}) {
  const allowed = useGta6Access();
  const native = isNative();
  const holder = useRef<HTMLDivElement>(null);
  const [s, setS] = useState<Gta6LayerSettings>(loadSettings);
  const [snap, setSnap] = useState<string | null>(null);
  const [fs, setFs] = useState(false);
  const [platform, setPlatform] = useState<null | "xbox" | "playstation">(null);
  // PlayStation: after Start streaming on the setup screen, Opti Gods starts the separate chiaki-ng player and shows a capture of its window in this page.
  const [psLive, setPsLive] = useState(false);
  const psIssued = useRef(false);
  const psSkipAuto = useRef(false);
  const [pad, setPad] = useState(true);
  const [user, setUser] = useState<{ n: string; i: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [adv, setAdv] = useState(false);
  const [presetCollection, setPresetCollection] = useState<Gta6PresetCollection>(() => {
    try { return parseGta6PresetCollection(localStorage.getItem(GTA6_PRESETS_STORAGE_KEY)); }
    catch { return emptyGta6PresetCollection(); }
  });
  const [presetStoreChecked, setPresetStoreChecked] = useState(!native);
  const pendingPresetId = useRef<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 640, h: 360 });
  const [areaW, setAreaW] = useState(0);
  const [areaH, setAreaH] = useState(0);
  // Height of the stats box when it sits under the picture (tallest seen at this window width), so the picture's
  // size never depends on where the box is or on how wide its numbers are.
  const [panelH, setPanelH] = useState(0);
  const panelW = useRef(0);
  const sideNow = useRef(false);
  const panelRo = useRef<ResizeObserver | null>(null);
  const panelRef = useCallback((el: HTMLDivElement | null) => {
    panelRo.current?.disconnect(); panelRo.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() => { const h = Math.ceil(el.getBoundingClientRect().height); setPanelH(p => (h > p ? h : p)); });
    ro.observe(el); panelRo.current = ro;
  }, []);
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
  const [xboxStatusReady, setXboxStatusReady] = useState(!native);
  const [codeOpen, setCodeOpen] = useState(false);
  const [moveHud, setMoveHud] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [fileChecked, setFileChecked] = useState(!native);
  const streamBufferStart = useRef<{ savedMs: number; presets: number } | null>(null);
  // Admin panel presence: report while the Xbox stream plays (start, every 45 s, stop).
  useEffect(() => {
    if (!playing || (platform !== "xbox" && platform !== "playstation")) return;
    const plat = platform;
    reportGta6Stream(plat, "start");
    const t = window.setInterval(() => reportGta6Stream(plat, "beat"), 45000);
    return () => { window.clearInterval(t); reportGta6Stream(plat, "stop"); };
  }, [playing, platform]);
  const [streamMs, setStreamMs] = useState(0);
  useEffect(() => {
    if (!playing) { setGta6StreamStart(null); setStreamMs(0); streamBufferStart.current = null; return; }
    const t0 = Date.now(); setGta6StreamStart(t0);
    streamBufferStart.current = { savedMs: sRef.current.jitterMs ?? 6, presets: sRef.current.presets ?? 0 };
    const id = window.setInterval(() => setStreamMs(Date.now() - t0), 1000);
    return () => window.clearInterval(id);
  }, [playing]);
  const [fgOpen, setFgOpen] = useState(false);
  // With the code sign-in, Opti Gods plays the stream itself; the Microsoft page is only a fallback.
  const [usePage, setUsePage] = useState(false);
  const [ownStatus, setOwnStatus] = useState("");
  const [starting, setStarting] = useState(false);
  const hwInfo = useHardwareInfo();
  const nvGpu = /nvidia|geforce|rtx|gtx/i.test(`${hwInfo.gpuName} ${hwInfo.gpuVendor}`);
  const [gpu, setGpu] = useState<{ name: string; motionOk: boolean } | null>(null);
  const onGpu = useCallback((name: string, motionOk: boolean) => setGpu({ name, motionOk }), []);
  const nativeH = Math.round(window.screen.height * (window.devicePixelRatio || 1));
  const own = useRef<XhomePlayerHandle>(null);
  const ownMode = (platform === "xbox" && !!xb && !usePage) || (platform === "playstation" && psLive);
  const streamUi = platform === "xbox" || (platform === "playstation" && psLive);
  const autoStartXbox = useRef(false);
  const autoStartXboxIssued = useRef(false);
  // 5.2.173: keep this page (and the stream) alive while another Opti Gods tab is open.
  useEffect(() => { setGta6Live(ownMode && playing); }, [ownMode, playing]);
  useEffect(() => () => setGta6Live(false), []);
  useEffect(() => {
    if (!native) { setXboxStatusReady(true); return; }
    let current = true;
    void gta6XboxStatus()
      .then(st => { if (current) setXb(st.signed_in ? st : null); })
      .catch(() => {})
      .finally(() => { if (current) setXboxStatusReady(true); });
    return () => { current = false; };
  }, [native]);
  const [gm, setGm] = useState(false);
  const [gmBusy, setGmBusy] = useState(false);
  const [gmAsk, setGmAsk] = useState(false);
  const [stats, setStats] = useState<Gta6Stats | null>(null);
  // NVIDIA Smooth Motion (global NVIDIA profile): undefined = not read yet, null = this driver does not have it.
  const [sm, setSm] = useState<boolean | null | undefined>(undefined);
  const [smBusy, setSmBusy] = useState(false);
  // Smooth Motion and Opti Gods frame gen never run together: "sm" = asked when turning Smooth Motion on,
  // "fg" = asked when turning our frame gen on (p = the change waiting for the answer).
  const [smAsk, setSmAsk] = useState<{ kind: "sm" } | { kind: "fg"; p: Partial<Gta6LayerSettings> } | null>(null);
  // Uncapped mode (screen sync off) needs an app restart: rsAsk = the change waiting for the answer.
  const [unc, setUnc] = useState<Gta6UncappedStatus | null>(null);
  // later = what "Not now" applies (null = nothing changes).
  const [rsAsk, setRsAsk] = useState<{ on: boolean; p: Partial<Gta6LayerSettings>; later: Partial<Gta6LayerSettings> | null } | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [scrOn, setScrOn] = useState(false);
  const [uncStatusReady, setUncStatusReady] = useState(!native);
  useEffect(() => {
    if (!native) return;
    gta6UncappedStatus().then(setUnc).catch(e => logGta6Action(`Uncapped mode status: ${String(e)}`)).finally(() => setUncStatusReady(true));
  }, [native]);
  useEffect(() => {
    const start = streamBufferStart.current;
    if (!playing || !start || !uncStatusReady) return;
    const uncapped = !!unc?.active;
    const effective = pacingRule(start.presets, start.savedMs, uncapped);
    const mode = unc?.active === true ? "Uncapped" : unc?.active === false ? "Capped" : "unknown (effective values calculated as Capped)";
    logGta6Action(`stream start buffer: saved jitterMs ${start.savedMs} ms; effective floor ${effective.floorMs} ms, up to ${effective.floorMs + effective.extraMs} ms; mode ${mode}`);
  }, [playing, uncStatusReady, unc?.active]);
  const [notice, setNotice] = useState<{ text: string; actions?: { label: string; run: () => void }[] } | null>(null);
  useEffect(() => { if (!notice || notice.actions) return; const t = window.setTimeout(() => setNotice(null), 8000); return () => window.clearTimeout(t); }, [notice]);
  // AMD recommendation: offer optional settings once, but never enable a preset until the user chooses it.
  useEffect(() => {
    if (!gpu || !fileChecked || !/\bAMD\b|Radeon/i.test(gpu.name)) return;
    try { if (localStorage.getItem(AMD_DEFAULTS_KEY)) return; } catch { return; }
    const current = sRef.current;
    if ((current.presets ?? 0) !== 0 || current.mult !== 0 || (current.blur ?? 0) > 0) {
      logGta6Action(`AMD card (${gpu.name}): own settings kept, recommendation not offered`);
      return;
    }
    const weak = /\bRX\s*(4\d\d|5\d\d|53\d\d|55\d\d|64\d\d|65\d\d)\b|Vega|Radeon\s*(\(TM\)\s*)?Graphics/i.test(gpu.name);
    const recommended = `Smoothest${weak ? " + Low-end GPU" : ""}`;
    setNotice({ text: `AMD card found. Turn on the recommended ${recommended} presets? Nothing changes unless you choose Use recommendations.`,
      actions: [
        { label: "Use recommendations", run: () => {
          try { localStorage.setItem(AMD_DEFAULTS_KEY, "1"); } catch { /* applying the user's choice does not depend on storage */ }
          setS(prev => ({ ...prev, presets: 1 | (weak ? 8 : 0), enabled: true, mix: MIX_ALL, method: methodOf(MIX_ALL), autoLimit: true,
            pace: true, lowDelay: false, jitterMs: 10, blur: 0.15, ownJitterMs: prev.jitterMs ?? 6, ownBlur: prev.blur ?? 0 }));
          logGta6Action(`AMD card (${gpu.name}): user turned on ${recommended} recommendations`);
        } },
        { label: "Keep my settings", run: () => {
          try { localStorage.setItem(AMD_DEFAULTS_KEY, "1"); } catch { /* the user's choice still applies */ }
          logGta6Action(`AMD card (${gpu.name}): user kept their settings`);
        } },
      ] });
  }, [gpu, fileChecked]); // eslint-disable-line react-hooks/exhaustive-deps
  const smFail = (e: unknown) => { logGta6Action(`Smooth Motion: ${String(e)}`); setNotice({ text: `NVIDIA Smooth Motion: ${String(e).replace(/^Error: /, "")} You can check it in the NVIDIA app (Graphics, Global settings).` }); };
  const smSet = async (on: boolean) => { setSmBusy(true); try { const r = await nvidiaSmoothMotion(on); setSm(r); if (r !== null && r !== on) setNotice({ text: `NVIDIA Smooth Motion: the driver did not keep the ${on ? "ON" : "OFF"} setting. Check it in the NVIDIA app (Graphics, Global settings).` }); return true; } catch (e) { smFail(e); return false; } finally { setSmBusy(false); } };
  const onNotice = useCallback((n: Gta6Notice) => {
    if (n === "legacy") setNotice({ text: "Using legacy frame gen (v1)." });
    else setNotice({ text: "RTX upscaling is dropping generated frames on this PC. Frame gen is smoother with RTX off.", actions: [
      { label: "Turn RTX off", run: () => setS(prev => ({ ...prev, vsr: false })) }, { label: "Keep", run: () => {} }] });
  }, []);
  useEffect(() => {
    if (!allowed || !native || (gpu && !/nvidia/i.test(gpu.name))) return;
    void nvidiaSmoothMotion().then(setSm).catch(e => { logGta6Action(`Smooth Motion read: ${String(e)}`); setSm(null); });
  }, [allowed, native, !!gpu]);
  // Smooth Motion is only on while streaming: put the user's own global value back when the stream ends
  // (and when this tab opens, in case an earlier stream did not), and when the GTA 6 tab is left.
  useEffect(() => {
    if (!allowed || !native || playing) return;
    void nvidiaSmoothMotionRestore().then(v => { if (v !== null) { setSm(v); logGta6Action(`Smooth Motion restored to ${v ? "on" : "off"} (stream ended)`); } }).catch(smFail);
  }, [allowed, native, playing]); // eslint-disable-line react-hooks/exhaustive-deps
  // Stream started while Smooth Motion is already on (for example set in the NVIDIA app) and Opti Gods frame gen is on: ask once.
  const askedAtStart = useRef(false);
  useEffect(() => {
    if (!playing) { askedAtStart.current = false; return; }
    if (sm === true && !askedAtStart.current && sRef.current.enabled && fgOn(sRef.current.mult)) { askedAtStart.current = true; setSmAsk({ kind: "fg", p: {} }); }
  }, [playing, sm]);
  useEffect(() => () => { if (isNative()) void nvidiaSmoothMotionRestore().catch(e => reportGta6Error("put NVIDIA Smooth Motion back (check it in the NVIDIA app)", e)); }, []);
  // AMD (5.2.161): AMD Fluid Motion Frames is turned off automatically while a stream runs with Opti Gods frame gen
  // (two frame generators stacked smear), and turned back on when the stream ends, the tab is left or the app closes.
  const isAmd = !!gpu && /\bAMD\b|Radeon/i.test(gpu.name);
  // OGSS (realism filter button): NVIDIA RTX 30-series cards and newer only (leaq, 2026-12-31). Allowed when the card
  // from the Opti Gods hardware scan or the card the player really draws on qualifies.
  const ogssGpuName = hwInfo.gpuName || gpu?.name || "";
  const ogssOk = ogssAllowedOn(hwInfo.gpuName || "") || (!!gpu && ogssAllowedOn(gpu.name));
  // A saved OGSS level (settings from another PC, or an older card fitted since) is switched off once the player's
  // card is known and no card qualifies. Must stay above the `if (!allowed)` return, like every hook here.
  useEffect(() => {
    if (!gpu || ogssOk || (s.look ?? 0) <= 0) return;
    logGta6Action(`OGSS turned off: it needs an NVIDIA RTX 30-series card or newer (this PC: ${ogssGpuName || gpu.name})`);
    setS(prev => ({ ...prev, look: 0 }));
  }, [gpu, ogssOk, s.look]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!allowed || !native || !isAmd) return;
    if (playing && sRef.current.enabled && fgOn(sRef.current.mult)) {
      void amdAfmfOffForStream().then(v => {
        if (v === true) { logGta6Action("AFMF was on: turned off while streaming (turned back on when the stream ends)"); setNotice({ text: "AMD Fluid Motion Frames turned off while you stream, so it doesn't stack with Opti Gods frame gen. It turns back on when you stop." }); }
        else logGta6Action(v === false ? "AFMF already off" : "AFMF not available on this PC/driver");
      }).catch(e => reportGta6Error("turn AMD Fluid Motion Frames off for the stream (turn it off in AMD Software: Gaming, Graphics)", e));
    } else if (!playing) {
      void amdAfmfRestore().then(v => { if (v !== null) logGta6Action("AFMF turned back on (stream ended)"); }).catch(e => reportGta6Error("turn AMD Fluid Motion Frames back on (check AMD Software: Gaming, Graphics)", e));
    }
  }, [allowed, native, isAmd, playing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (isNative()) void amdAfmfRestore().catch(e => reportGta6Error("turn AMD Fluid Motion Frames back on (check AMD Software: Gaming, Graphics)", e)); }, []);
  useEffect(() => {
    if (!allowed || !native) return;
    void gamingModeStatus().then(st => setGm(!!st?.enabled)).catch(() => {});
  }, [allowed, native]);
  // The running GTA 6 stream is the game process while it is actually playing.
  // The Gaming Mode agent boosts the Opti Gods process that renders the stream.
  useEffect(() => {
    if (!native) return;
    void gta6GamingFocus(allowed && playing)
      .catch(e => reportGta6Error("update GTA 6 Gaming Mode state", e));
  }, [allowed, native, playing]);
  useEffect(() => () => {
    if (native) void gta6GamingFocus(false).catch(() => {});
  }, [native]);
  const lastError = useSyncExternalStore(subscribeGta6Errors, getGta6LastError);
  const startXboxStreaming = useCallback(async () => {
    if (starting) return;
    clearGta6LastError();
    setStarting(true);
    try {
      if (ownMode) await own.current?.start();
      else if (usePage) await gta6StreamStart();
      else setCodeOpen(true);
    } catch (error) {
      setOwnStatus("");
      reportGta6Error("start streaming", error);
    } finally {
      setStarting(false);
    }
  }, [ownMode, starting, usePage]);

  useEffect(() => {
    if (platform !== "playstation" || !psLive || psIssued.current || !own.current) return;
    psIssued.current = true;
    void startXboxStreaming();
  }, [platform, psLive, startXboxStreaming, ownMode]);

  // Selecting Xbox starts Remote Play automatically. If this PC has not been
  // signed in yet, finish the code sign-in first and then start the connection.
  useEffect(() => {
    if (!autoStartXbox.current || autoStartXboxIssued.current || platform !== "xbox" || !native || !xboxStatusReady || usePage) return;
    if (!xb) {
      setCodeOpen(true);
      return;
    }
    if (!own.current) return;
    autoStartXboxIssued.current = true;
    void startXboxStreaming();
  }, [native, ownMode, platform, startXboxStreaming, usePage, xb, xboxStatusReady]);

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
      setAreaW(r.width); setAreaH(r.height);
      if (Math.abs(r.width - panelW.current) > 20) { panelW.current = r.width; setPanelH(0); }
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
    const timers = [2500, 6000, 12000].map(ms => window.setTimeout(() => { void gta6StreamSettings(pageSettings(sRef.current)).catch(() => {}); }, ms));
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

  // Settings file: read once at start (before anything is written to it); the newer of the two copies is used.
  useEffect(() => {
    if (!native) return;
    void gta6SettingsLoad().then(raw => {
      const f = raw ? JSON.parse(raw) as { at?: number; s?: unknown } : null;
      if (f?.s && (f.at ?? 0) > localSettingsAt) {
        const fromFile = loadSettings(JSON.stringify(f.s));
        setS(fromFile);
        logGta6Action(`settings at start: restored from the Opti Gods folder (app storage was ${localSettingsAt ? "older" : "empty"}): ${settingsText(fromFile)}`);
      } else logGta6Action(`settings at start: ${settingsText(loadSettings())} (${f?.s ? "file and app storage match" : "no settings file yet"})`);
    }).catch(e => logGta6Action(`settings file: could not read (${String(e)})`)).finally(() => setFileChecked(true));
  }, [native]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    if (fileChecked && native) {
      const at = Date.now();
      try { localStorage.setItem(SETTINGS_AT_KEY, String(at)); } catch { /* storage full */ }
      void gta6SettingsSave(JSON.stringify({ at, s })).catch(e => logGta6Action(`settings file: could not save (${String(e)})`));
    }
    if (allowed && native && platform === "xbox") void gta6StreamSettings(pageSettings(s)).catch(() => { /* view not open yet */ });
  }, [s, allowed, native, platform, fileChecked]);
  // Named presets are device-local. In the Windows app, the AppData file wins when it is newer
  // than the WebView copy so clearing browser storage cannot remove a user's saved tuning profiles.
  useEffect(() => {
    if (!native) return;
    void gta6PresetsLoad().then(raw => {
      let localAt = 0;
      try { localAt = Number(localStorage.getItem(GTA6_PRESETS_AT_KEY)) || 0; } catch { /* no local copy */ }
      const fromFile = parseGta6PresetCollection(raw);
      if (fromFile.at > localAt) setPresetCollection(fromFile);
    }).catch(e => logGta6Action(`preset file: could not read (${String(e)})`))
      .finally(() => setPresetStoreChecked(true));
  }, [native]);
  useEffect(() => {
    if (!presetStoreChecked) return;
    const stored = { ...presetCollection, version: 1, at: Date.now() };
    try {
      localStorage.setItem(GTA6_PRESETS_STORAGE_KEY, JSON.stringify(stored));
      localStorage.setItem(GTA6_PRESETS_AT_KEY, String(stored.at));
    } catch (e) { logGta6Action(`preset browser storage: could not save (${String(e)})`); }
    if (native) void gta6PresetsSave(JSON.stringify(stored)).catch(e => logGta6Action(`preset file: could not save (${String(e)})`));
  }, [presetCollection, presetStoreChecked, native]);

  // Must stay above the `if (!allowed) return` (5.2.168 crash: React #310 when access loads after the first render).
  // Last Screen check result, shown in the stats panel (Uncapped: frames that really reached the screen).
  const [scrLast, setScrLast] = useState<{ shown: number; tearing: boolean } | null>(null);
  const activePreset = presetCollection.presets.find(preset => preset.id === presetCollection.activePresetId) ?? null;
  const currentMatchesActive = !!activePreset && presetSettingsMatch(s, activePreset.settings);
  // 5.2.204 (log only): a numbered "setup" line when the mode, a setting, fullscreen or the saved preset changes, so
  // every 10-second report in the downloaded log names the setup it was made with. It waits until the saved settings
  // and presets are read and until changes have rested for 0.8 s (a slider being dragged gives one line).
  const setupUncapped = unc ? !!unc.active : null;
  const setupPreset = activePreset ? `${activePreset.name} (${currentMatchesActive ? "settings unchanged since it was applied" : "settings changed since it was applied"})` : "none applied";
  const setupPlayer = platform === "xbox" ? (usePage ? "Microsoft's Xbox page" : "Opti Gods (Xbox)") : platform === "playstation" ? PS_SETUP_PLAYER : "none picked yet";
  useEffect(() => {
    if (!allowed || !fileChecked || !presetStoreChecked) return;
    const t = window.setTimeout(() => {
      try {
        logGta6Setup([
          `mode ${setupUncapped === null ? "not known" : setupUncapped ? "Uncapped (screen sync off)" : "Capped (synced to the screen)"}`,
          ...settingsParts(s),
          `pacing buffer rule ${pacingRuleText(pacingRule(s.presets ?? 0, s.jitterMs ?? 6, !!setupUncapped))}`,
          `Low-end GPU limits ${lowEndWords(s)}`,
          `fullscreen ${onOff(fs)}`,
          `saved preset ${setupPreset}`,
          `NVIDIA Smooth Motion ${smWords(sm)}`,
          `Gaming Mode ${onOff(gm)}`,
          `player ${setupPlayer}`,
        ], { ...s, fullscreen: fs, uncapped: setupUncapped, savedPreset: activePreset?.name ?? null });
      } catch (e) { logGta6Action(`setup line: could not be worked out (${String((e as Error)?.message ?? e)})`); }
    }, 800);
    return () => window.clearTimeout(t);
  }, [allowed, fileChecked, presetStoreChecked, s, setupUncapped, fs, setupPreset, sm, gm, setupPlayer]); // eslint-disable-line react-hooks/exhaustive-deps
  // 5.2.204 (log only): F8 marks a stutter or gap and F9 marks smearing, while the stream plays and this tab is in
  // front. A chime confirms the mark; nothing is drawn over the picture.
  const [marks, setMarks] = useState(0);
  const mark = useCallback((kind: "stutter or gap" | "smear or ghosting", how: string) => { markGta6Moment(kind, how); setMarks(n => n + 1); }, []);
  useEffect(() => {
    if (!allowed || !playing || away) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "F8" && e.key !== "F9") || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      mark(e.key === "F8" ? "stutter or gap" : "smear or ghosting", e.key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowed, playing, away, mark]);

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
  // Changing a setting by hand turns off only the presets that own it (their buttons go dark); the rules are in
  // applySettingsChange (gta6-preset-buttons.ts). Before 5.2.204 any of those changes turned all four presets off.
  const fgActive = (x: Gta6LayerSettings) => x.enabled && fgOn(x.mult);
  const set = (p: Partial<Gta6LayerSettings>, force = false) => {
    // Turning Opti Gods frame gen on while NVIDIA Smooth Motion is on asks first: never both.
    if (!force && sm === true && fgActive({ ...s, ...p }) && !fgActive(s)) { setSmAsk({ kind: "fg", p }); return; }
    setS(prev => applySettingsChange(prev, p));
  };
  const applySavedPreset = (id: string) => {
    const preset = presetCollection.presets.find(item => item.id === id);
    if (!preset) return;
    // Every tuning setting is set (see presetToApply), so the result never depends on the settings before it.
    const settings = presetToApply(preset.settings);
    if (sm === true && fgActive({ ...s, ...settings }) && !fgActive(s)) {
      pendingPresetId.current = id;
      setSmAsk({ kind: "fg", p: settings });
      return;
    }
    pendingPresetId.current = null;
    setPresetCollection(current => ({ ...current, activePresetId: id }));
    // A multiplier above the screen asks to restart into Uncapped, like picking it by hand; "Not now" still applies
    // the preset, with the frames capped to the screen until Uncapped is on.
    withMode(settings);
    logGta6Action(`saved preset applied: ${preset.name}: ${settingsText({ ...s, ...settings })}`);
  };
  // NVIDIA Smooth Motion switch: only while streaming, and never together with Opti Gods frame gen.
  const toggleSm = async () => {
    if (sm === null) { setFgOpen(true); return; }
    if (sm === undefined) { try { const r = await nvidiaSmoothMotion(); setSm(r); if (r === null) setFgOpen(true); } catch (e) { smFail(e); } return; }
    if (!sm) {
      if (!playing) { setNotice({ text: "Start streaming first: Opti Gods only turns NVIDIA Smooth Motion on while you stream, and turns it back off when you stop." }); return; }
      if (fgActive(s)) { setSmAsk({ kind: "sm" }); return; }
    }
    await smSet(!sm);
  };
  const mix = mixOf(s);
  const v2 = (s.engine ?? "v2") === "v2";
  const MIXES = [MIX_ALL, MIX_TRACK, MIX_AWARE, MIX_BLEND];
  const shortMix = (m: number) => (m === MIX_ALL ? "All 3 modes" : mixName(m));
  // Presets are separate switches that work together; each lights up red while it is on. 5.2.204: each one only
  // changes what it owns, so a hand-tuned setup (sharpness, ghost suppression, search range, multiplier...) is kept.
  // What each button writes is in gta6-preset-buttons.ts:
  //  Smoothest (1): pacing buffer 10 ms (in Uncapped it starts at 16 ms and also covers uneven game frames, see
  //    gta6-pacing-rule.ts) and light 15% motion blur.
  //  Lowest delay (4): pacing buffer 2 ms (4 ms together with Smoothest; it lowers how high the buffer may go).
  //  Max FPS (2): the multiplier: 8x, or Uncapped when that is already picked.
  //  Low-end GPU (8): nothing saved. While on, the motion search is limited to 7, auto quality stays at level 2 or
  //    lower quality, and the far ring of the search is skipped (all in the player, when it is used).
  const pre = s.presets ?? 0;
  // Max FPS is lit only while it is really running: Uncapped mode active (lights up after the restart, not on "Not now").
  const smoothOn = !!(pre & 1), maxOn = !!(pre & 2) && (!unc || !!unc.active), fastOn = !!(pre & 4), lowOn = !!(pre & 8);
  // Multipliers above the screen's refresh rate (and Uncapped) need Uncapped mode (going back to Capped is the Capped/Uncapped button).
  const needsRestart = (m: number | undefined): boolean | null => {
    if (!unc || m === undefined) return null;
    const up = m === UNCAPPED || (m >= 2 && m <= 8 && (hzL > 0 ? gameL * m > hzL + 2 : m >= 6));
    if (up && !unc.active) return true;
    return null;
  };
  const withMode = (p: Partial<Gta6LayerSettings>, later: Partial<Gta6LayerSettings> | null = p) => { const on = needsRestart(p.mult); if (on === null) set(p); else setRsAsk({ on, p, later }); };
  const restartNow = async (on: boolean, p: Partial<Gta6LayerSettings>) => {
    logGta6Action(`restart for Uncapped mode ${on ? "on" : "off"}`);
    setRsAsk(null); set(p, true); setRestarting(true);
    try { localStorage.setItem("og-return-route", JSON.stringify({ path: "/gta6", at: Date.now() })); } catch { /* storage full */ }
    await new Promise(r => window.setTimeout(r, 700));
    carryGta6LogOverRestart(on ? "into Uncapped mode" : "back to Capped mode");
    try { await gta6UncappedRestart(on); } catch (e) { setRestarting(false); reportGta6Error("restart for Uncapped mode", e); }
  };
  // Other presets never restart the app: Capped/Uncapped is its own button. Max FPS = 8x (capped to the screen while Capped).
  // Turning Max FPS on while Capped asks to restart into Uncapped (8x is above the screen); "Not now" keeps 8x capped to the screen.
  // "Not now" on Max FPS changes nothing (the button stays off until the restart into Uncapped).
  // Each button only changes what it owns (gta6-preset-buttons.ts).
  const togglePreset = (bit: number) => bit === 8 ? set(lowEndChange(s))
    : bit === 2 ? (maxOn ? set(maxFpsChange(s, false)) : withMode(maxFpsChange(s, true), null)) : set(togglePacingPreset(s, bit));
  // Capped / Uncapped button: shows the mode the app is really running in; a click asks to restart into the other one.
  const uncActive = !!unc?.active;
  // Downloaded log (5.2.204): starts with the setup in words and a preset code for these settings, so a preset can be
  // asked for from the log and the answer pasted into Saved presets > Import.
  const saveLog = () => {
    // These lines must never stop the log from being saved: a line that cannot be worked out says so, the others stay.
    const part = (label: string, make: () => string) => { try { return `${label}: ${make()}`; } catch (e) { return `${label}: could not be worked out (${String((e as Error)?.message ?? e)})`; } };
    const about = [
      part("Local time when saved", () => `${new Date().toString()}`),
      part("PC", () => `${hwInfo.systemModel || "model not known"}; CPU ${hwInfo.cpuLabel}; RAM ${hwInfo.ramLabel}; graphics card ${hwInfo.gpuName}${gpu ? `; the player draws on ${gpu.name} (motion tracking ${gpu.motionOk ? "available" : "not available"})` : "; the player has not started since Opti Gods was opened"}`),
      part("Screen", () => `${window.screen.width}x${window.screen.height} at Windows scale ${Math.round((window.devicePixelRatio || 1) * 100)}% (${nativeH} lines high)${hwInfo.resolution ? `, Windows reports ${hwInfo.resolution}` : ""}, refresh rate ${hzL ? `${hzL} Hz` : "not measured yet"}, game frame rate taken as ${gameL} FPS, app window ${window.innerWidth}x${window.innerHeight}, fullscreen ${onOff(fs)}`),
      part("Player", () => `${setupPlayer}; streaming now: ${playing ? "yes" : "no"}; NVIDIA Smooth Motion ${smWords(sm)}; Gaming Mode ${onOff(gm)}; controller on this PC ${onOff(pad)}`),
      part("Mode", () => `${unc ? (uncActive ? "Uncapped (screen sync off)" : "Capped (synced to the screen)") : "not known (not the Windows app)"}`),
      part("Settings", () => `${settingsWords(s)}`),
      part("Pacing buffer rule", () => `${pacingRuleText(pacingRule(pre, s.jitterMs ?? 6, uncActive))}`),
      part("Low-end GPU limits", () => `${lowEndWords(s)}`),
      part("Saved preset", () => `${activePreset ? `${activePreset.name} (${currentMatchesActive ? "settings unchanged since it was applied" : "settings changed since it was applied"})` : "none applied"}`),
      part("Preset code for these settings (Settings > Advanced > Saved presets > Import)", () => `${exportGta6Preset(activePreset && currentMatchesActive ? activePreset.name : "From log", s)}`),
    ];
    downloadGta6Log({
      settings: s,
      fullscreen: fs,
      selectedPreset: activePreset ? { id: activePreset.id, name: activePreset.name, matchesCurrentSettings: currentMatchesActive } : null,
    }, about);
  };
  const toggleUnc = () => { if (unc) setRsAsk({ on: !uncActive, p: {}, later: null }); };
  // Screen check (5.2.159): Intel PresentMon (already used by the performance recorder; first use downloads the pinned
  // official tool) measures for 60 s what the WebView2 browser really hands to Windows and how Windows shows it.
  // "Composed" = Windows draws it with the desktop (never above the screen's Hz); "Independent Flip" = the app owns the screen.
  const screenCheck = async () => {
    if (scrOn) return;
    setScrOn(true);
    try {
      const before = await readFpsCapture().catch(() => null);
      const ours = !before?.active;
      if (ours) { logGta6Action(`screen check: starting PresentMon${before?.tool_ready ? "" : " (first use: downloading the official Intel tool)"}`); await startFpsCapture(); }
      for (let i = 0; i < 12; i++) {
        await new Promise(r => window.setTimeout(r, 5000));
        const p = await readWebviewPresents();
        if (p?.presented) setScrLast({ shown: Math.round(p.displayed ?? 0), tearing: !!p.tearing });
        const fs = window.innerWidth >= window.screen.width - 2 && window.innerHeight >= window.screen.height - 2;
        const where = `${fs ? "fullscreen" : "windowed"}, ${document.hasFocus() ? "in front" : "tabbed out"}`;
        logGta6Action(p?.presented ? `screen check: sent to Windows ${Math.round(p.presented)}/s, reached the screen ${Math.round(p.displayed ?? 0)}/s, mode "${p.mode}", tearing ${p.tearing ? "allowed" : "not allowed"}, ${where} (${p.chains} WebView2 swap chains)` : `screen check: no WebView2 frames seen${p?.active ? "" : " (capture not running)"}, ${where}`);
      }
      if (ours) await stopFpsCapture();
      logGta6Action("screen check: done");
    } finally { setScrOn(false); }
  };
  // Motion blur button: strong RSMB-style blur (60%) on top of whatever presets are lit; off goes back to the
  // preset's own blur (Smoothest keeps its light 15%). Presets stay lit.
  const blurOn = isMotionBlurEnabled(s.blur);
  const toggleBlur = () => set(blurButtonChange(s));
  // Multiplier pill / list: only the multiplier changes. Smoothest, Lowest delay and Low-end GPU stay lit;
  // Max FPS (uncapped) is lit exactly while the multiplier is on Uncapped.
  // "Not now" on a multiplier above the screen keeps it capped to the screen, with Max FPS off.
  const pickMult = (m: number) => { const p = { mult: m, presets: m === 8 || m === UNCAPPED ? pre | 2 : pre & ~2, ...(fgOn(m) ? { enabled: true } : {}) }; withMode(p, { ...p, presets: p.presets & ~2 }); };
  const modeBits = pre & 5, modeIdx = modeBits === 1 ? 0 : modeBits === 0 ? 1 : modeBits === 4 ? 2 : -1;
  // 5.2.204: a Mode keeps the multiplier (it used to go back to Match screen); frame generation off = Match screen.
  const pickMode = (bits: number) => set(pickModeChange(s, bits));
  // Multiplier labels with the result on this screen (165 Hz from 30: 5x = 150 fps, may judder).
  const hzL = stats?.hz || savedHz(), gameL = stats?.fps ? (Math.abs(stats.fps - 60) <= 4 ? 60 : 30) : 30;
  const multLabel = (m: number) => {
    if (m === 1) return "Off";
    if (m === 0) return hzL ? `Match screen · ${hzL} fps` : "Match screen";
    if (m === UNCAPPED) return `Uncapped · ${gameL * 8} fps`;
    const want = gameL * m, over = !!hzL && want > hzL + 2, judder = !over && !!hzL && hzL % want > 0.5;
    return `${m}x · ${want} fps${over ? " (Uncapped mode)" : judder ? " (may judder)" : ""}`;
  };
  // Short two-line label for the round quick button (the full label above goes in its tooltip).
  const multShort = (m: number): [string, string] => {
    if (m === 1) return ["Off", ""];
    if (m === 0) return ["Screen", hzL ? `${hzL} fps` : "match"];
    if (m === UNCAPPED) return ["Uncapped", `${gameL * 8} fps`];
    const want = gameL * m;
    return [`${m}x`, `${want} fps`];
  };
  const presetCls = (on: boolean) => cn("rounded-full px-3 py-1 text-xs font-bold text-white", on ? "" : "bg-white/10 hover:bg-white/20");
  const presetStyle = (on: boolean) => (on ? { background: "#d4121f", boxShadow: "0 0 12px rgba(255,30,50,.6)" } : undefined);
  // Quick buttons in the top row: each click moves to the next choice (same settings as the Settings panel).
  const next = <T,>(list: T[], cur: T) => list[(list.indexOf(cur) + 1) % list.length];
  const METHOD_NAMES = ["Blend", "Motion-aware", "Motion tracking"];
  const methods = ownMode ? [2, 1, 0] : [1, 0];
  const outs = [0, 1080, 1440, 2160].filter(v => v === 0 || v <= nativeH + 8);
  const outName = (v: number) => (v === 0 ? "Fit" : v === 2160 ? "4K" : `${v}p`);
  const rtxOk = ownMode && (!gpu || isNvidiaRtx(gpu.name));
  const quickItems = (
    <>
                  <button type="button" data-testid="button-gta6-quick-mult" title={s.mult === UNCAPPED ? `${multLabel(s.mult)}. Uncapped: 8 new frames per game frame. ${uncappedTip(hzL)}` : `${multLabel(s.mult)}. Frame multiplier (click for the next one). Screen = one new frame for every screen refresh; 2x-8x cap it (may judder = does not divide evenly into your refresh rate); Uncapped = 8 per game frame, above your refresh rate`} onClick={guard("quick multiplier", () => pickMult(next(MULTS, s.mult)))} className={cn("flex h-9 w-[76px] shrink-0 flex-col items-center justify-center rounded-full px-1 text-center font-bold leading-none text-white whitespace-nowrap disabled:opacity-40", fgOn(s.mult) ? "" : "bg-white/10")} style={fgOn(s.mult) ? { backgroundImage: GRAD } : undefined}>{(() => { const [a, b] = multShort(s.mult); return <><span className="text-[11px]">{a}</span>{b && <span className="mt-0.5 text-[9px] font-semibold opacity-90">{b}</span>}</>; })()}</button>
                {ownMode && <button type="button" data-testid="button-gta6-quick-out" title={s.vsr ? "Output resolution (not used while RTX is on: NVIDIA upscales to your screen size)" : "Output resolution (click for the next one)"} onClick={guard("quick output", () => set({ out: next(outs, outs.includes(s.out ?? 0) ? (s.out ?? 0) : 0) }))} className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20 disabled:opacity-40">{outName(s.out ?? 0)}</button>}
                {rtxOk && <button type="button" data-testid="button-gta6-quick-rtx" aria-pressed={!!s.vsr} title={RTX_TIP} onClick={guard("quick NVIDIA RTX upscaling", () => set({ vsr: !s.vsr }))} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", s.vsr ? "" : "bg-white/10 hover:bg-white/20")} style={s.vsr ? { background: "#76b900" } : undefined}>RTX {s.vsr ? "ON" : "OFF"}</button>}
                {ownMode && <button type="button" data-testid="button-gta6-preset-smooth" aria-pressed={smoothOn} title="Smoothest: a larger pacing buffer so frames land evenly (10 ms; in Uncapped it starts at 16 ms and also covers uneven game frames) and light 15% motion blur. Your multiplier, sharpness, ghost suppression and search range stay as you set them. Turning it off puts your own buffer and blur back. Works together with the other presets." onClick={guard("preset smoothest", () => togglePreset(1))} className={presetCls(smoothOn)} style={presetStyle(smoothOn)}>Smoothest</button>}
                {ownMode && unc && <button type="button" data-testid="button-gta6-uncapped" aria-pressed={uncActive} title={uncActive ? `Uncapped: screen sync is off, frames can go above your ${hzL || ""} Hz screen (up to 240 from 30, some tearing possible). Click to restart into Capped.` : `Capped: frames stop at your ${hzL || ""} Hz screen (no tearing). Click to restart into Uncapped (up to 240 from 30).`} onClick={guard("capped/uncapped button", toggleUnc)} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", uncActive ? "" : "bg-zinc-600 hover:bg-zinc-500")} style={uncActive ? { background: "#d4121f", boxShadow: "0 0 12px rgba(255,30,50,.6)" } : undefined}>{uncActive ? "Uncapped" : "Capped"}</button>}
                {ownMode && isNative() && <button type="button" data-testid="button-gta6-screen-check" disabled={scrOn} title="Screen check: for 60 s, measures how many frames really reach your screen (Intel PresentMon; the first use downloads the official tool). Results go in the log." onClick={guard("screen check", screenCheck)} className="rounded-full bg-zinc-600 px-3 py-1 text-xs font-bold text-white hover:bg-zinc-500 disabled:opacity-60">{scrOn ? "Checking..." : "Screen check"}</button>}
                {ownMode && <button type="button" data-testid="button-gta6-preset-max" aria-pressed={maxOn} title={`Max FPS: 8x frame generation (8 new frames per game frame). ${uncActive ? "Uncapped: up to 240 from a 30 FPS game." : `Capped: tops out at your ${hzL || "screen's"} fps; switch to Uncapped for 240.`} Only changes the multiplier; off goes back to Match screen. Works together with the other presets.`} onClick={guard("preset max fps", () => togglePreset(2))} className={presetCls(maxOn)} style={presetStyle(maxOn)}>Max FPS</button>}
                {ownMode && <button type="button" data-testid="button-gta6-preset-fast" aria-pressed={fastOn} title="Lowest delay: a small 2 ms pacing buffer (4 ms together with Smoothest, where it lowers how high the buffer may go). Your other settings stay as you set them. Turning it off puts your own buffer back. Works together with the other presets." onClick={guard("preset lowest delay", () => togglePreset(4))} className={presetCls(fastOn)} style={presetStyle(fastOn)}>Lowest delay</button>}
                {ownMode && v2 && <button type="button" data-testid="button-gta6-preset-lowend" aria-pressed={lowOn} title="Low-end GPU: a lighter motion search for GTX 1650-class cards (search range 7 at most, auto quality at level 2 or lighter). It no longer changes your sharpness or your saved search range. Works together with the other presets." onClick={guard("preset low-end gpu", () => togglePreset(8))} className={presetCls(lowOn)} style={presetStyle(lowOn)}>Low-end GPU</button>}
                {ownMode && <button type="button" data-testid="button-gta6-motion-blur" aria-pressed={blurOn} title="Motion blur (RSMB style): smooth, wavy blur along the motion for driving and clips. Made from the frame generation motion, so frame generation turns on with it. The HUD stays sharp. Each click goes up 25%, 50%, 75%, 100%, then off. Works together with the presets." onClick={guard("motion blur button", toggleBlur)} className={presetCls(blurOn)} style={presetStyle(blurOn)}>Motion blur {blurOn ? "ON" : "OFF"}</button>}
    </>
  );
  const quick = <span className="flex flex-wrap items-center justify-center gap-1 max-w-full rounded-3xl border border-white/25 p-1 [&_button]:whitespace-nowrap [&_button]:shrink-0" data-testid="gta6-quick">{quickItems}</span>;
  // Game mode: turning it off asks first (popup says what stops); turning it on works at once.
  const toggleGm = async () => {
    if (gm) { setGmAsk(true); return; }
    setGmBusy(true);
    try { const st = await enableGamingMode(); setGm(!!st?.enabled || true); playOptimizationActionSound(); } finally { setGmBusy(false); }
  };
  const confirmGmOff = async () => {
    setGmAsk(false); setGmBusy(true);
    try { await disableGamingMode(); setGm(false); } finally { setGmBusy(false); }
  };
  // Brightness button (hotbar + fullscreen bar): each click goes up 25%, then back to 0; red at 100% like Sharp.
  const BRIGHT_STEPS = [0, 0.25, 0.5, 0.75, 1];
  const brightBtn = (testId: string) => (
    <button type="button" data-testid={testId} title="Brightness (click for the next step: 25%, 50%, 75%, 100%, then 0%)" onClick={guard("brightness button", () => set({ bright: BRIGHT_STEPS.find(v => v > (s.bright ?? 0) + 0.001) ?? 0 }))} className={presetCls((s.bright ?? 0) >= 0.999)} style={presetStyle((s.bright ?? 0) >= 0.999)}>Brightness {Math.round((s.bright ?? 0) * 100)}%</button>
  );
  // OGSS button (Opti Gods Super Shading; hotbar + fullscreen bar): 4 layers, each click adds one (25%, 50%, 75%,
  // 100%), then off; red at 100% like Sharp. Opti Gods' own realism filter in the frame generation v2 output pass.
  // It is not NVIDIA DLSS 5 (NVIDIA's own AI model, native software only) and must never be described as DLSS or AI.
  // Locked (it explains why when clicked) unless an NVIDIA RTX 30-series card or newer is detected.
  const OGSS_NEEDS = "OGSS needs an NVIDIA RTX 30-series graphics card or newer.";
  const lookBtn = (testId: string) => (
    <button type="button" data-testid={testId} aria-pressed={(s.look ?? 0) > 0} aria-disabled={!ogssOk}
      title={ogssOk ? "OGSS (Opti Gods Super Shading): Opti Gods' own realism filter. Each click adds a layer (25%, 50%, 75%, 100%), then off. A layer deepens small shadows, lifts highlights on shiny surfaces, keeps skin tones soft and warm, and adds richer colour. It runs in the same step as Sharp. It is Opti Gods' own filter, not NVIDIA DLSS and not AI." : `${OGSS_NEEDS} Opti Gods detected: ${ogssGpuName || "no graphics card yet"}.`}
      onClick={guard("ogss button", () => {
        if (!ogssOk) { setNotice({ text: `${OGSS_NEEDS} Opti Gods detected: ${ogssGpuName || "no graphics card yet (run a scan in AI Optimize)"}.` }); return; }
        set({ look: BRIGHT_STEPS.find(v => v > (s.look ?? 0) + 0.001) ?? 0 });
      })}
      className={cn(presetCls(ogssOk && (s.look ?? 0) >= 0.999), !ogssOk && "opacity-50")} style={presetStyle(ogssOk && (s.look ?? 0) >= 0.999)}>OGSS {ogssOk ? `${Math.round((s.look ?? 0) * 100)}%` : "locked"}</button>
  );
  // The hotbar in the header: Game mode, FPS counter (with its move button) and the quick buttons.
  const hotbar = (
    <span className="flex flex-wrap items-center justify-center gap-1 max-w-full rounded-3xl border border-white/25 p-1 [&_button]:whitespace-nowrap [&_button]:shrink-0" data-testid="gta6-hotbar">
      <button type="button" data-testid="button-gta6-gaming-mode" aria-pressed={gm} disabled={gmBusy} title={gm ? "Game mode is on: Opti Gods keeps the game at High priority and slows background apps while you play. Click to turn it off." : "Game mode: optimizes your PC for the GTA 6 stream while you play. Click to turn it on."}
        onClick={guard("gaming mode", toggleGm)} className={cn("flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold text-white disabled:opacity-60", gm ? "" : "bg-white/10 hover:bg-white/20")} style={gm ? { background: "#d4121f", boxShadow: "0 0 12px rgba(255,30,50,.6)" } : undefined}><Zap className="w-3.5 h-3.5" />Game mode {gm ? "ON" : "OFF"}</button>
      <span className={cn("flex items-center gap-1 rounded-full py-1 pl-3 pr-1 text-xs font-bold text-white", s.hud ? "" : "bg-white/10")} style={s.hud ? { backgroundImage: GRAD } : undefined}>
        <button type="button" data-testid="button-gta6-fps" aria-pressed={s.hud} onClick={guard("toggle fps counter", () => { if (s.hud && moveHud) { setMoveHud(false); void gta6StreamHudMove(false); } set({ hud: !s.hud }); })}>FPS {s.hud ? "ON" : "OFF"}</button>
        <button type="button" data-testid="button-gta6-fps-move" title={moveHud ? "Locked in place when you click again" : "Click to move the FPS counter, click again to lock it"} disabled={!s.hud} aria-pressed={moveHud} onClick={guard("move fps counter", async () => { const n = !moveHud; await gta6StreamHudMove(n); setMoveHud(n); })} className={cn("rounded-full p-1 disabled:opacity-40", moveHud ? "bg-white text-black" : "bg-black/30 hover:bg-black/50")}>{moveHud ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}</button>
      </span>
      {quickItems}
      {brightBtn("button-gta6-hotbar-bright")}
      {ownMode && v2 && lookBtn("button-gta6-hotbar-ogss")}
    </span>
  );
  const SHARP = [0, 0.25, 0.5, 0.75, 1];
  const fsBar = (
    <>
      {quick}
      <span className="flex items-center gap-1 rounded-full border border-white/25 p-1" data-testid="gta6-fs-extra">
        <button type="button" data-testid="button-gta6-fs-unfreeze" title="Unfreeze: restarts the video and asks the Xbox for a fresh picture" onClick={guard("fullscreen unfreeze", () => own.current?.unfreeze())} className="rounded-full px-3 py-1 text-xs font-bold text-white" style={{ background: "#0e7a3a" }}>Unfreeze</button>
        <button type="button" data-testid="button-gta6-fs-layer" aria-pressed={s.enabled} title="Opti Gods layer (frame gen + sharpen). OFF shows the Xbox picture untouched." onClick={guard("fullscreen layer switch", () => set({ enabled: !s.enabled }))} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", s.enabled ? "" : "bg-white/10 hover:bg-white/20")} style={s.enabled ? { backgroundImage: GRAD } : undefined}>Layer {s.enabled ? "ON" : "OFF"}</button>
        <button type="button" data-testid="button-gta6-fs-controller" aria-pressed={pad} title="Controller on this PC: OFF stops this PC's controller from reaching the Xbox. A controller plugged into the Xbox itself always works." onClick={guard("fullscreen controller switch", () => { const n = !pad; own.current?.controller(n); setPad(n); })} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", pad ? "" : "bg-white/10 hover:bg-white/20")} style={pad ? { backgroundImage: GRAD } : undefined}>Controller {pad ? "ON" : "OFF"}</button>
        <button type="button" data-testid="button-gta6-fs-fps" aria-pressed={s.hud} onClick={guard("fullscreen fps counter", () => set({ hud: !s.hud }))} className={cn("rounded-full px-3 py-1 text-xs font-bold text-white", s.hud ? "" : "bg-white/10 hover:bg-white/20")} style={s.hud ? { backgroundImage: GRAD } : undefined}>FPS {s.hud ? "ON" : "OFF"}</button>
        <button type="button" data-testid="button-gta6-fs-sharp" title="Sharpness (click for the next step)" onClick={guard("fullscreen sharpness", () => set({ sharpen: SHARP.find(v => v > s.sharpen + 0.001) ?? 0 }))} className={presetCls(s.sharpen >= 0.999)} style={presetStyle(s.sharpen >= 0.999)}>Sharp {Math.round(s.sharpen * 100)}%</button>
        {brightBtn("button-gta6-fs-bright")}
        {ownMode && v2 && lookBtn("button-gta6-fs-ogss")}
      </span>
    </>
  );
  // Stats box beside the picture when there is room on the side, so the picture keeps its full height.
  // 5.2.167: decided from the picture size it would have with the box beside it (full height), not the current
  // picture. Before, the box under the picture shrank the picture, which made room for the box beside it, which
  // grew the picture again: the window size flipped between two sizes (1138x640 and 1250x703 on a 1080p screen).
  const panelOn = ownMode && playing && !fs && !!stats;
  const fullH = areaH + (panelOn && !sideNow.current ? panelH + 8 : 0);
  const statsSide = areaW - Math.min(areaW, (fullH * 16) / 9) >= 440;
  sideNow.current = statsSide;
  const pill = "flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold text-white";
  return (
    <AppLayout>
      <div className="relative p-3 flex flex-col gap-2 overflow-hidden" style={{ display: away ? "none" : undefined, height: "calc(100vh - 104px)", background: "radial-gradient(120% 80% at 50% 0%, #2d0a4a 0%, #1D002E 55%, #12001c 100%)" }}>
        {native && streamUi && (
          <div className="shrink-0 flex flex-col items-center gap-2" data-testid="gta6-start-row">
            {playing ? (
              <button type="button" data-testid="button-gta6-stop" onClick={guard("stop streaming", async () => { if (ownMode) await own.current?.stop(); else await gta6StreamReload(); setPlaying(false); })} className={cn(pill, "px-6")} style={{ background: "#d4121f" }}><X className="w-4 h-4" />Stop streaming</button>
            ) : (
              <button type="button" data-testid="button-gta6-start" disabled={starting || (ownMode && !!ownStatus)} onClick={guard("start streaming", startXboxStreaming)} className={cn(pill, "px-6 disabled:opacity-60")} style={{ backgroundImage: GRAD }}><Play className="w-4 h-4" />{starting || (ownMode && !!ownStatus) ? "Connecting…" : "Start streaming"}</button>
            )}
            <div className="flex items-center gap-2 flex-wrap justify-center" data-testid="gta6-action-row">
              <button type="button" data-testid="button-gta6-unfreeze" onClick={guard("unfreeze", async () => { if (ownMode) own.current?.unfreeze(); else await gta6StreamUnfreeze(); })} className={pill} style={{ background: "#0e7a3a" }}><Zap className="w-4 h-4" />Unfreeze</button>
              <button type="button" data-testid="button-gta6-refresh" onClick={guard("refresh stream page", async () => { setPlaying(false); if (ownMode) { await own.current?.stop(); await startXboxStreaming(); } else await gta6StreamReload(); })} className={cn(pill, "border border-white/25 hover:bg-white/10")}><RefreshCw className="w-4 h-4" />Refresh</button>
              <button type="button" data-testid="button-gta6-fullscreen" onClick={guard("fullscreen", async () => { if (ownMode) own.current?.fullscreen(true); else await gta6StreamFullscreen(true); })} className={cn(pill, "border border-white/25 hover:bg-white/10")}><Maximize2 className="w-4 h-4" />Fullscreen</button>
              <button type="button" data-testid="button-gta6-settings" onClick={() => setShowSettings(v => !v)} className={cn(pill, "border border-white/25 hover:bg-white/10")}><SlidersHorizontal className="w-4 h-4" />Settings</button>
            </div>
          </div>
        )}
        <div className="flex items-end justify-between shrink-0">
          <div>
            {(user || xb || account || platform === "xbox") && (
                <div data-testid="gta6-profile" className="flex w-[132px] shrink-0 flex-col items-center gap-1 text-center text-xs font-bold text-white" title={user ? "Xbox profile" : "Opti Gods account (Xbox profile not detected)"}>
                  {(user?.i || xb?.picture || account?.avatarUrl) && <img src={user?.i || xb?.picture || account?.avatarUrl || ""} alt="" className="h-10 w-10 rounded-full border-2 border-white/60 object-cover" referrerPolicy="no-referrer" />}
                  <span className="max-w-[128px] truncate" data-testid="text-gta6-gamertag">{xb?.gamertag || user?.n || account?.globalName || account?.username || ""}</span>
                  {platform === "xbox" && (
                    <div className="flex flex-wrap items-center justify-center gap-1">
                      {xb ? (
                        <button type="button" data-testid="button-gta6-code-signout" onClick={guard("remove Xbox code sign-in", async () => { await gta6XboxSignout(); setXb(null); })} className="rounded-full border border-white/25 px-2 py-0.5 text-[10px] font-bold hover:bg-white/10">Forget</button>
                      ) : (
                        <button type="button" data-testid="button-gta6-signin-code" onClick={() => setCodeOpen(true)} className="flex items-center gap-1 rounded-full border border-white/25 px-2 py-0.5 text-[10px] font-bold hover:bg-white/10"><LogIn className="h-3 w-3" />Sign in to Xbox</button>
                      )}
                      <button type="button" data-testid="button-gta6-back" onClick={() => { autoStartXbox.current = false; autoStartXboxIssued.current = false; setShowSettings(false); setPlaying(false); setPlatform(null); }} className="flex items-center gap-1 rounded-full border border-white/25 px-2 py-0.5 text-[10px] font-bold hover:bg-white/10"><ArrowLeft className="h-3 w-3" />Consoles</button>
                    </div>
                  )}
                </div>
              )}
            {platform !== "xbox" && <div className="mt-1 text-[11px] font-bold uppercase tracking-[0.35em] text-white/70">{platform === "playstation" ? "PlayStation" : "Choose a console"}</div>}
            {platform === "playstation" && psLive && <button type="button" data-testid="button-gta6-ps-back" onClick={guard("back to PlayStation setup", async () => { await own.current?.stop(); psSkipAuto.current = true; psIssued.current = false; setShowSettings(false); setPlaying(false); setPsLive(false); })} className="mt-1 rounded-full border border-white/25 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-white/10">PlayStation setup</button>}
          </div>
          {streamUi && (
            <div className="flex items-center gap-2 flex-wrap justify-end">
              {platform === "xbox" && usePage && (user ? (
                <button type="button" data-testid="button-gta6-signout" onClick={guard("sign out", async () => { await gta6StreamSignOut(); setUser(null); playOptimizationActionSound(); })} className={pill} style={{ background: "#d4121f" }}><LogOut className="w-4 h-4" />Sign out</button>
              ) : (
                <button type="button" data-testid="button-gta6-signin" onClick={guard("sign in", () => gta6StreamSignIn())} className={pill} style={{ background: "#d4121f" }}><LogIn className="w-4 h-4" />Sign in to Microsoft page</button>
              ))}
              {hotbar}
            </div>
          )}
        </div>
        {!native ? (
          <p className="text-sm text-amber-300">Streaming needs the Opti Gods Windows app.</p>
        ) : platform === null ? (
          <div className="flex-1 min-h-0 flex items-center justify-center gap-6 flex-wrap" data-testid="gta6-platform-picker">
            {([{ id: "xbox", name: "Xbox", note: "Stream from your Xbox with Microsoft's Remote Play", c: "#10c24a" }, { id: "playstation", name: "PlayStation", note: PS_PICKER_NOTE, c: "#3a7bff" }] as const).map(p => (
              <button key={p.id} type="button" data-testid={`button-gta6-platform-${p.id}`} onClick={() => {
                if (p.id === "xbox") { autoStartXbox.current = true; autoStartXboxIssued.current = false; }
                else { autoStartXbox.current = false; autoStartXboxIssued.current = false; }
                setPlatform(p.id);
              }}
                className="w-64 rounded-2xl p-6 text-left text-white transition-transform hover:scale-[1.03]" style={{ background: "rgba(255,255,255,.05)", border: `1px solid ${p.c}99`, boxShadow: `0 0 30px ${p.c}33` }}>
                <div className="text-2xl" style={HEAD}>{p.name}</div>
                <div className="mt-2 text-xs text-white/60">{p.note}</div>
              </button>
            ))}
          </div>
        ) : platform === "playstation" && !psLive ? (
          <PlayStationSetup onBack={() => setPlatform(null)} onStream={() => { psIssued.current = false; setPsLive(true); }} autoStart={!psSkipAuto.current} fullscreen={fs} />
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
                    <XhomePlayer ref={own} settings={s} capture={platform === "playstation" ? loadPsSaved() : undefined} controllerOn={pad} onPlaying={setPlaying} onStatus={setOwnStatus} onFullscreen={setFs} onGpu={onGpu} onStats={fs ? undefined : setStats} onNotice={onNotice} bar={fsBar} background={away} />
                    {!playing && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-white/60" data-testid="gta6-own-status">{ownStatus}</div>}
                  </div>
                ) : !usePage ? null : blocked ? "Paused while a popup is open" : null}</div>
              {panelOn && statsSide && <div className="absolute left-0 bottom-0 z-10"><Gta6StatsPanel st={stats!} s={s} side source={platform === "playstation" ? "PlayStation" : "Xbox"} unc={uncActive} scr={scrLast} /></div>}
            </div>
            {panelOn && !statsSide && <div ref={panelRef} className="shrink-0 flex justify-center" style={{ minHeight: panelH || undefined }}><Gta6StatsPanel st={stats!} s={s} source={platform === "playstation" ? "PlayStation" : "Xbox"} unc={uncActive} scr={scrLast} /></div>}
            {showSettings && (
            <div className="shrink-0 overflow-auto grid sm:grid-cols-2 gap-4 rounded-2xl p-4" style={{ maxHeight: "36vh", background: "rgba(255,255,255,.04)", border: "1px solid rgba(180,92,255,.35)" }}>
              <div className="sm:col-span-2 flex flex-wrap items-end gap-x-6 gap-y-3" data-testid="gta6-simple-settings">
                <Toggle id="framegen" on={s.enabled && fgOn(s.mult)} label="Frame Generation" onChange={v => guard(`frame generation ${v ? "on" : "off"}`, () => set({ mult: v ? 0 : 1, enabled: true }))()} />
                {ownMode && v2 && <div className="space-y-1">
                  <div className="text-xs text-white/80">Mode{modeIdx < 0 ? <span className="ml-1 font-bold text-white" data-testid="text-gta6-mode-custom">· Custom</span> : null}</div>
                  <div className="flex gap-1.5" data-testid="gta6-mode">
                    {MODES.map((m, i) => { const on = modeIdx === i; return <button key={m.l} type="button" data-testid={`button-gta6-mode-${i}`} title={`${m.l}: ${m.tip}. Same as the ${m.l === "Balanced" ? "presets off" : `${m.l} preset`} in the top bar.`} onClick={guard(`mode ${m.l}`, () => pickMode(m.bits))} className={cn("px-3 py-1 text-xs font-bold rounded-full border text-white", on ? "border-transparent" : "border-white/20 hover:bg-white/10")} style={on ? { backgroundImage: GRAD } : undefined}>{m.l}</button>; })}
                  </div>
                </div>}
                <button type="button" data-testid="button-gta6-controller" aria-pressed={pad} title="Controller OFF works for a controller connected to this PC. A controller plugged into or paired with the console stays active (the console reads it directly)." onClick={guard("controller switch", async () => { const next = !pad; if (ownMode) own.current?.controller(next); else await gta6StreamController(next); setPad(next); })} className={cn("flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold text-white", pad ? "" : "border border-white/25 hover:bg-white/10")} style={pad ? { backgroundImage: GRAD } : undefined}><Gamepad2 className="w-4 h-4" />Controller {pad ? "ON" : "OFF"}</button>
                <div data-testid="text-gta6-stream-timer" title="Time since Start streaming. Log lines show the same time as [+mm:ss]." className="w-56 text-xs text-white/80">Streaming timer <span className="ml-1 font-bold tabular-nums text-white">{playing ? fmtStreamTime(streamMs) : "not streaming"}</span></div>
                <label className="block w-56 text-xs text-white/80">Sharpness {Math.round(s.sharpen * 100)}%
                  <input type="range" data-testid="slider-gta6-sharpness" min={0} max={1} step={0.05} value={s.sharpen} onChange={e => set({ sharpen: Number(e.target.value) })} className="w-full accent-pink-500" />
                </label>
                <label className="block w-56 text-xs text-white/80">Brightness {Math.round((s.bright ?? 0) * 100)}%
                  <input type="range" data-testid="slider-gta6-brightness" min={0} max={1} step={0.05} value={s.bright ?? 0} onChange={e => set({ bright: Number(e.target.value) })} className="w-full accent-pink-500" />
                </label>
                <button type="button" data-testid="button-gta6-advanced" aria-expanded={adv} onClick={() => setAdv(v => !v)} className="ml-auto rounded-full border border-white/25 px-3 py-1 text-xs font-bold text-white hover:bg-white/10">Advanced {adv ? "▲" : "▼"}</button>
              </div>
              {adv && <>
              {ownMode && <div className="sm:col-span-2">
                {presetStoreChecked ? (
                  <Gta6PresetManager
                    presets={presetCollection.presets}
                    activePresetId={presetCollection.activePresetId}
                    currentMatchesActive={currentMatchesActive}
                    canSave={presetCollection.presets.length < GTA6_PRESETS_LIMIT}
                    onSave={name => {
                      const cleanName = name.trim().slice(0, 40);
                      if (!cleanName || presetCollection.presets.length >= GTA6_PRESETS_LIMIT) return;
                      const now = Date.now();
                      const id = createGta6PresetId();
                      const snapshot = presetSnapshot(s);
                      setPresetCollection(current => ({
                        ...current,
                        activePresetId: id,
                        presets: [...current.presets, { id, name: cleanName, settings: snapshot, createdAt: now, updatedAt: now }],
                      }));
                      logGta6Action(`saved preset created: ${cleanName}`);
                      setNotice({ text: `Saved “${cleanName}” on this PC.` });
                    }}
                    onApply={applySavedPreset}
                    exportCode={id => { const preset = presetCollection.presets.find(item => item.id === id); return preset ? exportGta6Preset(preset.name, preset.settings) : ""; }}
                    onImport={text => {
                      if (presetCollection.presets.length >= GTA6_PRESETS_LIMIT) return { ok: false, message: "You reached the 40-preset limit for this PC. Delete a preset first." };
                      const r = importGta6Preset(text);
                      if (!r.ok) { logGta6Action(`saved preset import refused: ${r.error}`); return { ok: false, message: r.error }; }
                      // An import never replaces a saved preset and is never applied by itself.
                      const name = freeGta6PresetName(r.name, presetCollection.presets.map(item => item.name)), now = Date.now(), id = createGta6PresetId();
                      setPresetCollection(current => ({ ...current, presets: [...current.presets, { id, name, settings: r.settings, createdAt: now, updatedAt: now }] }));
                      const unused = r.ignored.length ? ` Not used (this version does not know them): ${r.ignored.join(", ")}.` : "";
                      logGta6Action(`saved preset imported: ${name}.${unused}`);
                      return { ok: true, message: `Imported “${name}”. Press Apply to use it.${unused}` };
                    }}
                    onRename={(id, name) => {
                      const now = Date.now();
                      setPresetCollection(current => ({
                        ...current,
                        presets: current.presets.map(preset => preset.id === id
                          ? { ...preset, name: name.trim().slice(0, 40), updatedAt: now }
                          : preset),
                      }));
                    }}
                    onDelete={id => setPresetCollection(current => ({
                      ...current,
                      activePresetId: current.activePresetId === id ? null : current.activePresetId,
                      presets: current.presets.filter(preset => preset.id !== id),
                    }))}
                    onReorder={ids => setPresetCollection(current => {
                      const byId = new Map(current.presets.map(preset => [preset.id, preset]));
                      const ordered = ids.map(id => byId.get(id)).filter((preset): preset is Gta6PresetCollection["presets"][number] => !!preset);
                      const included = new Set(ids);
                      return { ...current, presets: [...ordered, ...current.presets.filter(preset => !included.has(preset.id))] };
                    })}
                  />
                ) : (
                  <div className="rounded-xl border border-white/10 bg-black/20 p-4 text-xs text-white/55">Loading presets saved on this PC…</div>
                )}
              </div>}
              <div className="space-y-2">
                <div className="text-sm text-white" style={HEAD}>Frame multiplier · {multLabel(s.mult)}</div>
                <div className="flex gap-1.5 flex-wrap">
                  {MULTS.map(m => (
                    <button key={m} data-testid={`button-gta6-mult-${m}`} title={m === UNCAPPED ? uncappedTip(hzL) : undefined} onClick={guard(`multiplier ${multName(m)}`, () => pickMult(m))}
                      className={cn("px-3 py-1 text-xs font-bold rounded-full border text-white", s.mult === m ? "border-transparent" : "border-white/20 hover:bg-white/10")}
                      style={s.mult === m ? { backgroundImage: GRAD } : undefined}>
                      {multLabel(m)}
                    </button>
                  ))}
                </div>
                {!(ownMode && v2) && <><div className="flex gap-1.5">
                  {[{ v: MIX_TRACK, l: "Motion tracking" }, { v: MIX_AWARE, l: "Motion-aware" }, { v: MIX_BLEND, l: "Blend" }].map(o => {
                    const on = (mix & o.v) !== 0;
                    // Each mode turns on and off on its own (all three together by default); one always stays on.
                    return <button key={o.v} data-testid={`button-gta6-method-${o.v}`} aria-pressed={on} onClick={guard(`mode ${o.l} ${on ? "off" : "on"}`, () => { const n = on ? mix & ~o.v : mix | o.v; if (n) set({ mix: n, enabled: true }); })}
                      className={cn("px-3 py-1 text-xs font-bold rounded-full border text-white", on ? "border-transparent" : "border-white/20 hover:bg-white/10")}
                      style={on ? { backgroundImage: GRAD } : undefined}>{o.l}</button>;
                  })}
                </div>
                <p className="text-[11px] text-white/50">Turn on any mix of the three (all three is the default and works on NVIDIA, AMD and Intel): still parts of the picture are crossfaded, moving parts are tracked, and where tracking is unsure (fast camera turns, things showing up or hiding) a smooth motion-blurred smear is shown instead of tearing. The player in front (your character and its feet) is kept over the background behind it. Motion tracking (Opti Gods player) finds where each part of the picture moves between the Xbox's real frames and draws it at the in-between spot; where it can't tell, it shows the real frame instead of ghosting. Works on any graphics card{gpu && !gpu.motionOk ? " (not on this card: it uses Motion-aware instead)" : ""}. Motion-aware and Blend only crossfade. All three add about one stream frame of delay and are capped at your monitor's refresh rate.</p></>}
                {ownMode && v2 && <p className="text-[11px] text-white/50">Frame generation v2 finds where every part of the picture moves both ways between the Xbox's real frames, checks which parts are hidden behind something (your character's legs, things passing in front), keeps the HUD still, and draws each screen refresh at its own exact moment, so 165 Hz from 30 FPS is perfectly even. Match screen is the most your monitor can show; 2x-8x cap it lower. Adds about one game frame of delay plus the pacing buffer.</p>}
              </div>
              <div className="space-y-3">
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
                  <input type="range" min={0} max={1} step={0.05} value={s.blur ?? 0} onChange={e => set({ blur: Number(e.target.value) })} className="w-full accent-pink-500" />
                </label>}
                {!s.out && <label className="block text-xs text-white/80">Render scale {s.scale.toFixed(2)}x
                  <input type="range" min={0.5} max={2} step={0.25} value={s.scale} onChange={e => set({ scale: Number(e.target.value) })} className="w-full accent-pink-500" />
                </label>}
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <Toggle id="layer" on={s.enabled} label="Opti Gods layer" onChange={v => guard("toggle layer", () => set({ enabled: v }))()} />
                  <Toggle id="fps" on={s.hud} label="FPS counter" onChange={v => guard("toggle fps", () => set({ hud: v }))()} />
                  {ownMode && !v2 && <Toggle id="pace" on={!!s.pace} label="Frame pacing" onChange={v => guard("toggle frame pacing", () => set({ pace: v }))()} />}
                  {ownMode && <Toggle id="blur" on={isMotionBlurEnabled(s.blur)} label="Motion blur (RSMB style)" onChange={v => guard("toggle motion blur", () => set({ blur: v ? 0.6 : 0 }))()} />}
                  {(!gpu || isNvidiaRtx(gpu.name)) && <Toggle id="vsr" on={!!s.vsr} label="NVIDIA RTX upscaling (RTX Video Super Resolution)" onChange={v => guard("toggle NVIDIA RTX upscaling", () => set({ vsr: v }))()} />}
                </div>
                {s.vsr && <p className="text-[11px] text-white/50">NVIDIA RTX upscaling (RTX 20 series or newer, Opti Gods player): the stream is shown directly so NVIDIA's RTX Video Super Resolution upscales it to your screen, up to 4K on a 4K monitor in fullscreen. Turn it on in NVIDIA Control Panel, Adjust video image settings, RTX video enhancement, Super resolution (quality 1 to 4); it says Active there while it works. It works together with Opti Gods frame generation: Opti Gods makes the in-between frames at the stream's own size, then feeds them to a video that NVIDIA upscales, so the engine, multiplier, pacing and sharpness all still apply. Output resolution is not used while RTX is on (NVIDIA upscales to your screen). With the multiplier Off, the stream is shown directly and you see the game's own FPS (30 on most console games). If your PC can't run both, the FPS counter says RTX only.</p>}
                {ownMode && !v2 && <p className="text-[11px] text-white/50">Frame pacing: a 30 FPS console game sends its frames unevenly (some 17 ms apart, some 50 ms). Pacing shows each real frame exactly one game frame after the last before making the in-between frames, so motion is even. Adds about one game frame of delay.</p>}
              </div>
              {ownMode && v2 && (
              <div className="sm:col-span-2 grid sm:grid-cols-2 gap-4 rounded-xl p-3" style={{ border: "1px solid rgba(255,255,255,.08)" }} data-testid="gta6-v2-settings">
                <div className="space-y-2">
                  <div className="text-sm text-white" style={HEAD}>Frame gen v2 tuning</div>
                  {([
                    { k: "jitterMs", l: "Frame pacing buffer", min: 0, max: 16, step: 1, d: 6, f: (v: number) => `${v} ms`, hint: "Higher = more even when the Xbox's frames arrive unevenly, adds that much delay" },
                    { k: "occl", l: "Occlusion strictness", min: 0, max: 1, step: 0.05, d: 0.5, f: (v: number) => `${Math.round(v * 100)}%`, hint: "Higher = fewer ghost outlines around your character, a little more snapping at edges" },
                    { k: "ghost", l: "Ghost suppression", min: 1, max: 8, step: 0.5, d: 5, f: (v: number) => v.toFixed(1), hint: "Where motion can't be found, show the nearer real frame instead of a double image" },
                    { k: "charLock", l: "Character lock", min: 0, max: 0.05, step: 0.0025, d: 0.015, f: (v: number) => `${Math.round(v * 2000)}%`, hint: "Higher keeps your character and its feet pinned in place more strongly" },
                    { k: "searchRange", l: "Search range", min: 6, max: 12, step: 1, d: 10, f: (v: number) => `${v}`, hint: "How far it looks for motion. Lower = faster on GTX 1650-class GPUs" },
                  ] as const).map(o => {
                    const saved = (s[o.k] as number | undefined) ?? o.d;
                    // The value in use: the pacing presets and Low-end GPU can differ from the saved one (5.2.204).
                    const val = o.k === "jitterMs" ? pacingRule(pre, saved, uncActive).floorMs : o.k === "searchRange" && lowOn ? Math.min(saved, LOW_END_SEARCH_RANGE) : saved;
                    const owner = o.k === "jitterMs" && pre & 5 ? `Set by ${[smoothOn && "Smoothest", fastOn && "Lowest delay"].filter(Boolean).join(" + ")}${uncActive && smoothOn ? " (Smoothest starts at 16 ms in Uncapped)" : ""}. Moving this slider turns ${smoothOn && fastOn ? "them" : "it"} off and uses your value.`
                      : o.k === "searchRange" && lowOn ? `Low-end GPU limits this to ${LOW_END_SEARCH_RANGE}. Choosing more than ${LOW_END_SEARCH_RANGE} turns Low-end GPU off.` : "";
                    return <label key={o.k} className="block text-xs text-white/80" title={o.hint}>{o.l} {o.f(val)}
                      <input type="range" data-testid={`slider-gta6-${o.k}`} min={o.min} max={o.max} step={o.step} value={val} onChange={e => set({ [o.k]: Number(e.target.value), ...(o.k === "searchRange" ? { autoQ: false } : {}) } as Partial<Gta6LayerSettings>)} className="w-full accent-pink-500" />
                      <span className="block text-[10px] text-white/40">{o.hint}</span>
                      {owner && <span className="block text-[10px] text-amber-200/80" data-testid={`text-gta6-${o.k}-owner`}>{owner}</span>}
                    </label>;
                  })}
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    <Toggle id="temporal" on={s.temporal ?? true} label="Temporal motion predictor" onChange={v => guard("toggle temporal predictor", () => set({ temporal: v }))()} />
                    <Toggle id="flowsmooth" on={s.flowSmooth ?? true} label="Flow smoothing" onChange={v => guard("toggle flow smoothing", () => set({ flowSmooth: v }))()} />
                    <Toggle id="hudauto" on={s.hudAuto ?? true} label="Auto HUD protection" onChange={v => guard("toggle auto HUD protection", () => set({ hudAuto: v }))()} />
                    <Toggle id="autoq" on={s.autoQ ?? true} label="Auto quality" onChange={v => guard("toggle auto quality", () => set({ autoQ: v }))()} />
                    <Toggle id="antismear" on={s.antiSmear ?? true} label="Adaptive anti-smear" onChange={v => guard("toggle adaptive anti-smear", () => set({ antiSmear: v }))()} />
                  </div>
                  <p className="text-[10px] text-white/40">Auto quality makes the motion search smaller when your screen misses refreshes, and better again after 15 s of smooth play. Adaptive anti-smear shows menus, the map, loading screens and camera cuts without blending, and leans on the real frames in scenes that are hard to track. Moving Search range turns Auto quality off.</p>
                  {DEV && <div className="flex gap-1.5 flex-wrap" data-testid="gta6-debug-view">
                    {["Off", "Motion vectors", "Match error", "Occlusion", "HUD mask"].map((l, i) => <button key={l} type="button" data-testid={`button-gta6-debug-${i}`} onClick={() => set({ debugView: i })} className={cn("px-2 py-0.5 text-[11px] font-bold rounded-full border text-white", (s.debugView ?? 0) === i ? "border-transparent bg-pink-600" : "border-white/20")}>{l}</button>)}
                  </div>}
                </div>
                <div className="space-y-1">
                  <div className="text-xs text-white/80">HUD zones (kept still, never warped)</div>
                  <Gta6HudZones zones={(s.hudZones ?? GTA_HUD_ZONES) as [number, number, number, number][]} snapshot={snap} onChange={z => set({ hudZones: z })} />
                  <button type="button" data-testid="button-gta6-hud-snapshot" onClick={() => setSnap(own.current?.snapshot() ?? null)} className="rounded-full border border-white/20 px-3 py-1 text-[11px] font-bold text-white hover:bg-white/10">Grab the current picture</button>
                </div>
              </div>
              )}
              <div className="sm:col-span-2 flex items-center justify-between gap-3">
                <span className="text-[11px] text-white/50">Stats line with a frame-time graph: Ctrl+Shift+F while streaming (a flat line = smooth).</span>
                <button type="button" data-testid="button-gta6-reset-defaults" onClick={guard("reset frame generation to defaults", () => set({ ...FG_DEFAULTS }))} className="shrink-0 rounded-full border border-white/25 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/10">Reset to defaults</button>
              </div>
              </>}
              <div className="sm:col-span-2 flex items-center justify-between gap-3">
                <div className="flex gap-2 flex-wrap"><button type="button" data-testid="button-gta6-smooth-motion" aria-pressed={sm === true} disabled={smBusy} title={sm === null ? "This NVIDIA driver has no Smooth Motion setting (needs driver 571.86 or newer). Click for help." : SM_TIP} onClick={guard("NVIDIA Smooth Motion", toggleSm)} className="shrink-0 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50" style={sm === true ? { background: "#76b900" } : { background: "rgba(255,255,255,.12)" }}><Zap className="w-3.5 h-3.5" />NVIDIA Smooth Motion {sm === true ? "ON" : "OFF"}</button><button type="button" data-testid="button-gta6-smooth-motion-help" onClick={guard("Smooth Motion setup help", () => setFgOpen(true))} className="shrink-0 rounded-full border border-white/25 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/10">Smooth Motion setup</button><button type="button" data-testid="button-gta6-fluid-motion" onClick={guard("frame generation help", () => setFgOpen(true))} className="shrink-0 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold text-white" style={{ backgroundImage: GRAD }}><Zap className="w-3.5 h-3.5" />AMD Fluid Motion Frames</button></div>
                <p className="text-[11px] text-white/50">{ownMode && <> <button type="button" data-testid="button-gta6-mode" onClick={guard("switch player", async () => { await own.current?.stop(); setPlaying(false); setUsePage(true); })} className="underline text-white/70 hover:text-white">Use the Microsoft page instead</button></>}</p>
                <button type="button" data-testid="button-gta6-download-log" onClick={guard("download error log", saveLog)}
                  className="shrink-0 flex items-center gap-1.5 rounded-full border border-white/25 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/10">
                  <Download className="w-3.5 h-3.5" />Download error log
                </button>
              </div>
              <div className="sm:col-span-2 flex items-center justify-between gap-3" data-testid="gta6-log-marks">
                <span className="text-[11px] text-white/50">Saw a stutter or smearing? Press F8 (stutter or gap) or F9 (smearing) while you play, then download the error log. Every mark is in the log, with the full details around about the 10 most recent ones. A chime confirms a mark.{marks > 0 ? ` Marks so far: ${marks}.` : ""}</span>
                <div className="flex shrink-0 gap-2">
                  <button type="button" data-testid="button-gta6-mark-stutter" disabled={!playing} title={playing ? "Marks this moment in the error log as a stutter or gap" : "Start streaming first"} onClick={() => mark("stutter or gap", "the button")} className="rounded-full border border-white/25 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/10 disabled:opacity-50">Mark stutter (F8)</button>
                  <button type="button" data-testid="button-gta6-mark-smear" disabled={!playing} title={playing ? "Marks this moment in the error log as smearing or ghosting" : "Start streaming first"} onClick={() => mark("smear or ghosting", "the button")} className="rounded-full border border-white/25 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/10 disabled:opacity-50">Mark smearing (F9)</button>
                </div>
              </div>
            </div>
            )}
          </>
        )}
        {fgOpen && <FrameGenPopup onClose={() => setFgOpen(false)} />}
        <InFullscreen>
        {smAsk && (
          <div className="fixed inset-0 z-[260] flex items-center justify-center bg-black/70" data-og-blocks-native="true" data-testid="gta6-sm-ask">
            <div className="w-[min(92vw,440px)] space-y-3 rounded-2xl border border-white/10 bg-zinc-950 p-5 text-white shadow-2xl">
              {smAsk.kind === "sm" ? <>
                <p className="text-sm">Smooth Motion is NVIDIA's own frame generation. Running it on top of Opti Gods frame gen doubles the generated frames and adds smearing and delay. Switch Opti Gods frame gen off and use Smooth Motion instead?</p>
                <div className="flex justify-end gap-2">
                  <button type="button" data-testid="button-gta6-sm-use" onClick={guard("use Smooth Motion", async () => { setSmAsk(null); set({ mult: 1 }, true); await smSet(true); })} className="rounded-full px-4 py-1.5 text-xs font-bold" style={{ background: "#76b900" }}>Use Smooth Motion</button>
                  <button type="button" data-testid="button-gta6-sm-keep-fg" onClick={() => setSmAsk(null)} className="rounded-full bg-white/15 px-4 py-1.5 text-xs font-bold hover:bg-white/25">Keep Opti Gods frame gen</button>
                </div>
              </> : <>
                <p className="text-sm">NVIDIA Smooth Motion is on. Running Opti Gods frame gen on top of it doubles the generated frames and adds smearing and delay. Turn Smooth Motion off and use Opti Gods frame gen instead?</p>
                <div className="flex justify-end gap-2">
                  <button type="button" data-testid="button-gta6-fg-use" onClick={guard("use Opti Gods frame gen", async () => {
                    const p = smAsk.p;
                    const presetId = pendingPresetId.current;
                    setSmAsk(null);
                    pendingPresetId.current = null;
                    if (await smSet(false)) {
                      set(p, true);
                      if (presetId) {
                        setPresetCollection(current => ({ ...current, activePresetId: presetId }));
                        const preset = presetCollection.presets.find(item => item.id === presetId);
                        if (preset) logGta6Action(`saved preset applied: ${preset.name}`);
                      }
                    }
                  })} className="rounded-full px-4 py-1.5 text-xs font-bold" style={{ backgroundImage: GRAD }}>Use Opti Gods frame gen</button>
                  <button type="button" data-testid="button-gta6-fg-keep-sm" onClick={() => { setSmAsk(null); pendingPresetId.current = null; if (fgActive(s)) set({ mult: 1 }, true); }} className="rounded-full bg-white/15 px-4 py-1.5 text-xs font-bold hover:bg-white/25">Keep Smooth Motion</button>
                </div>
              </>}
            </div>
          </div>
        )}
        {gmAsk && (
          <div className="fixed inset-0 z-[260] flex items-center justify-center bg-black/70" data-og-blocks-native="true" data-testid="gta6-gm-off-ask">
            <div className="w-[min(92vw,420px)] space-y-3 rounded-2xl border border-white/10 bg-zinc-950 p-5 text-white shadow-2xl">
              <h2 className="flex items-center gap-2 text-base font-black"><Zap className="h-4 w-4 text-red-500" />Turn off Game mode?</h2>
              <p className="text-sm text-zinc-300">Game mode is what optimizes your PC for the GTA 6 tab while you stream: the game stays at High priority and background apps are slowed so the picture stays smooth.</p>
              <p className="text-sm text-zinc-300">If you turn it off, none of that happens and your stream can stutter more. Opti Gods puts everything back the way it was.</p>
              <div className="flex justify-end gap-2">
                <button type="button" data-testid="button-gta6-gm-keep" onClick={() => setGmAsk(false)} className="rounded-full px-4 py-1.5 text-xs font-bold" style={{ background: "#d4121f" }}>Keep Game mode on</button>
                <button type="button" data-testid="button-gta6-gm-off" onClick={guard("gaming mode off", confirmGmOff)} className="rounded-full bg-white/15 px-4 py-1.5 text-xs font-bold hover:bg-white/25">Turn it off</button>
              </div>
            </div>
          </div>
        )}
        {rsAsk && !restarting && (
          <div data-testid="gta6-restart-ask" data-og-blocks-native="true" className="fixed inset-0 z-[260] flex items-center justify-center" style={{ background: "rgba(0,0,0,0.72)", backdropFilter: "blur(6px)" }}>
            <div className="relative flex w-[340px] flex-col items-center gap-4 rounded-2xl border border-white/8 bg-zinc-950 p-6" style={{ boxShadow: "0 0 60px 0 rgba(220,38,38,0.12), 0 24px 48px rgba(0,0,0,0.7)" }}>
              <img src={BRAND.goldPng} alt="Opti Gods" className="h-16 w-16 object-contain" style={{ filter: "drop-shadow(0 0 18px rgba(220,38,38,0.5))" }} />
              <div className="space-y-1 text-center">
                <h2 className="text-base font-black tracking-tight text-white">{rsAsk.on ? "Restart for Uncapped mode" : "Restart for capped mode"}</h2>
                <p className="text-sm text-zinc-400">{rsAsk.on ? `Frames above your ${hzL || ""} Hz screen` : `Back to ${hzL || "your screen's"} fps, synced to your screen`}</p>
              </div>
              <div className="w-full rounded-lg border border-red-500/15 bg-red-500/[0.04] px-3 py-2.5">
                <p className="mb-1 text-[9px] font-bold uppercase tracking-widest text-red-400">What happens</p>
                <ul className="space-y-1 text-[10px] leading-snug text-zinc-400">
                  {(rsAsk.on ? [
                    "Opti Gods restarts in a few seconds and comes back to this tab.",
                    "Screen sync turns off, so every made frame is sent out (some tearing is possible).",
                    "Press Start streaming again after the restart.",
                    "Tap Uncapped any time to go back to Capped.",
                  ] : [
                    "Opti Gods restarts in a few seconds and comes back to this tab.",
                    "Screen sync turns back on: no tearing, up to your screen's refresh rate.",
                    "Press Start streaming again after the restart.",
                  ]).map(t => <li key={t} className="flex gap-1.5"><span className="text-red-400">•</span>{t}</li>)}
                </ul>
              </div>
              <button type="button" data-testid="button-gta6-restart-now" onClick={guard("restart now", () => restartNow(rsAsk.on, rsAsk.p))} className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-red-600 text-xs font-bold text-white transition-colors hover:bg-red-500"><RefreshCw className="h-3.5 w-3.5" />Restart now</button>
              <button type="button" data-testid="button-gta6-restart-later" onClick={() => { const l = rsAsk.later; setRsAsk(null); if (l) set(l, true); }} className="-mt-2 text-[10px] text-zinc-500 hover:text-zinc-300">{rsAsk.on && rsAsk.later ? "Not now (stays capped to your screen)" : "Not now"}</button>
            </div>
          </div>
        )}
        {restarting && (
          <div data-testid="gta6-restarting" data-og-blocks-native="true" className="fixed inset-0 z-[300] flex flex-col items-center justify-center gap-5 bg-black">
            <div className="h-24 w-24 rounded-full" style={{ border: "5px solid rgba(255,30,30,0.18)", borderTopColor: "#ff1e1e", animation: "og-rs-spin 1.05s linear infinite", boxShadow: "0 0 50px rgba(255,30,30,0.4)" }} />
            <p className="text-xs font-bold uppercase tracking-[0.3em] text-red-500">Restarting Opti Gods</p>
            <style>{`@keyframes og-rs-spin { to { transform: rotate(360deg); } }`}</style>
          </div>
        )}
        {notice && (
          <div role="status" data-testid="gta6-notice" className="fixed bottom-6 left-1/2 z-[240] flex w-[min(92vw,520px)] -translate-x-1/2 items-center gap-3 rounded-xl px-4 py-3 text-xs text-white shadow-2xl" style={{ background: "#1D002E", border: "1px solid rgba(255,90,170,.6)" }}>
            <span className="flex-1">{notice.text}</span>
            {notice.actions?.map(a => <button key={a.label} type="button" data-testid={`button-gta6-notice-${a.label.toLowerCase().replace(/\W+/g, "-")}`} onClick={() => { a.run(); setNotice(null); }} className="shrink-0 rounded-full bg-white/15 px-3 py-1 font-bold hover:bg-white/25">{a.label}</button>)}
            {!notice.actions && <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><X className="h-4 w-4" /></button>}
          </div>
        )}
        </InFullscreen>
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
                {streamUi && lastError.action === "start streaming" && (
                  <button type="button" disabled={starting || (ownMode && !!ownStatus)} onClick={() => { clearGta6LastError(); void startXboxStreaming(); }} className="mt-3 flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[11px] font-black text-red-900 hover:bg-red-100 disabled:opacity-50">
                    <Play className="h-3.5 w-3.5" />{starting ? "Connecting…" : "Start streaming again"}
                  </button>
                )}
                <button type="button" onClick={guard("download error log", saveLog)} className="mt-2 flex items-center gap-1.5 rounded-full bg-white/15 hover:bg-white/25 px-3 py-1 text-[11px] font-bold">
                  <Download className="w-3.5 h-3.5" />Download error log
                </button>
              </div>
              <button type="button" aria-label="Dismiss" onClick={clearGta6LastError}><X className="w-4 h-4" /></button>
            </div>
          </div>
        )}
      </div>
      {outlet}
    </AppLayout>
  );
}
