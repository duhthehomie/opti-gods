import { useCallback, useEffect, useRef, useState } from "react";
import { Gauge, Power, Radar, ShieldAlert, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { startVisiblePolling } from "@/lib/foreground-polling";
import { NowPlayingSection, tabLabel } from "./now-playing-card";
import { FivemFrameCheck } from "./gaming-mode-fivem-check";
import {
  disableGamingMode, enableGamingMode, gamingModeStatus, getWindowsProcessCount, isNative, readFpsCapture, readForegroundApp, readNowPlaying,
  startFpsCapture, stopFpsCapture,
  type NativeFpsCaptureStatus, type NativeForegroundApp, type NativeGamingModeStatus, type NativeLiveStream, type NativeVideoWatch, type NativeMusicTab,
} from "@/lib/tauri-bridge";
import { useAuth } from "@/hooks/use-auth";
import { boundedWindowsRead } from "@/lib/applied-tweak-state";
import { isCodGame, useGamingModeCodTweaks, type CodTweakState } from "@/hooks/use-gaming-mode-cod";

const FPS_COUNTER_KEY = "optigods_gaming_mode_fps_on";

const PLATFORM_COLORS: Record<string, string> = { Twitch: "#9146FF", Kick: "#53FC18", YouTube: "#FF0000" };

const ago = (ms: number, now: number) => {
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  return seconds < 60 ? `${seconds}s ago` : `${Math.round(seconds / 60)}m ago`;
};

/**
 * Admin test switch for Gaming Mode. The work happens in a background agent
 * (scheduled task) that keeps running after Opti Gods is closed; this panel
 * only turns it on/off and shows what the agent reports.
 */
export interface GamingModeFivemInfo {
  /** "server" | "main_menu" | null (not known yet) */
  state: string | null;
  /** Server name or menu text from the live recorder. */
  label: string;
}

/**
 * "admin" is the Perf Recorder test panel. "player" is the AI Optimize version
 * for invited accounts: one active game, background apps, music, an FPS
 * counter, and automatic missing Call of Duty tweaks.
 */
export function GamingModePanel({ fivem = null, variant = "admin" }: { fivem?: GamingModeFivemInfo | null; variant?: "admin" | "player" }) {
  const player = variant === "player";
  const { toast } = useToast();
  const native = isNative();
  const [status, setStatus] = useState<NativeGamingModeStatus | null>(null);
  const [busy, setBusy] = useState<"on" | "off" | null>(null);
  // Players must press Turn off twice, so a stray click can't drop protection mid-game.
  const [confirmOff, setConfirmOff] = useState(false);
  useEffect(() => {
    if (!confirmOff) return;
    const timer = window.setTimeout(() => setConfirmOff(false), 5000);
    return () => window.clearTimeout(timer);
  }, [confirmOff]);
  const [now, setNow] = useState(() => Date.now());
  const seenErrorsRef = useRef<Set<string> | null>(null);
  const deadAgentReportedRef = useRef(false);
  const { user } = useAuth();
  // Live voice-call state straight from the app (works even with no game running).
  const [discordCall, setDiscordCall] = useState<boolean | null>(null);
  // Live stream (OBS/Streamlabs log) and Twitch/Kick/YouTube windows, from the app.
  const [live, setLive] = useState<NativeLiveStream | null>(null);
  const [videos, setVideos] = useState<NativeVideoWatch[]>([]);
  const [musicTabs, setMusicTabs] = useState<NativeMusicTab[]>([]);
  useEffect(() => {
    if (!native) return;
    return startVisiblePolling(async () => {
      try {
        const next = await readNowPlaying();
        setDiscordCall(next?.discord_call ?? null);
        setLive(next?.live ?? null);
        setVideos(next?.videos ?? []);
        setMusicTabs(next?.music_tabs ?? []);
      } catch {
        setDiscordCall(null);
        setLive(null);
        setVideos([]);
        setMusicTabs([]);
      }
    }, 1000);
  }, [native]);

  // Which app is in front, to show whether the game is tabbed in or out.
  // Same Windows count as the dashboard's "Apps open", refreshed live.
  const [appsOpen, setAppsOpen] = useState<number | null>(null);
  const [appsOpenError, setAppsOpenError] = useState(false);
  const gamingOn = Boolean(status?.enabled && status.agent_running);
  useEffect(() => {
    if (!native || !gamingOn) return;
    return startVisiblePolling(async () => {
      try {
        setAppsOpen(await boundedWindowsRead(getWindowsProcessCount(), "Process count", 3000));
        setAppsOpenError(false);
      } catch {
        setAppsOpenError(true);
      }
    }, 2000);
  }, [native, gamingOn]);
  const [foreground, setForeground] = useState<NativeForegroundApp | null>(null);
  const [foregroundError, setForegroundError] = useState<string | null>(null);
  useEffect(() => {
    if (!native) return;
    return startVisiblePolling(async () => {
      try {
        setForeground(await readForegroundApp());
        setForegroundError(null);
      } catch (error) {
        setForeground(null);
        setForegroundError(String(error));
      }
    }, 500);
  }, [native]);

  const refresh = useCallback(async () => {
    try {
      const next = await gamingModeStatus();
      if (!next) return;
      setStatus(next);
      setNow(Date.now());
      // Surface every new agent failure as a notification (skip ones present at first load).
      const keys = next.errors.map(item => `${item.at_ms}:${item.message}`);
      if (seenErrorsRef.current == null) {
        seenErrorsRef.current = new Set(keys);
      } else {
        for (const item of next.errors) {
          const key = `${item.at_ms}:${item.message}`;
          if (seenErrorsRef.current.has(key)) continue;
          seenErrorsRef.current.add(key);
          toast({ title: "Gaming Mode problem", description: item.message, variant: "destructive" });
        }
      }
      if (next.enabled && !next.agent_running && next.heartbeat_ms > 0) {
        if (!deadAgentReportedRef.current) {
          deadAgentReportedRef.current = true;
          toast({
            title: "Gaming Mode stopped responding",
            description: `It is switched on, but its background agent last reported ${ago(next.heartbeat_ms, Date.now())}. Turn it off and on again.`,
            variant: "destructive",
          });
        }
      } else {
        deadAgentReportedRef.current = false;
      }
    } catch (error) {
      toast({ title: "Could not read Gaming Mode status", description: String(error), variant: "destructive" });
    }
  }, [toast]);

  useEffect(() => {
    if (!native) return;
    return startVisiblePolling(refresh, 500);
  }, [native, refresh]);

  const codTweaks = useGamingModeCodTweaks(status, player);

  // FPS counter (player version). PresentMon is downloaded once, only after the user agrees.
  const [fps, setFps] = useState<NativeFpsCaptureStatus | null>(null);
  const [fpsBusy, setFpsBusy] = useState(false);
  const [fpsConsent, setFpsConsent] = useState(false);
  const fpsAutoStartedRef = useRef(false);
  // The game Gaming Mode boosted: the FPS counter measures that process.
  const fpsGamePidRef = useRef<number | null>(null);
  useEffect(() => {
    if (!native || !player) return;
    void readFpsCapture(fpsGamePidRef.current).then(current => {
      if (!current) return;
      setFps(current);
      let wanted = false;
      try { wanted = localStorage.getItem(FPS_COUNTER_KEY) === "1"; } catch { /* storage unavailable */ }
      if (wanted && current.tool_ready && !current.active && !fpsAutoStartedRef.current) {
        fpsAutoStartedRef.current = true;
        void startFps();
      }
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native, player]);
  useEffect(() => {
    if (!native || !player || !fps?.active) return;
    return startVisiblePolling(async () => {
      const current = await readFpsCapture(fpsGamePidRef.current);
      if (current) setFps(current);
    }, 1000);
  }, [native, player, fps?.active]);
  const startFps = async () => {
    setFpsConsent(false);
    setFpsBusy(true);
    try {
      setFps(await startFpsCapture(fpsGamePidRef.current));
      try { localStorage.setItem(FPS_COUNTER_KEY, "1"); } catch { /* storage unavailable */ }
    } catch (error) {
      toast({ title: "FPS counter did not start", description: String(error), variant: "destructive" });
    } finally {
      setFpsBusy(false);
    }
  };
  const stopFps = async () => {
    setFpsBusy(true);
    try {
      await stopFpsCapture();
      try { localStorage.removeItem(FPS_COUNTER_KEY); } catch { /* storage unavailable */ }
      setFps(await readFpsCapture(fpsGamePidRef.current));
    } catch (error) {
      toast({ title: "FPS counter did not stop", description: String(error), variant: "destructive" });
    } finally {
      setFpsBusy(false);
    }
  };

  const turnOn = async () => {
    setBusy("on");
    try {
      const next = await enableGamingMode();
      setStatus(next);
      seenErrorsRef.current = new Set(next.errors.map(item => `${item.at_ms}:${item.message}`));
      const game = next.games[0];
      toast({
        title: "Gaming Mode enabled",
        description: game
          ? `${game.name} is ${game.priority_verified ? "at High priority (verified)" : `at ${game.priority}`}. It stays on after you close Opti Gods.`
          : `Scanning ${next.processes_scanned} processes for a game. It stays on after you close Opti Gods.`,
        className: "border-emerald-500/40 bg-emerald-600 text-white",
      });
    } catch (error) {
      toast({ title: "Gaming Mode did not turn on", description: String(error), variant: "destructive" });
      void refresh();
    } finally {
      setBusy(null);
    }
  };

  const turnOff = async () => {
    setBusy("off");
    try {
      setStatus(await disableGamingMode());
      toast({ title: "Gaming Mode turned off", description: "Game and background app priorities were restored." });
    } catch (error) {
      toast({ title: "Gaming Mode did not turn off cleanly", description: String(error), variant: "destructive" });
      void refresh();
    } finally {
      setBusy(null);
    }
  };

  const on = Boolean(status?.enabled && status.agent_running);
  const broken = Boolean(status?.enabled && !status.agent_running);
  const games = status?.games ?? [];
  const isFiveM = (name: string) => /^fivem/i.test(name);
  const isGta6Stream = (game: { detected_by: string }) => /opti gods gta 6 stream/i.test(game.detected_by);
  const gameLabel = (game: { name: string; detected_by: string }) => isGta6Stream(game)
    ? "GTA 6"
    : isFiveM(game.name)
      ? "FiveM"
      : game.name.replace(/\.exe$/i, "");
  // FiveM switches between its launcher and game processes; any FiveM window in front counts.
  const tabbedIn = (game: { pid: number; name: string }) => Boolean(
    foreground && foreground.pid > 0 && (foreground.pid === game.pid || (isFiveM(game.name) && isFiveM(foreground.exe))),
  );
  const anyTabbedIn = games.some(tabbedIn);
  // The player version shows one game: the one in front, otherwise the first found.
  const shownGames = player ? [...games].sort((a, b) => Number(tabbedIn(b)) - Number(tabbedIn(a))).slice(0, 1) : games;
  fpsGamePidRef.current = shownGames[0]?.pid ?? null;
  // FiveM frame check from the agent; shown once, under the FiveM game.
  const frameCheck = shownGames.some(game => isFiveM(game.name)) ? status?.fivem ?? null : null;
  const lastError = status?.errors.at(-1);

  return (
    <div
      data-testid="panel-gaming-mode"
      className={cn(
        "relative overflow-hidden rounded-xl border p-4 transition-all duration-500",
        on
          ? "border-emerald-400/60 bg-gradient-to-br from-emerald-950/60 via-black to-red-950/50 shadow-[0_0_28px_rgba(16,185,129,0.35),0_0_44px_rgba(239,68,68,0.25)]"
          : broken
            ? "border-red-500/60 bg-red-950/30 shadow-[0_0_24px_rgba(239,68,68,0.3)]"
            : "border-zinc-800 bg-zinc-950",
      )}
    >
      {on && <div className="pointer-events-none absolute inset-0 animate-pulse bg-gradient-to-r from-emerald-500/5 via-transparent to-red-500/5" />}
      <div className="relative flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className={cn(
            "flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border",
            on ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300" : broken ? "border-red-500/50 bg-red-500/10 text-red-400" : "border-zinc-800 bg-black text-zinc-600",
          )}>
            {broken ? <ShieldAlert className="h-6 w-6" /> : <Zap className={cn("h-6 w-6", on && "drop-shadow-[0_0_6px_rgba(52,211,153,0.9)]")} />}
          </div>
          <div className="min-w-0">
            <div className={cn("text-[10px] font-bold uppercase tracking-widest", on ? "text-emerald-400" : broken ? "text-red-400" : "text-zinc-600")}>
              {player ? "Gaming Mode" : "Gaming Mode · test"}
            </div>
            <h3 className={cn("text-lg font-display font-bold", on ? "text-white" : broken ? "text-red-200" : "text-zinc-400")} data-testid="text-gaming-mode-state">
              {busy === "on" ? "Turning on…" : busy === "off" ? "Turning off…" : on ? "Gaming Mode enabled" : broken ? "Gaming Mode not responding" : "Gaming Mode off"}
            </h3>
            <p className="text-[11px] text-zinc-500">
              {on
                ? player
                  ? "Game at High priority, background apps optimized · keeps running when Opti Gods is closed"
                  : `Scanning ${status?.processes_scanned ?? 0} processes every 2 s · last scan ${ago(status!.heartbeat_ms, now)} · keeps running when Opti Gods is closed`
                : broken
                  ? "Switched on, but the background agent is not reporting. Turn it off and on again."
                  : "Raises the running game to High priority and lowers background apps. Stays on until you turn it off."}
            </p>
          </div>
        </div>
        {native && player && on ? (
          <div className="flex flex-col items-end gap-1.5" data-testid="gaming-mode-protected-badge">
            <span className="flex items-center gap-2 rounded-lg border border-emerald-400/50 bg-emerald-500/10 px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-emerald-300">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-70" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
              </span>
              Auto-protecting
            </span>
            <button
              type="button"
              data-testid="button-disable-gaming-mode"
              disabled={busy != null}
              onClick={() => (confirmOff ? (setConfirmOff(false), void turnOff()) : setConfirmOff(true))}
              className={cn(
                "text-[10px] font-semibold uppercase tracking-widest transition-colors disabled:cursor-wait disabled:opacity-60",
                confirmOff ? "text-red-300 hover:text-red-200" : "text-zinc-600 hover:text-zinc-400",
              )}
            >
              {confirmOff ? "Press again to turn off" : "Turn off"}
            </button>
          </div>
        ) : native ? (
          <button
            type="button"
            data-testid={on || broken ? "button-disable-gaming-mode" : "button-enable-gaming-mode"}
            disabled={busy != null}
            onClick={() => void (on || broken ? turnOff() : turnOn())}
            className={cn(
              "flex items-center gap-2 rounded-lg border px-5 py-3 text-xs font-bold uppercase tracking-widest transition-all disabled:cursor-wait disabled:opacity-60",
              on || broken
                ? "border-zinc-600 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
                : "border-emerald-400/60 bg-gradient-to-r from-emerald-600 to-red-600 text-white shadow-[0_0_18px_rgba(16,185,129,0.35)] hover:brightness-110",
            )}
          >
            <Power className="h-4 w-4" />
            {on || broken ? "Turn off Gaming Mode" : "Enable Gaming Mode"}
          </button>
        ) : (
          <span className="text-[11px] text-amber-400">Windows app only</span>
        )}
      </div>

      {on && player && (
        <div className="relative mt-3 grid gap-2 sm:grid-cols-3" data-testid="gaming-mode-stability">
          {(() => {
            const beatSeconds = Math.max(0, Math.round((now - (status?.heartbeat_ms ?? 0)) / 1000));
            const watching = beatSeconds <= 8;
            const game = shownGames[0];
            const verified = Boolean(game?.priority_verified);
            const name = game ? gameLabel(game) : "";
            const lowered = status?.lowered.length ?? 0;
            const eco = status?.efficiency_mode ?? 0;
            const tile = "rounded-lg border bg-black/40 px-3 py-2";
            const label = "text-[9px] font-bold uppercase tracking-widest";
            return (
              <>
                <div className={cn(tile, watching ? "border-emerald-500/30" : "border-amber-500/40")}>
                  <div className={cn(label, watching ? "text-emerald-400" : "text-amber-400")}>Watching</div>
                  <div className="mt-0.5 text-sm font-bold text-white" data-testid="text-stability-watching">
                    {watching ? "Checking every 2 s" : `No check for ${beatSeconds}s`}
                  </div>
                  <div className="text-[10px] text-zinc-500">Runs in the background, even with Opti Gods closed</div>
                </div>
                <div className={cn(tile, game ? (verified ? "border-emerald-500/30" : "border-amber-500/40") : "border-zinc-800")}>
                  <div className={cn(label, game ? (verified ? "text-emerald-400" : "text-amber-400") : "text-zinc-500")}>Game stability</div>
                  <div className="mt-0.5 truncate text-sm font-bold text-white" data-testid="text-stability-game">
                    {game ? (verified ? `${name} · High priority ✓` : `${name} · ${game.priority}`) : "Ready — no game yet"}
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    {game ? "Verified from Windows, rechecked every scan" : "Starts the moment any game opens"}
                  </div>
                </div>
                <div className={cn(tile, game && lowered + eco > 0 ? "border-emerald-500/30" : "border-zinc-800")}>
                  <div className={cn(label, game && lowered + eco > 0 ? "text-emerald-400" : "text-zinc-500")}>Background apps</div>
                  <div className="mt-0.5 text-sm font-bold text-white" data-testid="text-stability-background">
                    {game ? `${lowered} slowed · ${eco} in efficiency mode` : "Untouched while you aren't gaming"}
                  </div>
                  <div className="text-[10px] text-zinc-500">Voice calls and streams stay at full speed</div>
                </div>
              </>
            );
          })()}
        </div>
      )}
      {on && player && (
        <p className="relative mt-2 text-[11px] text-zinc-500" data-testid="text-gaming-mode-safe-to-leave-on">
          Safe to leave on. It only acts while a game is running and puts everything back when you quit.
        </p>
      )}
      {on && (
        <div className="relative mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-red-500/30 bg-black/50 px-3 py-2" data-testid="gaming-mode-apps-open">
          <span className="text-[9px] font-bold uppercase tracking-widest text-red-400">Apps open</span>
          <span className="font-mono text-xl font-black text-white" data-testid="text-gaming-mode-apps-open">
            {appsOpenError ? "Unavailable" : appsOpen ?? "Reading…"}
          </span>
          <span className="text-[11px] text-zinc-400" data-testid="text-gaming-mode-apps-slowed">
            {games.length
              ? `${status?.lowered.length ?? 0} background process${status?.lowered.length === 1 ? "" : "es"} optimized · ${status?.efficiency_mode ?? 0} in efficiency mode`
              : "Background apps are optimized only while a game is running"}
          </span>
        </div>
      )}
      {on && (
        <div className="relative mt-3 grid gap-2 sm:grid-cols-2">
          <div
            data-testid="card-gaming-mode-active-game"
            className={cn(
              "rounded-lg border px-3 py-2 transition-all duration-300",
              anyTabbedIn
                ? "border-red-500 bg-red-950/50 shadow-[0_0_22px_rgba(239,68,68,0.6),inset_0_0_18px_rgba(239,68,68,0.25)] ring-1 ring-red-500/60"
                : "border-emerald-500/20 bg-black/40",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <div className={cn("flex items-center gap-1 text-[9px] font-bold uppercase tracking-widest", anyTabbedIn ? "text-red-400" : "text-emerald-500")}><Radar className="h-3 w-3" />Active game</div>
              {games.length > 0 && (foregroundError ? (
                <span className="text-[9px] text-amber-400" title={foregroundError} data-testid="text-gaming-mode-tab-error">Tab state unavailable</span>
              ) : anyTabbedIn ? (
                <span data-testid="badge-gaming-mode-tabbed-in" className="flex items-center gap-1.5 rounded-md border border-red-400 bg-red-600 px-2 py-0.5 text-[10px] font-black uppercase tracking-widest text-white shadow-[0_0_14px_rgba(239,68,68,0.9)]">
                  <span className="h-1.5 w-1.5 animate-ping rounded-full bg-white" />Tabbed in
                </span>
              ) : (
                <span data-testid="badge-gaming-mode-tabbed-out" className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest text-zinc-400">
                  Tabbed out
                </span>
              ))}
            </div>
            {shownGames.length ? shownGames.map(game => (
              <div key={game.pid} className="mt-1 text-sm" data-testid={`gaming-mode-game-${game.pid}`}>
                <div className="flex items-center gap-2">
                  {player && isGta6Stream(game) && (
                    <img
                      src="/game-covers/gta6.webp"
                      alt="GTA 6 cover"
                      className="h-12 w-12 shrink-0 rounded-md border border-red-500/40 object-cover"
                      data-testid="img-gaming-mode-gta6-cover"
                    />
                  )}
                  <div className="min-w-0">
                    <span className={cn("font-bold", tabbedIn(game) ? "text-red-100 drop-shadow-[0_0_6px_rgba(239,68,68,0.9)]" : "text-white")}>{gameLabel(game)}</span>
                    <span className={cn("ml-2 font-mono text-xs", game.priority_verified ? "text-emerald-400" : "text-red-400")}>
                      {game.priority_verified ? "High priority ✓" : `${game.priority} (not raised)`}
                    </span>
                    {!player && isFiveM(game.name) && (
                      <div className="text-xs" data-testid="text-gaming-mode-fivem-state">
                        {fivem?.state === "server"
                          ? <span className="text-emerald-300">On server · <span className="font-bold text-white">{fivem.label}</span></span>
                          : fivem?.state === "main_menu"
                            ? <span className="text-zinc-300">In the main menu (not on a server)</span>
                            : <span className="text-zinc-500">Checking server or menu…</span>}
                      </div>
                    )}
                    {!player && (
                      <div className="text-[10px] text-zinc-500">
                        {game.name} · PID {game.pid} · found by {game.detected_by} · power saving {game.power_throttling_off ? "off" : "not changed"}
                      </div>
                    )}
                    {player && isCodGame(game.name) && <CodTweakLine state={codTweaks} />}
                  </div>
                </div>
              </div>
            )) : <div className="mt-1 text-sm text-zinc-400">No game running yet. Open any game and it is boosted within 2 s.</div>}
            {frameCheck && <FivemFrameCheck reading={frameCheck} detailed={!player} />}
            {player && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-2" data-testid="gaming-mode-fps">
                <div className="flex items-center gap-2">
                  <Gauge className={cn("h-4 w-4", fps?.active ? "text-red-400" : "text-zinc-600")} />
                  {fps?.active ? (
                    fps.fps_status === "measured" && fps.fps != null ? (
                      <span className="font-mono text-lg font-black text-white" data-testid="text-gaming-mode-fps">
                        {Math.round(fps.fps)} <span className="text-[10px] font-bold text-zinc-400">FPS</span>
                        {fps.frame_time_ms != null && <span className="ml-1.5 text-[10px] font-normal text-zinc-500">{fps.frame_time_ms.toFixed(1)} ms</span>}
                      </span>
                    ) : (
                      <span className="text-xs text-zinc-400">{fps.error
                        ? fps.error
                        : !games.length
                          ? "Open a game to see FPS"
                          : fps.fps_status === "no_recent_frames" && (fps.frames_seen ?? 0) > 0
                            ? "Capture is running, but no recent frames match this game."
                            : "Waiting for frames from the game…"}</span>
                    )
                  ) : (
                    <span className="text-xs text-zinc-500">FPS counter off</span>
                  )}
                </div>
                {fpsConsent ? (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] text-zinc-400">Downloads Intel's official PresentMon once.</span>
                    <button type="button" data-testid="button-gaming-mode-fps-confirm" onClick={() => void startFps()} className="rounded-md border border-red-500/60 bg-red-600 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-white hover:bg-red-500">Download</button>
                    <button type="button" data-testid="button-gaming-mode-fps-cancel" onClick={() => setFpsConsent(false)} className="rounded-md border border-zinc-700 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400 hover:text-zinc-200">Cancel</button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid={fps?.active ? "button-gaming-mode-fps-off" : "button-gaming-mode-fps-on"}
                    disabled={fpsBusy}
                    onClick={() => void (fps?.active ? stopFps() : fps?.tool_ready ? startFps() : setFpsConsent(true))}
                    className={cn(
                      "rounded-md border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition-all disabled:cursor-wait disabled:opacity-60",
                      fps?.active ? "border-zinc-600 bg-zinc-900 text-zinc-200 hover:bg-zinc-800" : "border-red-500/60 bg-red-600 text-white hover:bg-red-500",
                    )}
                  >
                    {fpsBusy ? "…" : fps?.active ? "Turn off FPS counter" : "Enable FPS counter"}
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="rounded-lg border border-red-500/20 bg-black/40 px-3 py-2">
            <div className="text-[9px] font-bold uppercase tracking-widest text-red-400">Background apps</div>
            {discordCall && (
              <div className="mt-1 flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1" data-testid="gaming-mode-discord-call">
                <div className="relative h-6 w-6 shrink-0">
                  {user?.avatarUrl ? (
                    <img src={user.avatarUrl} alt="" className="h-6 w-6 rounded-full object-cover ring-2 ring-emerald-500" data-testid="img-discord-call-avatar" />
                  ) : (
                    <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#5865F2] text-[10px] font-bold text-white ring-2 ring-emerald-500">
                      {(user?.globalName || user?.username || "D").slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 animate-pulse rounded-full border border-black bg-emerald-400" />
                </div>
                <div className="min-w-0 text-xs">
                  <span className="font-bold text-white">Discord</span>
                  <span className="text-emerald-300"> · in a voice call</span>
                  <div className="text-[10px] text-zinc-400">
                    {games.length
                      ? status?.call_audio_raised
                        ? "Discord and Windows audio raised to Above Normal so voice stays clear in any game"
                        : "Voice raised to Above Normal so it stays clear while you play"
                      : "Voice gets priority as soon as any game starts"}
                  </div>
                </div>
              </div>
            )}
            {live && (
              <div className="mt-1 flex items-center gap-2 rounded-md border px-2 py-1" style={{ borderColor: `${PLATFORM_COLORS[live.platform] ?? "#ef4444"}66`, background: `${PLATFORM_COLORS[live.platform] ?? "#ef4444"}1a` }} data-testid="gaming-mode-live">
                <div className="relative h-6 w-6 shrink-0">
                  {user?.avatarUrl ? (
                    <img src={user.avatarUrl} alt="" className="h-6 w-6 rounded-full object-cover ring-2" style={{ ["--tw-ring-color" as string]: PLATFORM_COLORS[live.platform] ?? "#ef4444" }} data-testid="img-live-avatar" />
                  ) : (
                    <div className="flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold text-white" style={{ background: PLATFORM_COLORS[live.platform] ?? "#ef4444" }}>
                      {(user?.globalName || user?.username || "L").slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 animate-pulse rounded-full border border-black bg-red-500" />
                </div>
                <div className="min-w-0 text-xs">
                  <span className="rounded bg-red-600 px-1 py-px text-[9px] font-black uppercase tracking-wider text-white">Live</span>
                  <span className="ml-1.5 font-bold text-white">{live.platform ? `on ${live.platform}` : "streaming"}</span>
                  <span className="text-zinc-300"> · {games.length ? "being optimized" : "optimized as soon as a game starts"}</span>
                  <div className="text-[10px] text-zinc-400">
                    Game at High, background apps optimized. {live.app} is never changed — your stream settings stay exactly as you set them.
                  </div>
                </div>
              </div>
            )}
            {(videos.length > 0 || musicTabs.length > 0) && (
              <div className="mt-1 space-y-0.5" data-testid="gaming-mode-watching">
                {musicTabs.map(tab => (
                  <div key={`music-${tab.exe}-${tab.title}`} className="flex items-center gap-2 rounded-md border border-emerald-500/30 px-2 py-1 text-xs" data-testid="gaming-mode-listening">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                    <span className="min-w-0 truncate">
                      <span className="font-bold text-white">{tab.site ? `Listening on ${tab.site}` : "Listening to music"}</span>
                      <span className="text-zinc-400"> · {tab.title}</span>
                      <span className={tab.active ? "text-white" : "text-zinc-500"}> ({tabLabel(tab.active)})</span>
                      <span className="text-emerald-400"> · {games.length ? "audio kept at full speed" : "kept at full speed while you play"}</span>
                    </span>
                  </div>
                ))}
                {videos.map(video => (
                  <div key={`${video.exe}-${video.site}-${video.channel}`} className="flex items-center gap-2 rounded-md border px-2 py-1 text-xs" style={{ borderColor: `${PLATFORM_COLORS[video.site] ?? "#71717a"}55` }}>
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: PLATFORM_COLORS[video.site] ?? "#71717a" }} />
                    <span className="min-w-0 truncate">
                      <span className="font-bold text-white">Watching {video.site}</span>
                      <span className="text-zinc-400"> · {video.channel}</span>
                      {video.active !== undefined && <span className={video.active ? "text-white" : "text-zinc-500"}> ({tabLabel(video.active)})</span>}
                      <span className="text-emerald-400"> · {games.length ? "video kept at full speed" : "kept at full speed while you play"}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-1 space-y-0.5 text-xs text-zinc-300" data-testid="text-gaming-mode-lowered">
              {!games.length ? (
                <div className="text-zinc-400">Only while a game is running</div>
              ) : status?.apps?.length ? status.apps.filter(app => !(discordCall && app.app === "Discord")).map(app => {
                const optimized = app.lowered + app.efficiency > 0;
                const counts = app.tabs
                  ? `${app.tabs} tab${app.tabs === 1 ? "" : "s"} open`
                  : app.app === "Discord"
                    ? `running · ${app.processes} internal Windows process${app.processes === 1 ? "" : "es"} (not separate windows)`
                    : `${app.processes} process${app.processes === 1 ? "" : "es"}`;
                return (
                  <div key={app.app} data-testid={`gaming-mode-app-${app.app.toLowerCase().replace(/\s+/g, "-")}`}>
                    <span className="font-bold text-white">{app.app}</span>
                    <span className="text-zinc-400"> · {counts}</span>
                    {optimized && <span className="text-red-300"> · being optimized</span>}
                    {app.note && <span className={app.note.startsWith("music") ? "text-emerald-400" : "text-zinc-500"}> · {app.note}</span>}
                    {optimized && (
                      <div className="text-[10px] text-zinc-600">
                        {[
                          app.lowered ? `${app.lowered} lowered priority` : "",
                          app.efficiency ? `${app.efficiency} in efficiency mode` : "",
                          app.already_low ? `${app.already_low} already low` : "",
                        ].filter(Boolean).join(" · ")} of {app.processes} processes
                      </div>
                    )}
                  </div>
                );
              }) : status?.lowered.length
                ? Array.from(new Set(status.lowered)).map(name => `${name} ×${status.lowered.filter(item => item === name).length}`).join(" · ")
                : "No browsers, launchers or chat apps open"}
            </div>
            <div className={cn("mt-1 text-[10px] text-zinc-600", player && "hidden")}>
              {status?.efficiency_mode ? `${status.efficiency_mode} in Windows efficiency mode · ` : ""}Discord, OBS and Streamlabs are never slowed or changed. In a Discord call with any game running, Discord and the Windows audio engine get Above Normal priority so voice stays clear, and both go back to Normal when the call ends. The tab playing a Twitch, Kick or YouTube stream (any monitor) and the browser parts that decode and download it stay at full speed, so the stream keeps the quality you picked; idle tabs and extensions are optimized. Games installed in any folder are found when they run fullscreen while Opti Gods is open.
            </div>
          </div>
          <NowPlayingSection
            className="sm:col-span-2"
            footer={<div className={cn("mt-1 text-[10px] text-zinc-600", player && "hidden")}>Shows only while music or a stream is playing, with every browser tab marked tabbed in or out. Controls work any time, with or without a game. While a game runs, the tab or app playing music stays at full speed (Spotify and SoundCloud apps are never slowed while playing) and paused players are optimized. With Opti Gods closed, audio activity is used instead. Firefox is never slowed down.</div>}
          >
            {status?.music?.length ? (
              <div className="mt-1 flex flex-wrap gap-2">
                {status.music.map(item => (
                  <span
                    key={item.app}
                    className={cn(
                      "rounded border px-2 py-0.5 text-xs",
                      item.state === "playing" ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300" : item.state === "unknown" ? "border-amber-500/40 text-amber-300" : "border-zinc-700 text-zinc-400",
                    )}
                  >
                    {item.app}: {item.state === "playing" ? "playing · audio kept at full speed" : item.state === "unknown" ? "can't check · not slowed down" : "paused · optimized"}{item.source === "audio_activity" ? " (by audio activity)" : ""}
                  </span>
                ))}
              </div>
            ) : null}
          </NowPlayingSection>
        </div>
      )}
      {lastError && (on || broken) && (
        <p className="relative mt-2 truncate text-[11px] text-red-400" title={lastError.message} data-testid="text-gaming-mode-error">
          Last problem ({ago(lastError.at_ms, now)}): {lastError.message}
        </p>
      )}
    </div>
  );
}

function CodTweakLine({ state }: { state: CodTweakState }) {
  const text = state.kind === "checking"
    ? { tone: "text-zinc-400", label: "Checking Call of Duty tweaks…" }
    : state.kind === "applying"
      ? { tone: "text-red-300", label: `Applying ${state.count} missing Call of Duty tweaks…` }
      : state.kind === "up_to_date"
        ? { tone: "text-emerald-400", label: `All ${state.total} Call of Duty and PC tweaks applied ✓` }
        : state.kind === "needs_scan"
          ? { tone: "text-amber-400", label: "Run System Scan once so the COD tweaks match your PC" }
          : state.kind === "needs_pro"
            ? { tone: "text-amber-400", label: "Pro is needed to apply the Call of Duty tweaks" }
            : state.kind === "error"
              ? { tone: "text-red-400", label: state.message }
              : null;
  if (!text) return null;
  return <div className={cn("text-[11px]", text.tone)} data-testid="text-gaming-mode-cod-tweaks">{text.label}</div>;
}
