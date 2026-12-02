import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppLayout } from "@/components/layout/app-layout";
import { useGta6Access } from "@/hooks/use-gta6-access";
import {
  isNative, gta6StreamBounds, gta6StreamClose, gta6StreamFullscreen, gta6StreamOpen, gta6StreamSettings,
  listenGta6Fullscreen, listenGta6LayerError, type Gta6LayerSettings,
} from "@/lib/tauri-bridge";
import {
  clearGta6LastError, downloadGta6Log, getGta6LastError, guard, reportGta6Error, subscribeGta6Errors,
} from "@/lib/gta6-errors";
import { Lock, Maximize2, AlertTriangle, Download, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * GTA 6 streaming tab (early access, owner and invited accounts only).
 * Xbox: Microsoft's official web player runs in an embedded view inside this
 * tab (sign-in, console list and Wake/Refresh are Microsoft's pages). Once the
 * video starts, the Opti Gods layer upscales it and multiplies the frames.
 * PlayStation is not available yet.
 */
const MULTS = [1, 2, 3, 4, 5, 6, 8];
const SETTINGS_KEY = "optigods.gta6.layer";
const HEAD = { fontFamily: "'Bowlby One', 'DM Sans', sans-serif" } as const;
const GRAD = "linear-gradient(90deg,#3ec6ff,#b45cff,#ff4fa3,#ff9a3d)";

function loadSettings(): Gta6LayerSettings {
  const d: Gta6LayerSettings = { enabled: true, mult: 2, method: 1, sharpen: 0.5, scale: 1, hud: true, autoLimit: true };
  try { const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? ""); if (v && typeof v.mult === "number") return { ...d, ...v }; } catch { /* default */ }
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
  const sRef = useRef(s); sRef.current = s;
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

  useEffect(() => {
    if (!allowed || !native) return;
    const onErr = (ev: ErrorEvent) => reportGta6Error("page error", ev.error ?? ev.message);
    const onRej = (ev: PromiseRejectionEvent) => reportGta6Error("unhandled promise", ev.reason);
    window.addEventListener("error", onErr); window.addEventListener("unhandledrejection", onRej);
    const b = rect();
    if (b) gta6StreamOpen(b).catch(e => reportGta6Error("open Xbox view", e));
    const sync = () => { const r = rect(); if (r) void gta6StreamBounds(r).catch(e => reportGta6Error("resize Xbox view", e)); };
    const ro = new ResizeObserver(sync);
    if (holder.current) ro.observe(holder.current);
    window.addEventListener("resize", sync);
    // The layer loads after Microsoft's page; push our saved settings a few times, then only on change.
    const timers = [2500, 6000, 12000].map(ms => window.setTimeout(() => { void gta6StreamSettings(sRef.current).catch(() => {}); }, ms));
    let u1: (() => Promise<void>) | null = null, u2: (() => Promise<void>) | null = null;
    void listenGta6Fullscreen(setFs).then(u => { u1 = u; });
    void listenGta6LayerError(m => reportGta6Error("stream layer", m)).then(u => { u2 = u; });
    return () => {
      window.removeEventListener("error", onErr); window.removeEventListener("unhandledrejection", onRej);
      ro.disconnect(); window.removeEventListener("resize", sync); timers.forEach(window.clearTimeout);
      void u1?.(); void u2?.();
      void gta6StreamClose().catch(() => {});
    };
  }, [allowed, native, rect]);

  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    if (allowed && native) void gta6StreamSettings(s).catch(() => { /* view not open yet */ });
  }, [s, allowed, native]);

  if (!allowed) {
    return (
      <AppLayout>
        <div className="max-w-xl mx-auto p-10 text-center space-y-3" data-testid="gta6-locked">
          <Lock className="w-8 h-8 mx-auto text-zinc-500" />
          <p className="text-sm text-zinc-400">The GTA 6 tab is in early access.</p>
        </div>
      </AppLayout>
    );
  }
  const set = (p: Partial<Gta6LayerSettings>) => setS(prev => ({ ...prev, ...p }));
  const target = Math.round(30 * s.mult);
  return (
    <AppLayout>
      <div className="min-h-full p-4" style={{ background: "radial-gradient(120% 80% at 50% 0%, #2d0a4a 0%, #1D002E 55%, #12001c 100%)" }}>
        <div className="max-w-5xl mx-auto space-y-3">
          <div className="flex items-end justify-between">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-[0.35em] text-white/70">Early access · Xbox</div>
              <h1 className="text-3xl leading-none text-transparent bg-clip-text" style={{ ...HEAD, backgroundImage: GRAD }}>GTA VI Streaming</h1>
            </div>
            <button type="button" data-testid="button-gta6-fullscreen" onClick={guard("fullscreen", () => gta6StreamFullscreen(true))}
              className="flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold text-white" style={{ backgroundImage: GRAD }}>
              <Maximize2 className="w-4 h-4" />Fullscreen
            </button>
          </div>
          <ol className="text-xs text-white/70 list-decimal pl-5 space-y-0.5">
            <li>Sign in with your Microsoft account in the box below (first time only).</li>
            <li>Pick your Xbox. If it says Asleep, use Microsoft's power button there to wake it, then Refresh.</li>
            <li>Start the stream. Opti Gods upscales it and multiplies the frames. In fullscreen, move the mouse to the top for settings; Esc exits.</li>
          </ol>
          {!native ? (
            <p className="text-sm text-amber-300">Streaming needs the Opti Gods Windows app.</p>
          ) : (
            <div ref={holder} data-testid="gta6-stream-holder" className="w-full rounded-2xl bg-black" style={{ height: "54vh", border: "1px solid rgba(255,90,170,.5)", boxShadow: "0 0 40px rgba(255,60,150,.15)" }} />
          )}
          <div className="grid sm:grid-cols-2 gap-4 rounded-2xl p-4" style={{ background: "rgba(255,255,255,.04)", border: "1px solid rgba(180,92,255,.35)" }}>
            <div className="space-y-2">
              <div className="text-sm text-white" style={HEAD}>Frame multiplier · {s.mult === 1 ? "Off" : `${s.mult}x → ${target} FPS from 30`}</div>
              <div className="flex gap-1.5 flex-wrap">
                {MULTS.map(m => (
                  <button key={m} data-testid={`button-gta6-mult-${m}`} onClick={guard(`multiplier ${m}x`, () => set({ mult: m }))}
                    className={cn("px-3 py-1 text-xs font-bold rounded-full border text-white", s.mult === m ? "border-transparent" : "border-white/20 hover:bg-white/10")}
                    style={s.mult === m ? { backgroundImage: GRAD } : undefined}>
                    {m === 1 ? "Off" : `${m}x`}
                  </button>
                ))}
              </div>
              <div className="flex gap-1.5">
                {[{ v: 0, l: "Blend" }, { v: 1, l: "Motion-aware" }].map(o => (
                  <button key={o.v} data-testid={`button-gta6-method-${o.v}`} onClick={guard(`method ${o.l}`, () => set({ method: o.v }))}
                    className={cn("px-3 py-1 text-xs font-bold rounded-full border text-white", s.method === o.v ? "border-transparent" : "border-white/20 hover:bg-white/10")}
                    style={s.method === o.v ? { backgroundImage: GRAD } : undefined}>{o.l}</button>
                ))}
              </div>
              <p className="text-[11px] text-white/50">If the multiplier goes above your monitor's refresh rate, the stream view warns you and Auto-limit lowers it. Blending adds about one stream frame of delay. NVIDIA and AMD frame generation need a native engine and are not part of this version.</p>
            </div>
            <div className="space-y-3">
              <label className="block text-xs text-white/80">Sharpness {Math.round(s.sharpen * 100)}%
                <input type="range" min={0} max={1} step={0.05} value={s.sharpen} onChange={e => set({ sharpen: Number(e.target.value) })} className="w-full accent-pink-500" />
              </label>
              <label className="block text-xs text-white/80">Render scale {s.scale.toFixed(2)}x
                <input type="range" min={0.5} max={2} step={0.25} value={s.scale} onChange={e => set({ scale: Number(e.target.value) })} className="w-full accent-pink-500" />
              </label>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                <Toggle id="layer" on={s.enabled} label="Opti Gods layer" onChange={v => guard("toggle layer", () => set({ enabled: v }))()} />
                <Toggle id="fps" on={s.hud} label="FPS counter" onChange={v => guard("toggle fps", () => set({ hud: v }))()} />
                <Toggle id="autolimit" on={s.autoLimit} label="Auto-limit to refresh rate" onChange={v => guard("toggle auto-limit", () => set({ autoLimit: v }))()} />
              </div>
            </div>
            <div className="sm:col-span-2 flex items-center justify-between gap-3">
              <p className="text-[11px] text-white/50">If the picture tears or paces unevenly, turn V-Sync off for this app in NVIDIA Control Panel.</p>
              <button type="button" data-testid="button-gta6-download-log" onClick={guard("download error log", () => downloadGta6Log({ settings: s, fullscreen: fs }))}
                className="shrink-0 flex items-center gap-1.5 rounded-full border border-white/25 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/10">
                <Download className="w-3.5 h-3.5" />Download error log
              </button>
            </div>
          </div>
        </div>
        {lastError && (
          <div role="alert" data-testid="gta6-error-popup" className="fixed bottom-5 right-5 z-[90] max-w-sm rounded-xl p-4 text-white shadow-2xl" style={{ background: "#b00020", border: "2px solid #ff4d6d" }}>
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
