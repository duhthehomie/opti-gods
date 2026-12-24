import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Check, FileDown, Gauge, Pencil, Power, Radar, ShieldAlert, X, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { startVisiblePolling } from "@/lib/foreground-polling";
import { NowPlayingSection, tabLabel } from "./now-playing-card";
import { FivemFrameCheck } from "./gaming-mode-fivem-check";
import {
  disableGamingMode, enableGamingMode, gamingModeStatus, getWindowsProcessCount, isNative, readFpsCapture, readForegroundApp, readNowPlaying,
  playNativeErrorSound, playNativeSuccessSound, readFiveMSessionContext, savePerformanceRecording, startFpsCapture, stopFpsCapture,
  type NativeFiveMSessionContext, type NativeFpsCaptureStatus, type NativeForegroundApp, type NativeGamingModeStatus, type NativeLiveStream, type NativeVideoWatch, type NativeMusicTab,
} from "@/lib/tauri-bridge";
import { useAuth } from "@/hooks/use-auth";
import { boundedWindowsRead } from "@/lib/applied-tweak-state";
import { isCodGame, useGamingModeCodTweaks, type CodTweakState } from "@/hooks/use-gaming-mode-cod";
import { busiestProgramsAcrossSamples } from "@/lib/busiest-programs";
import {
  rememberServerName, resolveFiveMServerName, savedFiveMServerNameKey, serverNamePicks, type ConnectionServerName, type FiveMServerNaming,
} from "@/lib/fivem-server-names";

const FPS_COUNTER_KEY = "optigods_gaming_mode_fps_on";
const FIVEM_PROFILE_SECONDS = 60;
const SERVER_NAMES_KEY = "og-recorder-server-names";
const CONNECTION_SERVER_NAME_KEY = "og-gaming-mode-connection-server-name";
const RECENT_SERVER_NAMES_KEY = "og-gaming-mode-recent-server-names";

/** "info" shows a message without a chime. */
type GameModeNotice = { id: string; kind: "success" | "error" | "info"; title: string; detail: string; atMs: number };

/** The server as FiveM's window shows it, for the "server detected" message. Never used to save a name. */
function shownServerKey(context: NativeFiveMSessionContext): string | null {
  if (context.session_state !== "server") return null;
  return context.server_name ? `title:${context.server_name.toLowerCase()}` : "fivem:unidentified";
}

/** Changes whenever FiveM shows another server or makes another connection. */
function serverIdentity(context: NativeFiveMSessionContext): string {
  return context.session_state === "server"
    ? `server|${context.server_name ?? ""}|${context.connection_id ?? ""}`
    : context.session_state;
}

const MIB = 1024 * 1024;
const formatBytes = (bytes: number) => bytes >= 1024 * MIB
  ? `${(bytes / (1024 * MIB)).toFixed(1)} GB`
  : `${Math.round(bytes / MIB)} MB`;
const clockTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * What Game Mode has already announced. Kept outside the component so moving
 * between pages does not repeat the same message and chime.
 */
const announced = {
  fiveM: "none" as "none" | "verified" | "unverified",
  fiveMPid: null as number | null,
  fiveMFirstSeenAtMs: null as number | null,
  fiveMLastSeenAtMs: null as number | null,
  serverKey: null as string | null,
  serverConnection: null as string | null,
  serverAnnouncedAtMs: 0,
  menuReadings: 0,
  healthCurrent: "",
  healthSinceMs: 0,
  healthProblem: null as string | null,
  healthAnnouncedAtMs: 0,
  reliefRuns: null as number | null,
  reliefAnnouncedAtMs: 0,
  cacheSinceMs: null as number | null,
  cacheScanAtMs: 0,
  cacheAddedBytes: 0,
  cacheDownloading: false,
  lastSoundAtMs: 0,
  /** A chime that cannot play is reported once per app run. */
  soundErrorShown: false,
  noticeCount: 0,
};

function resetFiveMAnnouncements() {
  announced.fiveM = "none";
  announced.fiveMPid = null;
  announced.fiveMFirstSeenAtMs = null;
  announced.fiveMLastSeenAtMs = null;
  announced.serverKey = null;
  announced.serverConnection = null;
  announced.serverAnnouncedAtMs = 0;
  announced.menuReadings = 0;
  announced.healthCurrent = "";
  announced.healthSinceMs = 0;
  announced.healthProblem = null;
  announced.reliefRuns = null;
  announced.cacheSinceMs = null;
  announced.cacheDownloading = false;
}

function readGamingModeServerNames(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SERVER_NAMES_KEY) || "{}");
    return value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : {};
  } catch {
    return {};
  }
}

/** The name given on the current connection of a server that FiveM's window does not name. */
function readConnectionServerName(): ConnectionServerName | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CONNECTION_SERVER_NAME_KEY) || "null");
    if (!value || typeof value !== "object") return null;
    const { connection, name } = value as Record<string, unknown>;
    return typeof connection === "string" && connection && typeof name === "string" && name ? { connection, name } : null;
  } catch {
    return null;
  }
}

function readRecentServerNames(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(RECENT_SERVER_NAMES_KEY) || "[]");
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 6)
      : [];
  } catch {
    return [];
  }
}

type FiveMProfileSample = {
  elapsed_seconds: number;
  captured_at: string;
  fps: number | null;
  frame_time_ms: number | null;
  health: string;
  ram_total_bytes: number;
  ram_free_bytes: number;
  game_ram_bytes: number;
  busiest_thread_pct: number | null;
  gpu_load_pct: number | null;
  hard_faults_per_sec: number | null;
  other_cores: number | null;
  /** The busiest other programs at this moment (program file names, threads each). */
  other_programs: { name: string; cores: number }[];
  /** FiveM's own helper programs (launcher, in-game browser), in threads. */
  fivem_helper_cores: number | null;
  game_priority_verified: boolean;
};

type FiveMProfileCapture = {
  startedAtMs: number;
  endsAtMs: number;
  lastSampleAtMs: number;
  context: NativeFiveMSessionContext;
  serverName: string | null;
  nameSource: FiveMServerNaming["source"];
  samples: FiveMProfileSample[];
  saving: boolean;
};

type FiveMProfileUiState = {
  phase: "checking" | "recording" | "saving" | "saved";
  startedAtMs: number;
  endsAtMs: number;
  serverName?: string | null;
};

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
  const [gameModeNotices, setGameModeNotices] = useState<GameModeNotice[]>([]);
  const [serverContext, setServerContext] = useState<NativeFiveMSessionContext | null>(null);
  const [serverNames, setServerNames] = useState<Record<string, string>>(readGamingModeServerNames);
  const [serverNameDraft, setServerNameDraft] = useState("");
  const [editingServerName, setEditingServerName] = useState(false);
  const [connectionServerName, setConnectionServerName] = useState<ConnectionServerName | null>(readConnectionServerName);
  const [recentServerNames, setRecentServerNames] = useState<string[]>(readRecentServerNames);
  const [serverContextError, setServerContextError] = useState<string | null>(null);
  const serverContextErrorRef = useRef<string | null>(null);
  const serverIdentityRef = useRef<string | null>(null);
  const statusReadErrorRef = useRef<string | null>(null);
  const serverNamesRef = useRef(serverNames);
  useEffect(() => { serverNamesRef.current = serverNames; }, [serverNames]);
  const connectionServerNameRef = useRef(connectionServerName);
  /** Keeps or removes the name of the current connection. Returns the storage error, if there was one. */
  const storeConnectionServerName = useCallback((next: ConnectionServerName | null): string | null => {
    connectionServerNameRef.current = next;
    setConnectionServerName(next);
    try {
      if (next) localStorage.setItem(CONNECTION_SERVER_NAME_KEY, JSON.stringify(next));
      else localStorage.removeItem(CONNECTION_SERVER_NAME_KEY);
      return null;
    } catch (error) {
      return String(error);
    }
  }, []);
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
  const showGameModeNotice = useCallback((kind: GameModeNotice["kind"], title: string, detail: string): number => {
    const atMs = Date.now();
    announced.noticeCount += 1;
    const id = String(announced.noticeCount);
    setGameModeNotices(current => [{ id, kind, title, detail, atMs }, ...current].slice(0, 5));
    toast({
      title,
      description: detail,
      variant: kind === "error" ? "destructive" : undefined,
      className: kind === "success" ? "border-emerald-500/40 bg-emerald-700 text-white" : undefined,
    });
    return atMs;
  }, [toast]);
  const notifyGameMode = useCallback((kind: GameModeNotice["kind"], title: string, detail: string) => {
    const atMs = showGameModeNotice(kind, title, detail);
    // One chime at a time: messages that arrive together share it.
    if (native && kind !== "info" && atMs - announced.lastSoundAtMs >= 1500) {
      announced.lastSoundAtMs = atMs;
      const sound = kind === "error" ? playNativeErrorSound() : playNativeSuccessSound();
      void sound.catch(error => {
        if (announced.soundErrorShown) return;
        announced.soundErrorShown = true;
        // Shown without a chime, so a chime that cannot play does not report itself again.
        showGameModeNotice("error", "Game Mode sound could not be played", `${String(error)}. Messages still show here, without a sound.`);
      });
    }
  }, [native, showGameModeNotice]);
  /**
   * For reads that repeat every second or so: the same failure is reported
   * once, and a different failure of the same read at most every 30 seconds.
   * A read that worked again for a minute and then fails is a new failure.
   */
  const liveReadErrorsRef = useRef(new Map<string, { message: string; atMs: number; workingSinceMs: number | null }>());
  const reportLiveReadError = useCallback((read: string, title: string, message: string, consequence: string) => {
    const last = liveReadErrorsRef.current.get(read);
    const atMs = Date.now();
    if (last) {
      const recovered = last.workingSinceMs != null && atMs - last.workingSinceMs >= 60_000;
      last.workingSinceMs = null;
      if (!recovered && (last.message === message || atMs - last.atMs < 30_000)) return;
    }
    liveReadErrorsRef.current.set(read, { message, atMs, workingSinceMs: null });
    notifyGameMode("error", title, `${message}. ${consequence}`);
  }, [notifyGameMode]);
  const liveReadWorked = useCallback((read: string) => {
    const last = liveReadErrorsRef.current.get(read);
    if (last && last.workingSinceMs == null) last.workingSinceMs = Date.now();
  }, []);
  /** Messages for joining a server, leaving it, and new server assets being downloaded. */
  const announceFiveMSession = useCallback((context: NativeFiveMSessionContext) => {
    const key = shownServerKey(context);
    const atMs = Date.now();
    const connection = context.connection_id;
    // A reading can be off for a moment, so leaving a server needs two readings in a row.
    const away = context.session_state === "main_menu" || context.session_state === "connecting";
    announced.menuReadings = away ? announced.menuReadings + 1 : 0;
    // Two servers can show the same name in FiveM's window: a new connection is a new server message.
    const reconnected = Boolean(key && connection && announced.serverConnection
      && announced.serverConnection !== connection && atMs - announced.serverAnnouncedAtMs > 20_000);
    if (key && connection) announced.serverConnection = connection;
    if (key && (announced.serverKey !== key || reconnected)) {
      announced.serverKey = key;
      announced.serverAnnouncedAtMs = atMs;
      const naming = resolveFiveMServerName({
        onServer: true,
        title: context.server_name,
        connectionId: connection,
        savedNames: serverNamesRef.current,
        connectionName: connectionServerNameRef.current,
      });
      const shown = context.server_name ? `only its default server name ("${context.server_name}")` : "no server name";
      notifyGameMode(
        "success",
        naming.name ? `FiveM server detected: ${naming.name}` : "FiveM server detected",
        naming.source === "saved"
          ? `Using the name you saved for servers whose FiveM window says "${context.server_name}".`
          : naming.source === "connection"
            ? "Using the name you gave this connection."
            : naming.rename === "saved"
              ? "Name read from the FiveM window. Use the pencil next to it in Game Mode to give it your own name."
              : naming.rename === "connection"
                ? `FiveM's window shows ${shown}, so Opti Gods can't tell which server this is. Use the pencil in Game Mode to name it for this connection.`
                : `FiveM's window shows ${shown} and FiveM's log does not show this connection, so Opti Gods can't tell which server this is.`,
      );
    } else if (announced.serverKey && announced.menuReadings >= 2) {
      announced.serverKey = null;
      if (context.session_state === "connecting") {
        notifyGameMode("info", "FiveM left the last server", "FiveM started a new connection. Game Mode stays on.");
      } else {
        notifyGameMode("info", "FiveM is at the main menu", "No server is connected. Game Mode stays on.");
      }
    }

    const added = context.cache_added_bytes;
    const since = context.cache_watch_since_ms;
    if (added == null || since == null) return;
    if (announced.cacheSinceMs !== since) {
      // New starting point: FiveM started, or restarted its game process.
      announced.cacheSinceMs = since;
      announced.cacheScanAtMs = context.cache_scanned_at_ms;
      announced.cacheAddedBytes = added;
      announced.cacheDownloading = false;
      return;
    }
    if (context.cache_scanned_at_ms === announced.cacheScanAtMs) return;
    const grew = added - announced.cacheAddedBytes;
    const consecutive = context.cache_scanned_at_ms - announced.cacheScanAtMs <= 150_000;
    announced.cacheScanAtMs = context.cache_scanned_at_ms;
    announced.cacheAddedBytes = added;
    if (grew >= 32 * MIB) {
      if (!consecutive) {
        notifyGameMode("info", "FiveM downloaded new server assets", `${formatBytes(grew)} was added to FiveM's server-asset cache while this panel was not on screen.`);
      } else if (!announced.cacheDownloading) {
        announced.cacheDownloading = true;
        notifyGameMode("info", "FiveM is downloading server assets", `${formatBytes(grew)} was added to FiveM's server-asset cache in the last minute.`);
      }
    } else if (announced.cacheDownloading && grew < 8 * MIB) {
      announced.cacheDownloading = false;
      notifyGameMode("success", "Server assets finished downloading", `${formatBytes(added)} was added to FiveM's server-asset cache since ${clockTime(since)}.`);
    }
  }, [notifyGameMode]);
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
        liveReadWorked("now-playing");
      } catch (error) {
        setDiscordCall(null);
        setLive(null);
        setVideos([]);
        setMusicTabs([]);
        reportLiveReadError(
          "now-playing",
          "Voice call, stream and music could not be read",
          String(error),
          "Those rows in this panel stay empty until the read works again.",
        );
      }
    }, 1000);
  }, [native, reportLiveReadError, liveReadWorked]);

  // Which app is in front, to show whether the game is tabbed in or out.
  // Same Windows count as the dashboard's "Apps open", refreshed live.
  const [appsOpen, setAppsOpen] = useState<number | null>(null);
  const [appsOpenError, setAppsOpenError] = useState(false);
  const gamingOn = Boolean(status?.enabled && status.agent_running);
  const fiveMRunning = Boolean(status?.games.some(game => /^fivem/i.test(game.name)));
  useEffect(() => {
    if (!native || !player || !gamingOn || !fiveMRunning) {
      setServerContext(null);
      setServerContextError(null);
      serverContextErrorRef.current = null;
      serverIdentityRef.current = null;
      setEditingServerName(false);
      return;
    }
    let active = true;
    const stop = startVisiblePolling(async () => {
      try {
        const context = await readFiveMSessionContext();
        if (!active) return;
        const identity = serverIdentity(context);
        if (serverIdentityRef.current !== identity) {
          // Another server or another connection: a name being typed was meant for the one before.
          serverIdentityRef.current = identity;
          setEditingServerName(false);
        }
        // FiveM made a new connection, so the name given on the last one no longer applies.
        const kept = connectionServerNameRef.current;
        const cleared = kept && context.session_state === "server" && context.connection_id
          && kept.connection !== context.connection_id ? kept : null;
        if (cleared) storeConnectionServerName(null);
        setServerContext(context);
        setServerContextError(null);
        serverContextErrorRef.current = null;
        announceFiveMSession(context);
        if (cleared && !savedFiveMServerNameKey(context.server_name)) {
          notifyGameMode(
            "info",
            `Server name "${cleared.name}" was cleared`,
            "FiveM made a new connection and its window shows no name of the server's own, so Opti Gods can't tell whether this is the same server. Pick the name again in Game Mode if it is.",
          );
        }
      } catch (error) {
        if (!active) return;
        const message = String(error);
        setServerContextError(message);
        if (serverContextErrorRef.current !== message) {
          serverContextErrorRef.current = message;
          notifyGameMode("error", "FiveM session could not be read", message);
        }
      }
    }, 5_000);
    return () => { active = false; stop(); };
  }, [native, player, gamingOn, fiveMRunning, notifyGameMode, announceFiveMSession, storeConnectionServerName]);
  useEffect(() => {
    if (!native || !gamingOn) return;
    return startVisiblePolling(async () => {
      try {
        setAppsOpen(await boundedWindowsRead(getWindowsProcessCount(), "Process count", 3000));
        setAppsOpenError(false);
        liveReadWorked("apps-open");
      } catch (error) {
        setAppsOpenError(true);
        reportLiveReadError("apps-open", "Apps open count could not be read", String(error), "The count shows as Unavailable until the read works again.");
      }
    }, 2000);
  }, [native, gamingOn, reportLiveReadError, liveReadWorked]);
  const [foreground, setForeground] = useState<NativeForegroundApp | null>(null);
  const [foregroundError, setForegroundError] = useState<string | null>(null);
  const [profileUi, setProfileUi] = useState<FiveMProfileUiState | null>(null);
  const profileCaptureRef = useRef<FiveMProfileCapture | null>(null);
  const profileFpsRef = useRef<NativeFpsCaptureStatus | null>(null);
  useEffect(() => {
    if (!native) return;
    return startVisiblePolling(async () => {
      try {
        setForeground(await readForegroundApp());
        setForegroundError(null);
        liveReadWorked("foreground");
      } catch (error) {
        setForeground(null);
        setForegroundError(String(error));
        reportLiveReadError(
          "foreground",
          "Could not read which app is in front",
          String(error),
          "The panel can't show whether the game is tabbed in or out until the read works again.",
        );
      }
    }, 500);
  }, [native, reportLiveReadError, liveReadWorked]);

  const refresh = useCallback(async () => {
    try {
      const next = await gamingModeStatus();
      if (!next) return;
      statusReadErrorRef.current = null;
      liveReadWorked("status");
      setStatus(next);
      const sampledAt = Date.now();
      setNow(sampledAt);
      const activeFiveM = next.enabled && next.agent_running
        ? next.games.find(item => /^fivem/i.test(item.name))
        : undefined;
      if (activeFiveM) {
        const longGap = announced.fiveMLastSeenAtMs != null && sampledAt - announced.fiveMLastSeenAtMs > 8_000;
        if (longGap && announced.fiveMPid !== activeFiveM.pid) resetFiveMAnnouncements();
        announced.fiveMPid = activeFiveM.pid;
        announced.fiveMLastSeenAtMs = sampledAt;
        announced.fiveMFirstSeenAtMs ??= sampledAt;
        if (activeFiveM.priority_verified) {
          if (announced.fiveM !== "verified") {
            const late = announced.fiveM === "unverified";
            announced.fiveM = "verified";
            notifyGameMode(
              "success",
              late ? "FiveM is now at High priority" : "FiveM detected",
              "FiveM is open and Windows confirms it is at High priority. The boost applies to this open session; FiveM does not need a restart.",
            );
          }
        } else if (announced.fiveM === "none" && sampledAt - announced.fiveMFirstSeenAtMs > 6_000) {
          announced.fiveM = "unverified";
          notifyGameMode(
            "error",
            "FiveM is open but not at High priority",
            `Windows reports ${activeFiveM.priority || "an unknown priority"} for FiveM. Game Mode checks again every 2 seconds; if Windows refused the change, the reason appears in these messages.`,
          );
        }
        // Frame check: say so when something starts holding FiveM back, and when it clears.
        const check = next.fivem;
        if (check && check.health && check.health !== "measuring") {
          if (announced.healthCurrent !== check.health) {
            announced.healthCurrent = check.health;
            announced.healthSinceMs = sampledAt;
          }
          const steady = sampledAt - announced.healthSinceMs >= 10_000;
          const sinceLast = sampledAt - announced.healthAnnouncedAtMs;
          if (steady && check.health !== "good" && announced.healthProblem !== check.health
            && (sinceLast >= 60_000 || check.health === "ram_paging")) {
            announced.healthProblem = check.health;
            announced.healthAnnouncedAtMs = sampledAt;
            notifyGameMode(check.health === "ram_paging" ? "error" : "info", check.headline, check.detail);
          } else if (steady && check.health === "good" && announced.healthProblem && sinceLast >= 20_000) {
            announced.healthProblem = null;
            notifyGameMode("success", "FiveM is back in the green", check.detail);
          }
        }
        // RAM relief: say so when idle background apps were just moved out of RAM.
        if (check) {
          const previousRuns = announced.reliefRuns;
          announced.reliefRuns = check.relief_runs;
          // First reading since the app started: only a run from the last 15 seconds is news.
          const ranNow = previousRuns == null
            ? check.relief_runs > 0 && sampledAt - check.relief_last_ms <= 15_000
            : check.relief_runs > previousRuns;
          if (ranNow && sampledAt - announced.reliefAnnouncedAtMs >= 120_000) {
            announced.reliefAnnouncedAtMs = sampledAt;
            notifyGameMode(
              "success",
              "RAM relief ran for FiveM",
              `Moved ${formatBytes(check.relief_last_moved_mb * MIB)} of idle background apps out of RAM so the game keeps it.`,
            );
          }
        }
      } else if (!next.enabled || !next.agent_running) {
        resetFiveMAnnouncements();
      } else if (announced.fiveMLastSeenAtMs != null && sampledAt - announced.fiveMLastSeenAtMs > 8_000) {
        // FiveM restarts its game process while joining a server; only a longer gap means it closed.
        const wasAnnounced = announced.fiveM !== "none";
        resetFiveMAnnouncements();
        if (wasAnnounced) notifyGameMode("info", "FiveM closed", "Game Mode stays on and keeps watching for the next game.");
      }
      const capture = profileCaptureRef.current;
      if (player && capture) {
        const game = next.games.find(item => /^fivem/i.test(item.name));
        if (game && next.fivem && sampledAt - capture.lastSampleAtMs >= 1900) {
          const fpsReading = profileFpsRef.current;
          const measuredFps = fpsReading?.game_pid === game.pid && fpsReading.fps_status === "measured";
          capture.samples.push({
            elapsed_seconds: Math.round((sampledAt - capture.startedAtMs) / 1000),
            captured_at: new Date(sampledAt).toISOString(),
            fps: measuredFps ? fpsReading.fps : null,
            frame_time_ms: measuredFps ? fpsReading.frame_time_ms : null,
            health: next.fivem.health,
            ram_total_bytes: next.fivem.ram_total_bytes,
            ram_free_bytes: next.fivem.ram_free_bytes,
            game_ram_bytes: next.fivem.game_ram_bytes,
            busiest_thread_pct: next.fivem.busiest_thread_pct,
            gpu_load_pct: next.fivem.gpu_load_pct,
            hard_faults_per_sec: next.fivem.hard_faults_per_sec,
            other_cores: next.fivem.other_cores,
            other_programs: next.fivem.other_programs ?? [],
            fivem_helper_cores: next.fivem.fivem_helper_cores ?? null,
            game_priority_verified: Boolean(game.priority_verified),
          });
          capture.lastSampleAtMs = sampledAt;
        }
        if (sampledAt >= capture.endsAtMs) void finishFiveMProfile(capture);
      }
      // Surface every new agent failure as a notification (skip ones present at first load).
      const keys = next.errors.map(item => `${item.at_ms}:${item.message}`);
      if (seenErrorsRef.current == null) {
        seenErrorsRef.current = new Set(keys);
        for (const item of next.errors) {
          if (sampledAt - item.at_ms <= 20_000) {
            notifyGameMode("error", "Gaming Mode needs attention", item.message);
          }
        }
      } else {
        for (const item of next.errors) {
          const key = `${item.at_ms}:${item.message}`;
          if (seenErrorsRef.current.has(key)) continue;
          seenErrorsRef.current.add(key);
          notifyGameMode("error", "Gaming Mode problem", item.message);
        }
      }
      if (next.enabled && !next.agent_running && next.heartbeat_ms > 0) {
        if (!deadAgentReportedRef.current) {
          deadAgentReportedRef.current = true;
          notifyGameMode(
            "error",
            "Gaming Mode stopped responding",
            `It is switched on, but its background agent last reported ${ago(next.heartbeat_ms, Date.now())}. Turn it off and on again.`,
          );
        }
      } else {
        deadAgentReportedRef.current = false;
      }
    } catch (error) {
      const message = String(error);
      if (statusReadErrorRef.current !== message) {
        statusReadErrorRef.current = message;
        reportLiveReadError("status", "Could not read Gaming Mode status", message, "This panel can show out-of-date information until the read works again.");
      }
    }
  }, [notifyGameMode, reportLiveReadError, liveReadWorked, player]);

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
  useEffect(() => { profileFpsRef.current = fps; }, [fps]);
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
    }).catch(error => notifyGameMode("error", "FPS counter status could not be read", String(error)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native, player]);
  useEffect(() => {
    if (!native || !player || !fps?.active) return;
    return startVisiblePolling(async () => {
      try {
        const current = await readFpsCapture(fpsGamePidRef.current);
        if (current) setFps(current);
        liveReadWorked("fps");
      } catch (error) {
        reportLiveReadError("fps", "FPS counter could not be read", String(error), "The FPS shown can be out of date until the read works again.");
      }
    }, 1000);
  }, [native, player, fps?.active, reportLiveReadError, liveReadWorked]);
  const startFps = async () => {
    setFpsConsent(false);
    setFpsBusy(true);
    try {
      setFps(await startFpsCapture(fpsGamePidRef.current));
      try { localStorage.setItem(FPS_COUNTER_KEY, "1"); } catch { /* storage unavailable */ }
    } catch (error) {
      notifyGameMode("error", "FPS counter did not start", String(error));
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
      notifyGameMode("error", "FPS counter did not stop", String(error));
    } finally {
      setFpsBusy(false);
    }
  };

  const startFiveMProfile = async () => {
    if (profileCaptureRef.current) return;
    const checkingAt = Date.now();
    setProfileUi({ phase: "checking", startedAtMs: checkingAt, endsAtMs: checkingAt });
    try {
      const context = await readFiveMSessionContext();
      if (context.session_state === "main_menu" || context.session_state === "connecting") {
        setProfileUi(null);
        notifyGameMode("error", "Join a FiveM server first", "This profile is for a live server session, and FiveM is not connected to a server right now.");
        return;
      }
      const naming = resolveFiveMServerName({
        onServer: context.session_state === "server",
        title: context.server_name,
        connectionId: context.connection_id,
        savedNames: serverNamesRef.current,
        connectionName: connectionServerNameRef.current,
      });
      const serverName = naming.name;
      const startedAtMs = Date.now();
      const capture: FiveMProfileCapture = {
        startedAtMs,
        endsAtMs: startedAtMs + FIVEM_PROFILE_SECONDS * 1000,
        lastSampleAtMs: 0,
        context,
        serverName,
        nameSource: naming.source,
        samples: [],
        saving: false,
      };
      profileCaptureRef.current = capture;
      setProfileUi({
        phase: "recording",
        startedAtMs,
        endsAtMs: capture.endsAtMs,
        serverName,
      });
      notifyGameMode(
        "success",
        "FiveM profile started",
        `Recording a 60-second profile for ${serverName ?? "this FiveM session"}. Stay in the same server and keep Opti Gods visible; a second monitor works.`,
      );
    } catch (error) {
      setProfileUi(null);
      notifyGameMode("error", "FiveM profile could not start", String(error));
    }
  };

  const finishFiveMProfile = async (capture: FiveMProfileCapture) => {
    if (capture.saving || profileCaptureRef.current !== capture) return;
    capture.saving = true;
    profileCaptureRef.current = null;
    setProfileUi({
      phase: "saving",
      startedAtMs: capture.startedAtMs,
      endsAtMs: capture.endsAtMs,
      serverName: capture.serverName,
    });
    if (capture.samples.length < 5) {
      setProfileUi(null);
      notifyGameMode(
        "error",
        "Not enough FiveM samples",
        `The profile collected ${capture.samples.length} readings. Keep Gaming Mode on, FiveM running, and Opti Gods visible, then try again.`,
      );
      return;
    }
    const average = (values: Array<number | null>) => {
      const available = values.filter((value): value is number => value != null && Number.isFinite(value));
      return available.length
        ? Math.round(available.reduce((sum, value) => sum + value, 0) / available.length * 10) / 10
        : null;
    };
    const report = {
      format: "OptiGods-FiveM-Session-Profile",
      version: 1,
      captured_at: new Date().toISOString(),
      duration_seconds: FIVEM_PROFILE_SECONDS,
      server: {
        state: capture.context.session_state,
        display_name: capture.serverName,
        // "saved" or "connection": the user's own name. "fivem_window": the name FiveM shows.
        name_source: capture.nameSource,
        identified_by: capture.context.identified_by,
        connection_confirmed_by_log: capture.context.connection_id != null,
      },
      local_server_asset_cache: {
        found: capture.context.cache_found,
        files: capture.context.cache_files,
        bytes: capture.context.cache_bytes,
        scan_truncated: capture.context.cache_scan_truncated,
        added_bytes_since_watch_started: capture.context.cache_added_bytes,
        added_files_since_watch_started: capture.context.cache_added_files,
        watch_started_at: capture.context.cache_watch_since_ms
          ? new Date(capture.context.cache_watch_since_ms).toISOString()
          : null,
        files_with_an_asset_file_type: {
          total: capture.context.cached_streaming_assets,
          bytes: capture.context.cached_streaming_asset_bytes,
          textures: capture.context.cached_textures,
          models: capture.context.cached_models,
          maps: capture.context.cached_maps,
          collision_files: capture.context.cached_collision_files,
          audio_files: capture.context.cached_audio_files,
        },
        note: "FiveM's server-asset cache on this PC, shared by every server joined here. Sizes come from folder listings only; no cached file was opened. It is not a list of what this server has loaded and not a count of server-side scripts.",
      },
      summary: {
        sample_count: capture.samples.length,
        average_fps_when_measured: average(capture.samples.map(sample => sample.fps)),
        average_frame_time_ms_when_measured: average(capture.samples.map(sample => sample.frame_time_ms)),
        average_busiest_game_thread_pct: average(capture.samples.map(sample => sample.busiest_thread_pct)),
        average_gpu_load_pct_when_available: average(capture.samples.map(sample => sample.gpu_load_pct)),
        average_free_ram_gb: average(capture.samples.map(sample => sample.ram_free_bytes / (1024 ** 3))),
        average_hard_faults_per_sec: average(capture.samples.map(sample => sample.hard_faults_per_sec)),
        average_other_app_cores: average(capture.samples.map(sample => sample.other_cores)),
        average_fivem_helper_cores: average(capture.samples.map(sample => sample.fivem_helper_cores)),
        busiest_other_programs_average_cores: busiestProgramsAcrossSamples(capture.samples),
      },
      samples: capture.samples,
      privacy_and_limits: [
        "Saved locally to Downloads; this profile is not uploaded by the app.",
        "The report excludes server addresses, local server keys, raw logs, file paths, and resource names.",
        "Other programs are listed by program file name only (for example chrome.exe), with the processor threads each used. FiveM's own helper programs are counted separately from other programs.",
        "The cache reading uses folder listings only. Cached assets can be from any server joined on this PC; client tools cannot read or change another owner's server scripts.",
        "FPS is included only when the user-enabled PresentMon counter measured the FiveM game process.",
      ],
    };
    const stamp = new Date(capture.startedAtMs).toISOString().replace(/[:.]/g, "-");
    const filename = `OptiGods-Performance-Recording-FiveM-Server-${stamp}.json`;
    try {
      const path = await savePerformanceRecording(filename, JSON.stringify(report, null, 2));
      setProfileUi({
        phase: "saved",
        startedAtMs: capture.startedAtMs,
        endsAtMs: capture.endsAtMs,
        serverName: capture.serverName,
      });
      notifyGameMode("success", "FiveM profile saved", `Saved locally to ${path}`);
    } catch (error) {
      setProfileUi(null);
      notifyGameMode("error", "FiveM profile could not be saved", String(error));
    }
  };

  const turnOn = async () => {
    setBusy("on");
    try {
      const next = await enableGamingMode();
      setStatus(next);
      seenErrorsRef.current = new Set(next.errors.map(item => `${item.at_ms}:${item.message}`));
      const fiveM = next.games.find(item => /^fivem/i.test(item.name));
      const game = fiveM ?? next.games[0];
      if (fiveM) {
        // The enable message below covers a verified FiveM; an unverified one is reported after a short wait.
        announced.fiveM = fiveM.priority_verified ? "verified" : "none";
        announced.fiveMPid = fiveM.pid;
        announced.fiveMFirstSeenAtMs = Date.now();
        announced.fiveMLastSeenAtMs = Date.now();
      }
      notifyGameMode(
        "success",
        fiveM ? "Gaming Mode enabled: FiveM was already open" : "Gaming Mode enabled",
        game
          ? `${game.name} is ${game.priority_verified ? "at High priority (verified)" : `at ${game.priority}`}. The boost applies to the open session without a restart and stays on after you close Opti Gods.`
          : `Scanning ${next.processes_scanned} processes for a game. It stays on after you close Opti Gods.`,
      );
    } catch (error) {
      notifyGameMode("error", "Gaming Mode did not turn on", String(error));
      void refresh();
    } finally {
      setBusy(null);
    }
  };

  const turnOff = async () => {
    setBusy("off");
    try {
      setStatus(await disableGamingMode());
      resetFiveMAnnouncements();
      notifyGameMode("success", "Gaming Mode turned off", "Game and background app priorities were restored.");
    } catch (error) {
      notifyGameMode("error", "Gaming Mode did not turn off cleanly", String(error));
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
  const serverNaming = resolveFiveMServerName({
    onServer: serverContext?.session_state === "server",
    title: serverContext?.server_name ?? null,
    connectionId: serverContext?.connection_id ?? null,
    savedNames: serverNames,
    connectionName: connectionServerName,
  });
  const detectedServerName = serverContext?.server_name ?? null;
  const currentServerName = serverNaming.name ?? "Name not shown by FiveM yet";
  const customServerName = serverNaming.source === "saved" || serverNaming.source === "connection" ? serverNaming.name : null;
  // What FiveM's window says, for the lines that explain why a name is kept per connection.
  const shownByFiveM = detectedServerName ? `only its default name ("${detectedServerName}")` : "no server name";
  // Earlier names as one-click picks, on a server that can only be named per connection.
  const namePicks = serverNaming.rename === "connection" && serverNaming.source !== "connection"
    ? serverNamePicks(recentServerNames, serverNames)
    : [];
  const applyServerName = (raw: string) => {
    const name = raw.trim().slice(0, 80);
    setEditingServerName(false);
    if (serverNaming.rename === "saved" && serverNaming.savedKey) {
      const next = { ...serverNames };
      if (name) next[serverNaming.savedKey] = name; else delete next[serverNaming.savedKey];
      setServerNames(next);
      try {
        localStorage.setItem(SERVER_NAMES_KEY, JSON.stringify(next));
        notifyGameMode(
          "success",
          name ? "Server name saved" : "Custom server name removed",
          name
            ? `"${name}" now shows on this PC whenever FiveM's window says "${detectedServerName ?? ""}".`
            : "Game Mode shows the name from the FiveM window again.",
        );
      } catch (error) {
        notifyGameMode("error", "Server name could not be saved", `${String(error)}. The name lasts only until you leave this page.`);
      }
      return;
    }
    const connection = serverContext?.connection_id;
    if (serverNaming.rename !== "connection" || !connection) {
      notifyGameMode(
        "error",
        "This server can't be named right now",
        `FiveM's window shows ${shownByFiveM} and FiveM's log does not show this connection, so the name could end up on another server. Nothing was saved.`,
      );
      return;
    }
    const storageError = storeConnectionServerName(name ? { connection, name } : null);
    if (name) {
      const recent = rememberServerName(recentServerNames, name);
      setRecentServerNames(recent);
      try { localStorage.setItem(RECENT_SERVER_NAMES_KEY, JSON.stringify(recent)); } catch { /* the picks then last until this page is left */ }
    }
    if (storageError) {
      notifyGameMode("error", "Server name could not be saved", `${storageError}. The name lasts only until you leave this page.`);
    } else if (name) {
      notifyGameMode(
        "success",
        "Server named for this connection",
        `"${name}" shows until FiveM connects again. It is not kept for other servers, because FiveM's window shows ${shownByFiveM}.`,
      );
    } else {
      notifyGameMode("success", "Custom server name removed", "Game Mode shows what the FiveM window says again.");
    }
  };
  const saveServerName = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    applyServerName(serverNameDraft);
  };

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

      {gameModeNotices.length > 0 && (
        <div className="relative mt-3 rounded-lg border border-white/10 bg-black/50 px-3 py-2" data-testid="gaming-mode-notices" aria-live="polite">
          <div className="mb-1 text-[9px] font-bold uppercase tracking-widest text-zinc-500">Recent Game Mode messages</div>
          <div className="grid gap-1.5">
            {gameModeNotices.slice(0, 3).map(notice => (
              <div key={notice.id} className="flex gap-2 text-[11px]">
                <span className={cn("shrink-0 font-mono", notice.kind === "error" ? "text-red-400" : notice.kind === "success" ? "text-emerald-400" : "text-zinc-500")}>
                  {new Date(notice.atMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}
                </span>
                <div className="min-w-0">
                  <span className={cn("font-semibold", notice.kind === "error" ? "text-red-200" : notice.kind === "success" ? "text-emerald-200" : "text-zinc-200")}>{notice.title}</span>
                  <span className="ml-1.5 break-words text-zinc-400">{notice.detail}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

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
            {player && frameCheck && (
              <div className="mt-2 rounded-lg border border-red-500/25 bg-black/50 px-3 py-2" data-testid="gaming-mode-fivem-profile">
                <div className="mb-2 rounded-md border border-white/5 bg-black/40 px-2.5 py-2" data-testid="gaming-mode-fivem-session">
                  <div className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">FiveM server</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    {editingServerName ? (
                      <form onSubmit={saveServerName} className="flex min-w-0 flex-1 items-center gap-1.5">
                        <input
                          value={serverNameDraft}
                          onChange={event => setServerNameDraft(event.target.value)}
                          maxLength={80}
                          autoFocus
                          aria-label="Your name for this FiveM server"
                          placeholder="Your name for this server (empty: use FiveM's name)"
                          data-testid="input-gaming-mode-server-name"
                          className="h-7 min-w-0 flex-1 rounded border border-white/10 bg-black/60 px-2 text-xs text-white outline-none focus:border-red-500/60"
                        />
                        <button type="submit" aria-label="Save server name" data-testid="button-gaming-mode-save-server-name" className="rounded p-1 text-emerald-400 hover:bg-emerald-500/10">
                          <Check className="h-4 w-4" />
                        </button>
                        <button type="button" aria-label="Cancel" data-testid="button-gaming-mode-cancel-server-name" onClick={() => setEditingServerName(false)} className="rounded p-1 text-zinc-500 hover:bg-white/5">
                          <X className="h-4 w-4" />
                        </button>
                      </form>
                    ) : (
                      <>
                        <span className="min-w-0 truncate text-sm font-bold text-white" data-testid="text-gaming-mode-server-name">
                          {!serverContext
                            ? "Reading FiveM's window…"
                            : serverContext.session_state === "server"
                              ? currentServerName
                              : serverContext.session_state === "connecting"
                                ? "Not on a server yet (connecting or main menu)"
                                : serverContext.session_state === "main_menu"
                                  ? "Main menu (not on a server)"
                                  : "FiveM's window was not found yet"}
                        </span>
                        {serverNaming.rename !== "unavailable" && (
                          <button
                            type="button"
                            aria-label="Rename FiveM server"
                            title={serverNaming.rename === "saved" ? "Give this server your own name (saved on this PC)" : "Give this server your own name (for this connection)"}
                            data-testid="button-gaming-mode-rename-server"
                            onClick={() => {
                              setServerNameDraft(customServerName ?? (serverNaming.rename === "saved" ? detectedServerName ?? "" : ""));
                              setEditingServerName(true);
                            }}
                            className="shrink-0 rounded p-1 text-zinc-500 hover:bg-white/5 hover:text-white"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  <div className="mt-1 text-[10px] text-zinc-500" data-testid="text-gaming-mode-server-source">
                    {serverContextError
                      ? `FiveM session could not be read: ${serverContextError}`
                      : !serverContext
                        ? "Checked every 5 seconds while this panel is on screen."
                        : serverContext.session_state === "connecting"
                          ? "FiveM started a new connection. The server shows here once FiveM's log confirms it."
                          : serverContext.session_state !== "server"
                            ? "Join a server and its name appears here within 5 seconds."
                            : serverNaming.source === "saved"
                              ? `Your saved name for servers whose FiveM window says "${detectedServerName ?? "?"}".`
                              : serverNaming.source === "connection"
                                ? `Your name for this connection only. FiveM's window shows ${shownByFiveM}, which can't tell servers apart, so the name is cleared when FiveM connects again.`
                                : serverNaming.rename === "saved"
                                  ? "Name read from the FiveM window. Use the pencil to give it your own name."
                                  : serverNaming.rename === "connection"
                                    ? `FiveM's window shows ${shownByFiveM}, so Opti Gods can't tell which server this is. Use the pencil to name it for this connection.`
                                    : `FiveM's window shows ${shownByFiveM} and FiveM's log does not show this connection, so a name can't be tied to this server.`}
                  </div>
                  {namePicks.length > 0 && !editingServerName && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid="gaming-mode-server-name-picks">
                      <span className="text-[10px] text-zinc-500">Earlier names:</span>
                      {namePicks.map((name, index) => (
                        <button
                          key={name}
                          type="button"
                          title={`Name this connection "${name}"`}
                          data-testid={`button-gaming-mode-server-name-pick-${index}`}
                          onClick={() => applyServerName(name)}
                          className="max-w-[12rem] truncate rounded border border-white/10 bg-black/50 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-200 hover:border-red-500/50 hover:text-white"
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="mb-2 rounded-md border border-white/5 bg-black/40 px-2.5 py-2" data-testid="gaming-mode-streaming-assets">
                  <div className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">Server assets cached on this PC</div>
                  {!serverContext ? (
                    <div className="mt-1 text-[10px] text-zinc-500">Measuring FiveM's cache folder…</div>
                  ) : !serverContext.cache_found ? (
                    <div className="mt-1 text-[10px] text-zinc-400">FiveM's server-asset cache was not found in the standard folder on this PC, so there is nothing to measure.</div>
                  ) : (
                    <>
                      <div className="mt-1 text-xs font-semibold text-white" data-testid="text-gaming-mode-cache-total">
                        {formatBytes(serverContext.cache_bytes)}{serverContext.cache_scan_truncated ? "+" : ""}
                        <span className="ml-1.5 font-normal text-zinc-400">· {serverContext.cache_files.toLocaleString()}{serverContext.cache_scan_truncated ? "+" : ""} files</span>
                      </div>
                      <div className="text-[10px] text-zinc-300" data-testid="text-gaming-mode-cache-added">
                        {serverContext.cache_added_bytes == null || serverContext.cache_watch_since_ms == null
                          ? serverContext.cache_scan_truncated
                            ? "The cache is too large to measure in one pass, so new downloads are not tracked."
                            : "New downloads are not tracked yet."
                          : serverContext.cache_added_bytes >= MIB
                            ? `${formatBytes(serverContext.cache_added_bytes)} of new server assets downloaded since ${clockTime(serverContext.cache_watch_since_ms)}`
                            : `No new server assets downloaded since ${clockTime(serverContext.cache_watch_since_ms)}`}
                      </div>
                      {serverContext.cached_streaming_assets > 0 && (
                        <div className="text-[10px] text-zinc-400">
                          Files that carry an asset file type: {serverContext.cached_textures} textures · {serverContext.cached_models} models · {serverContext.cached_maps} maps · {serverContext.cached_collision_files} collision · {serverContext.cached_audio_files} audio
                        </div>
                      )}
                      <div className="mt-0.5 text-[10px] text-zinc-500">
                        One cache for every server joined on this PC, measured once a minute from folder sizes only.
                        {serverContext.cached_streaming_assets === 0 && " None of these files carries an asset file type, so they cannot be split into textures, models and maps."}
                        {" "}It is not a list of what this server has loaded.
                      </div>
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[9px] font-bold uppercase tracking-widest text-red-400">FiveM server profile</div>
                    {profileUi?.phase === "recording" && (
                      <div className="mt-0.5 text-xs text-white">
                        Recording {Math.max(0, Math.ceil((profileUi.endsAtMs - now) / 1000))}s remaining
                        <span className="text-zinc-400"> · {profileUi.serverName || "server name not shown by FiveM"}</span>
                      </div>
                    )}
                    {profileUi?.phase === "checking" && <div className="mt-0.5 text-xs text-zinc-300">Checking the local FiveM session…</div>}
                    {profileUi?.phase === "saving" && <div className="mt-0.5 text-xs text-zinc-300">Saving the profile to Downloads…</div>}
                    {profileUi?.phase === "saved" && (
                      <div className="mt-0.5 text-xs text-emerald-300">
                        Profile saved{profileUi.serverName ? ` · ${profileUi.serverName}` : ""}
                      </div>
                    )}
                    {!profileUi && (
                      <div className="mt-0.5 text-[10px] text-zinc-400">
                        Captures 60 seconds of live readings and the cache totals above. No server address or raw log is saved.
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    data-testid="button-gaming-mode-fivem-profile"
                    disabled={profileUi?.phase === "checking" || profileUi?.phase === "recording" || profileUi?.phase === "saving"}
                    onClick={() => void startFiveMProfile()}
                    className="flex items-center gap-1.5 rounded-md border border-red-500/50 bg-red-600/90 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-white transition hover:bg-red-500 disabled:cursor-wait disabled:opacity-50"
                  >
                    <FileDown className="h-3 w-3" />
                    {profileUi?.phase === "checking"
                      ? "Checking…"
                      : profileUi?.phase === "recording"
                        ? "Recording…"
                        : profileUi?.phase === "saving"
                          ? "Saving…"
                          : profileUi?.phase === "saved"
                            ? "Capture again"
                            : "Capture 60 seconds"}
                  </button>
                </div>
                {(profileUi?.phase === "recording" || profileUi?.phase === "saved") && (
                  <div className="mt-1 text-[10px] text-zinc-500">
                    {profileUi.phase === "recording"
                      ? "Stay in the same server and keep Opti Gods visible; the profile saves locally when the capture ends."
                      : "The cache totals cover every server joined on this PC, not only this one. This file is not uploaded."}
                  </div>
                )}
              </div>
            )}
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
