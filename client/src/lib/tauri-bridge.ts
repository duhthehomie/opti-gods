// Tauri ↔ React bridge.
//
// The exact same React bundle ships as both the public web app and the
// native Opti Gods installer. We avoid forking the codebase by routing every
// "OS-level" action (apply tweak, scan hardware, Discord OAuth, restore
// point, etc.) through this module. When running inside Tauri we call into
// Rust via invoke(); when running in the browser we fall back to the
// existing flows (download .ps1, fetch /api/auth/discord/…).
//
// Detection uses the global `__TAURI_INTERNALS__` that Tauri 2 injects on
// boot. We deliberately do NOT statically import @tauri-apps/api so that
// `npm run build` for the web bundle doesn't try to resolve it.
import { PRO_SESSION_KEY, getPersistentDeviceId } from "@/lib/queryClient";
import { SERVER_UNDO_TWEAK_ID_SET } from "@shared/native-tweak-ids";

export interface NativeTweakResult {
  ok: boolean;
  id: string;
  message: string;
  undo_token: string | null;
  requires_reboot: boolean;
  via_powershell: boolean;
  /** Stable classification for a failed native enable. */
  error_kind?: "restore" | "auth" | "allowance" | "compatibility" | "execution";
  /** Native stage that produced the failure. */
  error_stage?: "restore" | "authorization" | "execution" | "result";
}

export interface NativeHardwareScan {
  cpu: string;
  gpu: string;
  vram_mb: number | null;
  ram_gb: number | null;
  ram_mhz: number | null;
  motherboard: string | null;
  chassis: string | null;
  cooling_type: string | null;
  fan_count: number | null;
  cpu_temp_c: number | null;
  refresh_hz: number | null;
  monitors?: { name: string; current_hz: number | null; max_hz: number | null }[];
  nic_vendor: string | null;
  network_ssid: string | null;
  network_band: string | null;
  anticheats: string[];
  system_model?: string | null;
  os_name?: string | null;
  os_build?: number | null;
  cpu_cores?: number | null;
  cpu_threads?: number | null;
  /** Core layout by kind, counted by Windows. Missing when Windows did not report it. */
  cpu_performance_cores?: number | null;
  cpu_performance_threads?: number | null;
  cpu_efficiency_cores?: number | null;
  cpu_efficiency_threads?: number | null;
  is_laptop?: boolean | null;
}

export interface NativeRestorePoint {
  sequence_number: number;
  label: string;
  created_at: string;
}

export interface NativeStartupRestoreResult {
  ok: boolean;
  status: "verified" | "protection_unavailable" | "verification_failed" | "creation_failed" | "unsupported" | string;
  repair_attempted: boolean;
  restore_point: NativeRestorePoint | null;
  message: string;
  recovery: string;
}

export interface NativeDiscordSession {
  user_id: string;
  username: string;
  expires_at_unix: number;
  /** nativeToken from the server — store in localStorage as X-Native-Auth */
  native_token: string;
}

export interface NativeEnvInfo {
  native: boolean;
  platform: string;
  app_version: string;
  is_admin: boolean;
}

// ─── environment detection ──────────────────────────────────────────────────

export function isNative(): boolean {
  if (typeof window === "undefined") return false;
  // Tauri 2 exposes __TAURI_INTERNALS__; Tauri 1 exposed __TAURI__.
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isNative()) {
    throw new Error(`Tauri invoke('${cmd}') called outside the native shell.`);
  }
  // Tauri 2 injects __TAURI_INTERNALS__.invoke directly on window — using it
  // avoids needing @tauri-apps/api as an npm dependency in the web bundle.
  const w = window as unknown as {
    __TAURI_INTERNALS__?: { invoke: <R>(c: string, a?: unknown) => Promise<R> };
  };
  const internals = w.__TAURI_INTERNALS__;
  if (!internals?.invoke) {
    throw new Error("Tauri internals not available — is this the native shell?");
  }
  return internals.invoke<T>(cmd, args);
}

// ─── splash / boot ──────────────────────────────────────────────────────────

export async function finishSplash(): Promise<void> {
  if (!isNative()) return;
  try { await invoke<void>("finish_splash"); } catch { /* noop */ }
}

/**
 * Show the main window.
 *
 * The window starts with visible:false in tauri.conf.json so that the
 * WebView2 initialisation freeze (which blocks the Win32 message pump for
 * 2-5 s on some machines) happens invisibly.  We call this as the very
 * first thing in native-bootstrap.ts — by the time JS executes, WebView2
 * is already fully initialised and the window appears instantly responsive.
 */
export async function showMainWindow(): Promise<void> {
  if (!isNative()) return;
  // Use the custom `finish_splash` Rust command — it's registered directly in
  // the invoke_handler so there's no plugin namespace uncertainty. It calls
  // window.show() + set_focus() straight from Rust and is guaranteed to work.
  try {
    await invoke<void>("finish_splash");
  } catch (err) {
    console.warn("[native] showMainWindow via finish_splash failed", err);
  }
}

export async function envInfo(): Promise<NativeEnvInfo> {
  if (!isNative()) {
    return { native: false, platform: "web", app_version: "web", is_admin: false };
  }
  return invoke<NativeEnvInfo>("env_info");
}

// ─── tweak engine ───────────────────────────────────────────────────────────

// SECURITY: The renderer can no longer pass a PowerShell snippet — the
// trusted ID→script map lives entirely in Rust (`trusted_ps_snippet`).
// Anything not in the native registry or that map returns an explicit
// "unknown tweak id" error.
export async function applyTweak(id: string, ticket?: string | null, nativeAuth?: string | null): Promise<NativeTweakResult> {
  if (!isNative()) {
    return webFallbackTweak(id, "apply");
  }
  return invoke<NativeTweakResult>("apply_tweak", { args: { id, ticket: ticket ?? null, native_auth: nativeAuth ?? null } });
}

export async function openMsiUtility(ticket: string, nativeAuth: string): Promise<string> {
  return invoke<string>("open_msi_utility", { args: { ticket, native_auth: nativeAuth } });
}

export async function importNvidiaPreset(ticket: string, nativeAuth: string, controlStep?: "preview" | "physx"): Promise<string> {
  return invoke<string>("import_nvidia_preset", { args: { ticket, native_auth: nativeAuth, control_step: controlStep ?? null } });
}

export async function runTrustedScriptTweak(
  id: string,
  nativeAuth: string | null,
  proSession: string | null,
  deviceId: string | null,
): Promise<string> {
  if (!isNative()) throw new Error("Script-only tweaks can run only in the Windows app.");
  return invoke<string>("run_script_tweak", {
    args: {
      id,
      native_auth: nativeAuth,
      pro_session: proSession,
      device_id: deviceId,
    },
  });
}

export async function resetNvidiaPresetImportCancel(): Promise<void> {
  if (!isNative()) return;
  await invoke<void>("reset_nvidia_preset_import_cancel");
}

export async function cancelNvidiaPresetImport(): Promise<void> {
  if (!isNative()) return;
  await invoke<void>("cancel_nvidia_preset_import");
}

export async function isNvidiaControlPanelInstalled(): Promise<boolean> {
  if (!isNative()) return false;
  return invoke<boolean>("is_nvidia_control_panel_installed");
}

export async function undoTweak(
  id: string,
  undoToken?: string | null,
): Promise<NativeTweakResult> {
  if (!isNative()) {
    return webFallbackTweak(id, "undo");
  }
  if (SERVER_UNDO_TWEAK_ID_SET.has(id)) {
    // Free-allowance extras are reversed by a reviewed command from the server.
    const nativeAuth = await getNativeAuthToken();
    let proSession: string | null = null;
    let deviceId: string | null = null;
    try {
      proSession = localStorage.getItem(PRO_SESSION_KEY);
      deviceId = getPersistentDeviceId();
    } catch { /* storage unavailable */ }
    const credential = nativeAuth || (proSession ? `pro:${proSession}` : null) || (deviceId ? `device:${deviceId}` : null);
    return invoke<NativeTweakResult>("undo_server_tweak", {
      args: { id, native_auth: credential },
    });
  }
  return invoke<NativeTweakResult>("undo_tweak", {
    args: { id, undo_token: undoToken ?? null },
  });
}

let appliedDetectionRequest: Promise<Record<string, boolean>> | null = null;
export type RegistryReadQuery = { hive: "HKLM" | "HKCU"; path: string; name: string };
export type RegistryReadResult = { kind: "dword" | "qword" | "sz" | "other" | "missing" | "error"; value: number | string | null };

/** Read-only registry readback for the admin recorder's tweak audit. */
export async function readRegistryValues(queries: RegistryReadQuery[]): Promise<RegistryReadResult[]> {
  if (!isNative()) throw new Error("Registry reads need the Windows app.");
  return invoke<RegistryReadResult[]>("read_registry_values", { queries });
}

export async function detectAppliedTweaks(): Promise<Record<string, boolean>> {
  if (!isNative()) return {};
  if (!appliedDetectionRequest) {
    appliedDetectionRequest = invoke<Record<string, boolean>>("detect_applied_tweaks")
      .then(result => {
        if (result.NvidiaControlPanelSettings === false) {
          try {
            localStorage.removeItem("optigods-nvidia-preset-requeue-v5.2.72");
            localStorage.removeItem("optigods-nvidia-ui-v5.2.66-NvidiaPreviewPerformance");
            localStorage.removeItem("optigods-nvidia-ui-v5.2.66-NvidiaPhysxGpu");
          } catch {}
        } else if (result.NvidiaControlPanelSettings === true) {
          // The native check proved the receipt, all global settings and 85%
          // vibrance on every NVIDIA monitor. Restore the saved "verified" flag
          // that an older false Missing (or an update) cleared.
          try { localStorage.setItem("optigods-nvidia-preset-requeue-v5.2.72", "verified"); } catch {}
        }
        if (typeof result.__DefenderAvailable === "boolean") {
          try { localStorage.setItem("optigods-defender-capability", result.__DefenderAvailable ? "available" : "unavailable"); } catch {}
        }
        const { __DefenderAvailable: _capability, ...tweaks } = result;
        return tweaks;
      })
      .finally(() => { appliedDetectionRequest = null; });
  }
  return appliedDetectionRequest;
}

export async function getRecordedAppliedTweaks(): Promise<Record<string, number>> {
  if (!isNative()) return {};
  return invoke<Record<string, number>>("get_recorded_applied_tweaks");
}

export interface NativePowerPlan { guid: string; name: string; active: boolean; }
export async function listPowerPlans(): Promise<NativePowerPlan[]> {
  if (!isNative()) return [];
  return invoke<NativePowerPlan[]>("list_power_plans");
}
export async function setPowerPlan(guid: string): Promise<void> {
  if (!isNative()) throw new Error("Power plans are available in the Windows app.");
  await invoke<void>("set_power_plan", { guid });
}

// On the web, "apply" really means "queue the tweak into the PowerShell
// script the user will download" — the existing flow on the dashboard
// already handles that, so this stub just confirms the queue add.
function webFallbackTweak(id: string, kind: "apply" | "undo"): NativeTweakResult {
  return {
    ok: true,
    id,
    message: `Queued ${kind} for the next .ps1 download (web mode).`,
    undo_token: null,
    requires_reboot: false,
    via_powershell: true,
  };
}

// ─── hardware scan ──────────────────────────────────────────────────────────

export async function scanHardware(): Promise<NativeHardwareScan | null> {
  if (!isNative()) return null;
  return invoke<NativeHardwareScan>("scan_hardware");
}

export interface NativeLivePerformance {
  cpu_sensor_status?: string | null;
  cpu_sensor_name?: string | null;
  fan_headers_spinning?: number | null;
  live: boolean;
  cpu_load_pct?: number | null;
  gpu_load_pct?: number | null;
  ram_total_gb?: number | null;
  ram_free_gb?: number | null;
  ram_used_pct?: number | null;
  cpu_temp_c?: number | null;
  gpu_temp_c?: number | null;
  board_temp_c?: number | null;
  running_processes_count?: number | null;
  visible_apps_count?: number | null;
  fivem_running?: boolean;
  game_running?: boolean;
  game_id?: string | null;
  game_label?: string | null;
  game_process?: string | null;
  game_processes?: string[];
  server_target?: string | null;
  process_names_text?: string | null;
  visible_app_names_text?: string | null;
  game_processes_text?: string | null;
  game_pid?: number | null;
  /** "server" | "main_menu" from current-session CitizenFX log events only. */
  fivem_session_state?: string | null;
  server_evidence?: string | null;
  /** Partial telemetry failures; show them instead of zeros. */
  telemetry_error?: string | null;
  sampled_at_ms?: number | null;
  os_caption?: string | null;
  os_version?: string | null;
  os_build?: string | null;
  /** Presented FPS from explicit PresentMon capture; null when not measured. */
  fps?: number | null;
  frame_time_ms?: number | null;
  fps_status?: string | null;
  fps_source?: string | null;
  /** known_game | library_path | gpu_usage */
  game_detection?: string | null;
  game_window_title?: string | null;
  server_title?: string | null;
  game_icon_png_base64?: string | null;
}

export async function readLivePerformance(temperaturesOnly = false): Promise<NativeLivePerformance | null> {
  if (!isNative()) return null;
  return invoke<NativeLivePerformance>("read_live_performance", { temperaturesOnly });
}

export async function prepareCpuMonitoring(): Promise<string> {
  if (!isNative()) throw new Error("CPU sensor setup requires the Windows app.");
  return invoke<string>("prepare_cpu_monitoring");
}

export interface NativeFpsCaptureStatus {
  active: boolean;
  source: string | null;
  error: string | null;
  started_at_ms: number | null;
  game_pid: number | null;
  fps: number | null;
  frame_time_ms: number | null;
  /** capture_off | no_game | no_recent_frames | measured | capture_stopped | windows_only */
  fps_status: string;
  /** Frames PresentMon has seen from any app since capture started. */
  frames_seen?: number;
  frame_column_missing?: boolean;
  /** PresentMon is already on this PC, so starting needs no download. */
  tool_ready?: boolean;
}

export interface NativeRecordingStatus {
  active: boolean;
  phase: "before" | "after" | null;
  started_at_ms: number | null;
  sample_count: number;
  error_count: number;
  interval_ms: number;
  latest: NativeLivePerformance | null;
  latest_error: string | null;
}

export interface NativeRecordingResult {
  phase: "before" | "after";
  started_at_ms: number;
  ended_at_ms: number;
  interval_ms: number;
  samples: NativeLivePerformance[];
  errors: { at_ms: number; message: string }[];
  truncated: boolean;
  /** Missing on older app builds; null when the FPS counter was off or too few game frames were counted. */
  frame_summary?: NativeRecordingFrameSummary | null;
}

/** Counted from every game frame PresentMon reported during one recording. */
export interface NativeRecordingFrameSummary {
  frames: number;
  seconds: number;
  /** Frames divided by the time they took. */
  average_fps: number;
  /** FPS at the 99th-percentile frame time: 1 frame in 100 was slower. */
  low_1pct_fps: number;
  p99_frame_ms: number;
  /** Standard deviation of frame time in ms; lower means more even pacing. */
  frame_time_stdev_ms: number;
  /** Share of frames that took more than twice the average frame time. */
  slow_frame_pct: number;
}

export interface FirmwareRestartInfo {
  /** UEFI firmware: Windows can restart straight into BIOS setup. */
  supported: boolean;
  firmware: string;
}

export async function firmwareRestartInfo(): Promise<FirmwareRestartInfo | null> {
  if (!isNative()) return null;
  return invoke<FirmwareRestartInfo>("firmware_restart_info");
}

/** Restarts into BIOS/UEFI setup after a 10 second Windows countdown. */
export async function restartToBios(): Promise<string> {
  if (!isNative()) throw new Error("Restarting into BIOS requires the Windows app.");
  return invoke<string>("restart_to_bios");
}

export async function cancelRestartToBios(): Promise<string> {
  if (!isNative()) throw new Error("Restarting into BIOS requires the Windows app.");
  return invoke<string>("cancel_restart_to_bios");
}

/** Downloads the pinned official PresentMon on first use; the UI must ask first. */
/** `gamePid`: the game to measure when the caller knows it (Gaming Mode's game). */
export async function startFpsCapture(gamePid?: number | null): Promise<NativeFpsCaptureStatus> {
  if (!isNative()) throw new Error("FPS capture requires the Windows app.");
  return invoke<NativeFpsCaptureStatus>("start_fps_capture", { gamePid: gamePid ?? null });
}

export async function stopFpsCapture(): Promise<void> {
  if (!isNative()) return;
  await invoke<void>("stop_fps_capture");
}

export async function readFpsCapture(gamePid?: number | null): Promise<NativeFpsCaptureStatus | null> {
  if (!isNative()) return null;
  return invoke<NativeFpsCaptureStatus>("read_fps_capture", { gamePid: gamePid ?? null });
}

export interface WebviewPresents { active: boolean; presented: number | null; displayed: number | null; mode: string | null; tearing: boolean | null; chains: number }

/** GTA 6 screen check: frames the WebView2 browser hands to Windows (needs a running FPS capture). */
export async function readWebviewPresents(): Promise<WebviewPresents | null> {
  if (!isNative()) return null;
  return invoke<WebviewPresents>("read_webview_presents");
}

/** Native 1-second live monitor; keeps sampling while a game has focus. */
export async function startLiveMonitor(): Promise<void> {
  if (!isNative()) return;
  await invoke("start_live_monitor");
}

export async function stopLiveMonitor(): Promise<void> {
  if (!isNative()) return;
  await invoke("stop_live_monitor");
}

/** Latest live-monitor reading. Cheap: no Windows queries run on this call. */
export async function readLiveMonitor(): Promise<NativeLivePerformance | null> {
  if (!isNative()) return null;
  return invoke<NativeLivePerformance | null>("read_live_monitor");
}

export interface NativeGamingModeGame {
  name: string;
  pid: number;
  priority: string;
  priority_verified: boolean;
  power_throttling_off: boolean;
  detected_by: string;
  boosted_at_ms: number;
}

export interface NativeGamingModeStatus {
  /** Discord in a voice call while a game runs. null: unknown or Discord closed. */
  discord_call?: boolean | null;
  /** Windows audio engine raised to Above Normal for a Discord call (confirmed by Windows). */
  call_audio_raised?: boolean;
  enabled: boolean;
  agent_running: boolean;
  agent_pid: number;
  agent_version: string;
  started_at_ms: number;
  heartbeat_ms: number;
  state: "scanning" | "boosting" | "stopped" | "";
  scans: number;
  processes_scanned: number;
  games: NativeGamingModeGame[];
  lowered: string[];
  errors: Array<{ at_ms: number; message: string }>;
  music?: Array<{ app: string; state: "playing" | "paused" | "unknown"; processes: number; source?: "media_controls" | "audio_activity" | "" }>;
  efficiency_mode?: number;
  /** Every background app seen while a game runs and what was done to it. */
  apps?: Array<{ app: string; processes: number; lowered: number; efficiency: number; already_low: number; note: string; tabs?: number }>;
  /** FiveM frame check: only while FiveM's game process runs. */
  fivem?: NativeGamingModeFivem | null;
}

/** What Gaming Mode measured and did for the running FiveM game (Windows readings, about the last 10 s). */
export interface NativeGamingModeFivem {
  pid: number;
  samples: number;
  ram_total_bytes: number;
  ram_free_bytes: number;
  game_ram_bytes: number;
  /** Busiest game thread, percent of one processor core. */
  busiest_thread_pct: number | null;
  /** All game threads together, in processor cores. */
  game_cores: number | null;
  hard_faults_per_sec: number | null;
  /** Every other program together, in processor cores. */
  other_cores: number | null;
  /** The busiest other programs as text: "chrome.exe (2.1), dwm.exe (0.4)". */
  other_top: string;
  /** The same list as values, busiest first. Missing from agents older than 5.2.211. */
  other_programs?: { name: string; cores: number }[];
  /** FiveM's own helper programs (launcher, in-game browser), in processor cores. */
  fivem_helper_cores?: number | null;
  logical_processors: number;
  /** RAM relief runs when free RAM drops under this. */
  relief_below_bytes: number;
  relief_runs: number;
  relief_moved_mb: number;
  relief_last_moved_mb: number;
  relief_last_ms: number;
  /** Processor has fast and efficiency cores. */
  hybrid: boolean;
  fast_threads: number;
  efficiency_threads: number;
  /** Background processes kept on the efficiency cores. */
  steered: number;
  gpu_load_pct: number | null;
  health: "measuring" | "good" | "ram_tight" | "ram_paging" | "cpu_busy" | "";
  headline: string;
  detail: string;
  /** What is at its limit right now; empty when nothing is. */
  limit: string;
}

export interface NativeFiveMSessionContext {
  /**
   * "connecting": FiveM started a new connection that the server has not
   * confirmed (it can also have been cancelled). FiveM keeps the last server's
   * name in its window title, so the log decides when it has connection lines.
   */
  session_state: "server" | "connecting" | "main_menu" | "unknown" | string;
  /** Name from the FiveM game window title (whatever the server owner configured). */
  server_name: string | null;
  /**
   * Identity of the connection FiveM is on, from its log. It changes with
   * every new connection and does not say which server it is. null when the
   * log shows no confirmed connection. Never written to reports.
   */
  connection_id: string | null;
  identified_by: "log" | "window_title" | "" | string;
  /** FiveM's server-asset cache: shared by every server joined on this PC. */
  cache_found: boolean;
  cache_files: number;
  cache_bytes: number;
  /** The scan hit its limit, so the totals are a minimum. */
  cache_scan_truncated: boolean;
  /** When the totals were measured; they refresh at most once a minute. */
  cache_scanned_at_ms: number;
  /** Cached files that still carry a GTA asset file type (often none). */
  cached_streaming_assets: number;
  cached_streaming_asset_bytes: number;
  cached_textures: number;
  cached_models: number;
  cached_maps: number;
  cached_collision_files: number;
  cached_audio_files: number;
  /** Growth since Opti Gods first measured the cache for this FiveM game process. */
  cache_added_files: number | null;
  cache_added_bytes: number | null;
  cache_watch_since_ms: number | null;
}

export async function readFiveMSessionContext(): Promise<NativeFiveMSessionContext> {
  if (!isNative()) throw new Error("FiveM session profiling requires the Windows app.");
  return invoke<NativeFiveMSessionContext>("read_fivem_session_context");
}

export interface NativeNowPlayingSession {
  app: string;
  exe: string | null;
  title: string;
  artist: string;
  album: string;
  status: "playing" | "paused" | "stopped" | "changing" | "opened" | "closed";
  /** data: URL of the cover art, or an https catalog cover when the player has none. */
  cover: string | null;
  /** Windows media session id, used for play/pause and skip. */
  source_id: string;
}

export interface NativeNowPlaying {
  sessions: NativeNowPlayingSession[];
  updated_ms: number;
  error: string | null;
  /** Discord is using the microphone (in a voice call). null: unknown. */
  discord_call: boolean | null;
  /** Twitch, Kick or YouTube tabs: the showing tab, or any tab playing sound. */
  videos?: NativeVideoWatch[];
  /** Browser tabs playing music (SoundCloud, Spotify web, …), tabbed in or out. */
  music_tabs?: NativeMusicTab[];
  /** OBS Studio or Streamlabs is live (read from its own log). null: not live. */
  live?: NativeLiveStream | null;
}

export interface NativeVideoWatch {
  site: "Twitch" | "Kick" | "YouTube" | string;
  /** Lowercase browser exe, e.g. brave.exe. */
  exe: string;
  /** Channel (Twitch/Kick) or video title (YouTube). */
  channel: string;
  /** The tab is the one showing in its browser window ("tabbed in"). Missing on older builds. */
  active?: boolean;
  /** The browser marks the tab as playing sound (Chromium browsers only). */
  audible?: boolean;
}

export interface NativeMusicTab {
  /** "SoundCloud", "Spotify", … or "" when the tab title does not name the site. */
  site: string;
  /** Lowercase browser exe, e.g. brave.exe. */
  exe: string;
  /** Track as the tab shows it, e.g. "song by artist". */
  title: string;
  /** The tab is the one showing in its browser window ("tabbed in"). */
  active: boolean;
}

export interface NativeLiveStream {
  app: "OBS Studio" | "Streamlabs" | string;
  /** "Twitch" | "Kick" | "YouTube" | "" when the stream URL is not recognised. */
  platform: string;
}

/** Play/pause, next or previous on one player. Throws the real Windows error. */
export async function mediaControl(sourceId: string, action: "toggle" | "next" | "previous"): Promise<void> {
  if (!isNative()) return;
  await invoke<void>("media_control", { sourceId, action });
}

/** What Windows media controls report (Spotify, SoundCloud, browser players). Cheap to poll. */
export async function readNowPlaying(): Promise<NativeNowPlaying | null> {
  if (!isNative()) return null;
  return invoke<NativeNowPlaying>("read_now_playing");
}

export async function playNativeSuccessSound(): Promise<void> {
  if (!isNative()) return;
  await invoke<void>("play_success_sound");
}

export async function gamingModeStatus(): Promise<NativeGamingModeStatus | null> {
  if (!isNative()) return null;
  return invoke<NativeGamingModeStatus>("gaming_mode_status");
}

/** The app in front right now (what the user is tabbed into). pid 0: none for a moment. */
export interface NativeForegroundApp { pid: number; exe: string }

export async function readForegroundApp(): Promise<NativeForegroundApp | null> {
  if (!isNative()) return null;
  return invoke<NativeForegroundApp>("foreground_app");
}

export async function enableGamingMode(): Promise<NativeGamingModeStatus> {
  if (!isNative()) throw new Error("Gaming Mode requires the Windows app.");
  return invoke<NativeGamingModeStatus>("enable_gaming_mode");
}

export async function disableGamingMode(): Promise<NativeGamingModeStatus> {
  if (!isNative()) throw new Error("Gaming Mode requires the Windows app.");
  return invoke<NativeGamingModeStatus>("disable_gaming_mode");
}

export async function startPerformanceCapture(phase: "before" | "after"): Promise<NativeRecordingStatus> {
  if (!isNative()) throw new Error("Performance recording requires the Windows app.");
  return invoke<NativeRecordingStatus>("start_performance_capture", { phase });
}

export async function stopPerformanceCapture(): Promise<NativeRecordingResult> {
  if (!isNative()) throw new Error("Performance recording requires the Windows app.");
  return invoke<NativeRecordingResult>("stop_performance_capture");
}

export async function performanceCaptureStatus(): Promise<NativeRecordingStatus | null> {
  if (!isNative()) return null;
  return invoke<NativeRecordingStatus>("performance_capture_status");
}

export async function savePerformanceRecording(filename: string, content: string): Promise<string> {
  if (!isNative()) throw new Error("Performance recording saving is available in the Windows app.");
  return invoke<string>("save_performance_recording", { args: { filename, content } });
}

// ─── system restore ─────────────────────────────────────────────────────────

export async function createRestorePoint(label: string): Promise<NativeRestorePoint | null> {
  if (!isNative()) return null;
  return invoke<NativeRestorePoint>("create_restore_point", { label });
}

/** Run the launch safety check. Failure is structured, not swallowed. */
export async function startupRestoreCheckpoint(): Promise<NativeStartupRestoreResult> {
  if (!isNative()) {
    return {
      ok: false,
      status: "unsupported",
      repair_attempted: false,
      restore_point: null,
      message: "System Restore points are available only in the Windows desktop app.",
      recovery: "Open Opti Gods on Windows to enable native tweaks safely.",
    };
  }
  return invoke<NativeStartupRestoreResult>("startup_restore_checkpoint");
}

export async function listRestorePoints(): Promise<NativeRestorePoint[]> {
  if (!isNative()) return [];
  return invoke<NativeRestorePoint[]>("list_restore_points");
}

export async function restoreToPoint(sequenceNumber: number): Promise<void> {
  if (!isNative()) return;
  // Tauri v2 auto-converts camelCase JS keys → snake_case Rust params.
  // Rust signature: `fn restore_to_point(sequence_number: i64)` — pass camelCase.
  await invoke<void>("restore_to_point", { sequenceNumber });
}

// ─── process lasso ──────────────────────────────────────────────────────────

export async function startProBalance(): Promise<void> {
  if (!isNative()) return;
  await invoke<void>("start_pro_balance");
}

export async function stopProBalance(): Promise<void> {
  if (!isNative()) return;
  await invoke<void>("stop_pro_balance");
}

export interface ProBalanceStatus {
  active: boolean;
  current_game: string | null;
  processes_throttled: number;
}

export async function proBalanceStatus(): Promise<ProBalanceStatus> {
  if (!isNative()) {
    return { active: false, current_game: null, processes_throttled: 0 };
  }
  return invoke<ProBalanceStatus>("pro_balance_status");
}

// ─── Discord OAuth ──────────────────────────────────────────────────────────

// JS-side guard: prevents a second discordLogin call while one is pending.
// The Rust side has a matching AtomicBool guard as a belt-and-suspenders.
let _discordLoginPending: Promise<NativeDiscordSession> | null = null;

export async function discordLogin(clientId: string): Promise<NativeDiscordSession> {
  if (!isNative()) {
    // Web flow — let the existing /api/auth/discord page handle it.
    window.location.href = "/api/auth/discord/start";
    return new Promise(() => { /* navigation */ });
  }
  // A second click (or a second screen) joins the login already in flight
  // instead of failing with "already in progress".
  if (_discordLoginPending) return _discordLoginPending;
  // Tauri v2 serialises command args as camelCase — pass clientId directly.
  // The exchange endpoint is pinned in Rust so a compromised renderer can't
  // redirect the OAuth code to another host.
  const pending = invoke<NativeDiscordSession>("discord_login", { clientId });
  _discordLoginPending = pending;
  const clear = () => { if (_discordLoginPending === pending) _discordLoginPending = null; };
  pending.then(clear, clear);
  return pending;
}

// Opens the user's Downloads folder in Windows Explorer (native only).
export async function openDownloadsFolder(): Promise<void> {
  if (!isNative()) return;
  try {
    await invoke<void>("open_downloads");
  } catch {
    // Silently fail — user can find their Downloads folder manually
  }
}

export async function saveDiagnosticLog(filename: string, content: string): Promise<string> {
  if (!isNative()) throw new Error("Diagnostic log saving is available in the Windows app.");
  return invoke<string>("save_diagnostic_log", { args: { filename, content } });
}

export async function repairNvidiaControlPanel(): Promise<string> {
  if (!isNative()) throw new Error("NVIDIA Control Panel repair is available in the Windows app.");
  return invoke<string>("repair_nvidia_control_panel");
}

export interface NativeActionResult {
  ok: boolean;
  message: string;
  requires_reboot: boolean;
}

export async function runNativeFix(id: string): Promise<NativeActionResult> {
  if (!isNative()) throw new Error("Recovery fixes are available in the Windows app.");
  return invoke<NativeActionResult>("run_fix", { args: { id } });
}

export async function getWindowsProcessCount(): Promise<number> {
  if (!isNative()) throw new Error("Live process counts require the Windows app.");
  return invoke<number>("get_windows_process_count");
}

export async function runNativeRestore(categories: string[]): Promise<NativeActionResult> {
  if (!isNative()) throw new Error("System restore actions are available in the Windows app.");
  return invoke<NativeActionResult>("run_restore_categories", { args: { categories } });
}

export async function openFivemFolder(): Promise<void> {
  if (!isNative()) throw new Error("Open FiveM Folder is available in the Windows app.");
  await invoke<void>("open_fivem_folder");
}

export interface NativeFivemReshadeStatus {
  fivem_found: boolean;
  plugins_dir: string;
  installed: boolean;
  version: string;
  /** A ReShade (or other dxgi.dll) that Opti Gods did not install. It is backed up on install. */
  other_reshade: boolean;
  fivem_running: boolean;
}

export interface FivemReshadeOptions {
  show_logo: boolean;
  show_ad: boolean;
  ad_position: "bottom-center" | "top-center" | "bottom-left" | "bottom-right";
}

/** One-click Opti Gods ReShade for FiveM. Throws the real Windows error. */
export async function fivemReshadeStatus(): Promise<NativeFivemReshadeStatus> {
  if (!isNative()) throw new Error("ReShade for FiveM is available in the Windows app.");
  return invoke<NativeFivemReshadeStatus>("fivem_reshade_status");
}

export async function fivemReshadeInstall(options: FivemReshadeOptions): Promise<NativeFivemReshadeStatus> {
  if (!isNative()) throw new Error("ReShade for FiveM is available in the Windows app.");
  return invoke<NativeFivemReshadeStatus>("fivem_reshade_install", { options });
}

export async function fivemReshadeRemove(): Promise<NativeFivemReshadeStatus> {
  if (!isNative()) throw new Error("ReShade for FiveM is available in the Windows app.");
  return invoke<NativeFivemReshadeStatus>("fivem_reshade_remove");
}

export interface NativeFivemPackResult {
  ok: boolean;
  install_id: string;
  message: string;
  installed_files: string[];
}

export interface NativeFivemPackFile {
  path: string;
  content: string;
}

export async function saveFivemPackZip(packName: string, zipBytes: Uint8Array): Promise<string> {
  if (!isNative()) throw new Error("Saving a FiveM graphics ZIP is available in the Windows app.");
  return invoke<string>("save_fivem_pack_zip", {
    args: { pack_name: packName, zip_bytes: Array.from(zipBytes) },
  });
}

export async function installFivemPack(
  packName: string,
  files: NativeFivemPackFile[],
): Promise<NativeFivemPackResult> {
  if (!isNative()) throw new Error("One-click FiveM installation is available in the Windows app.");
  return invoke<NativeFivemPackResult>("install_fivem_pack", {
    args: { pack_name: packName, files },
  });
}

export async function uninstallFivemPack(): Promise<NativeFivemPackResult> {
  if (!isNative()) throw new Error("FiveM pack rollback is available in the Windows app.");
  return invoke<NativeFivemPackResult>("uninstall_fivem_pack");
}

export async function discordLogout(): Promise<void> {
  if (!isNative()) {
    window.location.href = "/api/auth/discord/logout";
    return;
  }
  await invoke<void>("discord_logout");
}

export async function discordCachedToken(): Promise<NativeDiscordSession | null> {
  if (!isNative()) return null;
  return invoke<NativeDiscordSession | null>("discord_cached_token");
}

/**
 * Return the native bearer token that should accompany server-authorized
 * Windows actions. LocalStorage is the fast path; the keyring is the source
 * of truth after a cold desktop start.
 */
export async function getNativeAuthToken(): Promise<string | null> {
  try {
    const stored = localStorage.getItem("optigods_native_auth_token");
    if (stored) return stored;
  } catch { /* localStorage may be unavailable */ }
  if (!isNative()) return null;
  const session = await discordCachedToken().catch(() => null);
  if (!session?.native_token) return null;
  try { localStorage.setItem("optigods_native_auth_token", session.native_token); } catch { /* best effort */ }
  return session.native_token;
}

// ─── updater ────────────────────────────────────────────────────────────────

export interface UpdateInfo {
  available: boolean;
  current_version: string;
  latest_version: string | null;
  notes: string | null;
  error: string | null;
  /** Signed release: the app can download and install it itself. */
  auto_install?: boolean;
}

export async function checkForUpdate(): Promise<UpdateInfo | null> {
  if (!isNative()) return null;
  return invoke<UpdateInfo>("check_for_update");
}

export async function getInstalledAppVersion(): Promise<string> {
  if (!isNative()) throw new Error("Installed version is only available in the Windows app.");
  return invoke<string>("plugin:app|version");
}

// Internal: subscribe to a Tauri event using __TAURI_INTERNALS__ directly,
// mirroring @tauri-apps/api/event listen() without a static npm import.
type Unlisten = () => Promise<void>;
async function tauriListen<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<Unlisten> {
  if (!isNative()) return async () => {};
  const w = window as unknown as {
    __TAURI_INTERNALS__?: {
      invoke: <R>(c: string, a?: unknown) => Promise<R>;
      transformCallback: (
        cb: (e: { payload: unknown }) => void,
        once?: boolean,
      ) => number;
    };
  };
  const internals = w.__TAURI_INTERNALS__;
  if (!internals?.invoke || !internals?.transformCallback) return async () => {};
  const callbackId = internals.transformCallback((e: { payload: unknown }) => {
    handler(e.payload as T);
  });
  const unlistenId = await internals.invoke<number>("plugin:event|listen", {
    event,
    target: { kind: "Any" },
    handler: callbackId,
  });
  return async () => {
    try {
      await internals.invoke("plugin:event|unlisten", {
        event,
        handlerId: unlistenId,
      });
    } catch { /* noop */ }
  };
}

export async function listenScriptTweakProgress(
  handler: (payload: { id: string; message: string; stream?: string }) => void,
): Promise<() => Promise<void>> {
  return tauriListen("optigods:script-tweak-progress", handler);
}

interface UpdateProgressPayload {
  downloaded: number;
  total: number | null;
  percent: number;
  installing: boolean;
}

/**
 * Download and install the update using Tauri's native updater plugin.
 * Calls onProgress(percent 0–100, installing) for each progress event.
 * Throws if no update is available or if the Tauri updater fails
 * (caller should fall back to browser download in that case).
 */
export async function performUpdate(
  onProgress: (percent: number, installing: boolean) => void,
): Promise<void> {
  if (!isNative()) throw new Error("not native");
  const unlisten = await tauriListen<UpdateProgressPayload>(
    "update-progress",
    (payload) => {
      onProgress(payload.percent ?? 0, payload.installing ?? false);
    },
  );
  try {
    await invoke<void>("perform_update");
  } finally {
    await unlisten();
  }
}

/**
 * Download the newest installer (checked against the release checksum) into
 * Downloads and open it. Opti Gods closes itself a few seconds later so the
 * installer can replace its files.
 */
export async function downloadAndRunInstaller(
  onProgress: (percent: number) => void,
): Promise<{ version: string; path: string }> {
  if (!isNative()) throw new Error("The installer can only be run from the Windows app.");
  const unlisten = await tauriListen<{ percent: number }>("installer-download-progress", payload => onProgress(payload.percent ?? 0));
  try {
    return await invoke<{ version: string; path: string }>("download_and_run_installer");
  } finally {
    await unlisten();
  }
}

// ─── External URL opener ─────────────────────────────────────────────────────

/**
 * Open a URL in the system's default browser.
 * In native (Tauri) mode uses plugin:shell|open so the link opens in the real
 * browser instead of navigating the WebView away from the app.
 * Falls back to window.location.href on the web.
 */
export async function openExternal(url: string): Promise<void> {
  if (isNative()) {
    try {
      // shell:allow-open permission is granted in capabilities/default.json
      await invoke<void>("plugin:shell|open", { path: url });
      return;
    } catch (err) {
      console.warn("[native] openExternal fallback:", err);
    }
  }
  window.location.href = url;
}

// ─── File drop (drag onto Tauri window) ─────────────────────────────────────

/**
 * Listen for files dragged onto the Tauri app window.
 * Returns an unlisten function to clean up the listener.
 * No-op in web mode.
 */
export async function onFileDrop(
  handler: (paths: string[]) => void,
): Promise<() => Promise<void>> {
  type Payload =
    | { paths: string[] }
    | { type?: string; paths?: string[] }
    | string[];
  return tauriListen<Payload>("tauri://drag-drop", (payload) => {
    const paths: string[] = Array.isArray(payload)
      ? (payload as string[])
      : ((payload as { paths?: string[] }).paths ?? []);
    if (paths.length > 0) handler(paths);
  });
}

/**
 * Read a local file as UTF-8 text using the custom Rust `read_text_file` command.
 * Uses std::fs::read_to_string in Rust — no Tauri fs-plugin scope restrictions,
 * so it can read from any path the OS allows (Desktop, Downloads, etc.).
 * Requires `allow-read-text-file` in capabilities/default.json.
 */
export async function readTauriTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

// ─── Task Manager native commands ───────────────────────────────────────────

export interface ProcessInfo {
  name: string;
  pid: number;
  instances: number;
  can_kill: boolean;
}

export interface StartupEntry {
  name: string;
  command: string;
  location: string;
  can_disable: boolean;
}

export interface NativeTaskScan {
  /** App IDs whose process is currently running */
  running: string[];
  /** App IDs whose startup key exists in the registry */
  in_startup: string[];
  /** All running non-system processes on this machine */
  all_processes: ProcessInfo[];
  /** All entries in HKCU + HKLM Run keys */
  all_startup_entries: StartupEntry[];
}

export interface NativeInstalledGame {
  id: string;
  executable: string;
  install_path: string;
  source: string;
  running: boolean;
}

/** Discover allowlisted installed games. The native command accepts no paths. */
export async function detectInstalledGames(): Promise<NativeInstalledGame[]> {
  if (!isNative()) return [];
  return invoke<NativeInstalledGame[]>("detect_installed_games");
}

export interface NativeActionResult {
  ok: boolean;
  message: string;
}

export interface ProcessReducerItem {
  name: string;
  pid: number;
  parent_pid: number;
  working_set_bytes: number;
  image_path: string | null;
  foreground: boolean;
  can_close: boolean;
  recommended: boolean;
  background_mode_auto: boolean;
  classification: string;
  reason: string;
}

export interface ProcessReducerSnapshot {
  processes: ProcessReducerItem[];
  available_physical_bytes: number;
  total_physical_bytes: number;
}

export interface ProcessReducerModeStatus {
  enabled: boolean;
  restore_pending: boolean;
  services: string[];
  events: string[];
}

export async function scanProcessReducer(): Promise<ProcessReducerSnapshot> {
  return invoke<ProcessReducerSnapshot>("scan_process_reducer");
}

export async function requestProcessClose(process: ProcessReducerItem): Promise<NativeActionResult> {
  if (!process.image_path) {
    return {
      ok: false,
      message: "The executable path is unavailable; this process cannot be safely verified.",
      requires_reboot: false,
    };
  }
  return invoke<NativeActionResult>("request_process_close", {
    args: {
      pid: process.pid,
      process_name: process.name,
      expected_image_path: process.image_path,
    },
  });
}

export async function getProcessReducerModeStatus(): Promise<ProcessReducerModeStatus> {
  return invoke<ProcessReducerModeStatus>("get_process_reducer_mode_status");
}

export async function setProcessReducerMode(enabled: boolean): Promise<ProcessReducerModeStatus> {
  return invoke<ProcessReducerModeStatus>("set_process_reducer_mode", { enabled });
}

/**
 * Scan the system for running processes and startup entries matching the
 * supplied maps. Returns two lists of matching app IDs.
 */
export async function scanTaskManager(
  processMap: Record<string, string>,
  startupMap: Record<string, string>,
): Promise<NativeTaskScan> {
  return invoke<NativeTaskScan>("scan_task_manager", {
    args: { process_map: processMap, startup_map: startupMap },
  });
}

/**
 * Read the FiveM CitizenFX.log tail (400 lines) to detect the current server.
 * Returns empty string when not in native shell or FiveM log not found.
 */
export async function readFivemLog(): Promise<string> {
  if (!isNative()) return "";
  try { return await invoke<string>("read_fivem_log"); } catch { return ""; }
}

/**
 * Forcibly terminate a process by image name (allowlisted in Rust).
 */
export async function killApp(processName: string): Promise<NativeActionResult> {
  return invoke<NativeActionResult>("kill_app", { args: { process_name: processName } });
}

/**
 * Remove a startup registry entry from HKCU Run (allowlisted in Rust).
 */
export async function disableStartupApp(startupKey: string): Promise<NativeActionResult> {
  return invoke<NativeActionResult>("disable_startup_app", { args: { startup_key: startupKey } });
}

/**
 * Read the current value of a HKCU Run startup entry (for undo).
 */
export async function getStartupValue(startupKey: string): Promise<string | null> {
  return invoke<string | null>("get_startup_value", { args: { startup_key: startupKey } });
}

// ── GTA 6 stream view (embedded Xbox web player + Opti Gods layer) ──────────
export interface Gta6Bounds { x: number; y: number; w: number; h: number }
export const gta6StreamOpen = (b: Gta6Bounds) => invoke<void>("gta6_stream_open", { ...b });
export const gta6StreamBounds = (b: Gta6Bounds) => invoke<void>("gta6_stream_bounds", { ...b });
export const gta6StreamClose = () => invoke<void>("gta6_stream_close");
/** method: 0 Blend, 1 Motion-aware, 2 Motion tracking (Opti Gods player only; the Microsoft page treats 2 as 1).
 *  vsr: show the video directly so NVIDIA RTX Video Super Resolution can upscale it. out: output height (0 = fit screen). */
/** mix (Opti Gods player): frame generators turned on together, 1 Blend + 2 Motion-aware + 4 Motion tracking.
 *  pace: Frame pacing, shows the console's real frames on an even clock before generating in-between frames. */
export interface Gta6LayerSettings { enabled: boolean; mult: number; method: number; sharpen: number; bright?: number; /** OGSS 0..1 (Opti Gods Super Shading: own realism filter, 4 layers of 25%; not NVIDIA DLSS, not AI). */ look?: number; scale: number; hud: boolean; autoLimit: boolean; vsr?: boolean; out?: number; pace?: boolean; mix?: number; blur?: number; lowDelay?: boolean; presets?: number;
  /** Frame generation engine (Opti Gods player): v2 is the default, v1 the older one. */ engine?: "v1" | "v2";
  /** v2 settings: pacing buffer (ms), occlusion strictness, ghost suppression, character lock, search range, temporal predictor, flow smoothing, HUD protection, HUD zones (0..1, top-left), debug view. */
  jitterMs?: number; occl?: number; ghost?: number; charLock?: number; searchRange?: number; temporal?: boolean; flowSmooth?: boolean; hudAuto?: boolean; hudZones?: [number, number, number, number][]; debugView?: number;
  /** Auto quality (steps the motion search down when the screen misses refreshes), adaptive anti-smear (scene cuts, hard scenes), settings version. */
  autoQ?: boolean; antiSmear?: boolean; fgv?: number;
  /** 5.2.204, what the hotbar presets remember so turning them off puts the user's own values back:
   *  ownJitterMs = the pacing buffer from before Smoothest / Lowest delay set theirs (kept while one of them is on);
   *  ownBlur = the motion blur from before Smoothest set its 15% (kept while Smoothest is on);
   *  leOld = Low-end GPU was on when 5.2.204 was installed (the old button wrote 25% sharpening and search range 7
   *  into the settings; turning it off puts those two back as it did before). */
  ownJitterMs?: number; ownBlur?: number; leOld?: boolean }
/** NVIDIA Smooth Motion on the global NVIDIA profile. on = undefined reads it; null = this driver has no Smooth Motion. */
export const nvidiaSmoothMotion = (on?: boolean) => invoke<boolean | null>("nvidia_smooth_motion", { on: on ?? null });
/** Puts back the global Smooth Motion value Opti Gods changed. null = nothing to restore. */
export const nvidiaSmoothMotionRestore = () => invoke<boolean | null>("nvidia_smooth_motion_restore");
/** AMD PCs: AMD Fluid Motion Frames off while a GTA 6 stream runs. true = it was on and is now off (turned back on later). */
export const amdAfmfOffForStream = () => invoke<boolean | null>("amd_afmf_off_for_stream");
export const amdAfmfRestore = () => invoke<boolean | null>("amd_afmf_restore");
export const gta6StreamSettings = (s: Gta6LayerSettings) => invoke<void>("gta6_stream_settings", { enabled: s.enabled, mult: s.mult === 0 ? 8 : s.mult, method: Math.min(1, s.method), sharpen: s.sharpen, scale: s.scale, hud: s.hud, autoLimit: s.autoLimit });
export const gta6StreamStart = () => invoke<void>("gta6_stream_start");
export const gta6StreamUnfreeze = () => invoke<void>("gta6_stream_unfreeze");
export const gta6StreamHudMove = (on: boolean) => invoke<void>("gta6_stream_hud_move", { on });
export const gta6StreamFocus = () => invoke<void>("gta6_stream_focus");
export const gta6StreamFullscreen = (on: boolean) => invoke<void>("gta6_stream_fullscreen", { on });
export const listenGta6Fullscreen = (h: (on: boolean) => void) => tauriListen<boolean>("optigods:gta6-fullscreen", h);
export const listenGta6LayerError = (h: (msg: string) => void) => tauriListen<string>("optigods:gta6-layer-error", h);

export type PsHost = { address: string; name: string; kind: string; state: string };
export const gta6PsSearch = (address?: string) => invoke<PsHost[]>("gta6_ps_search", { address: address ?? null });
export type PsPlayer = { installed: boolean; paired: boolean };
export const gta6PsPlayerStatus = () => invoke<PsPlayer>("gta6_ps_player_status");
export const gta6PsPlayerInstall = () => invoke<void>("gta6_ps_player_install");
export const gta6PsPlayerOpen = () => invoke<void>("gta6_ps_player_open");
export const gta6PsPlayerStart = (host: string, nickname: string) => invoke<void>("gta6_ps_player_start", { host, nickname });
export const gta6PsCaptureStart = (host: string, nickname: string) => invoke<string>("gta6_ps_capture_start", { host, nickname });
export const gta6PsCaptureStop = () => invoke<void>("gta6_ps_capture_stop");
export const gta6GamingFocus = (on: boolean) => invoke<void>("gta6_gaming_focus", { on });
/** GTA 6 Uncapped mode: active = this run started with screen sync off; wanted = saved for the next start. */
export type Gta6UncappedStatus = { active: boolean; wanted: boolean };
export const gta6UncappedStatus = () => invoke<Gta6UncappedStatus>("gta6_uncapped_status");
/** Saves the choice and restarts Opti Gods (the splash shows while it comes back). */
export const gta6UncappedRestart = (on: boolean) => invoke<void>("gta6_uncapped_restart", { on });
/** GTA 6 tab settings copy in the Opti Gods AppData folder (5.2.175), so a restart or close never resets them. */
export const gta6SettingsSave = (json: string) => invoke<void>("og_state_save", { name: "gta6-settings", json });
export const gta6SettingsLoad = () => invoke<string | null>("og_state_load", { name: "gta6-settings" });
export const gta6PresetsSave = (json: string) => invoke<void>("og_state_save", { name: "gta6-presets", json });
export const gta6PresetsLoad = () => invoke<string | null>("og_state_load", { name: "gta6-presets" });
export type XboxCode = { user_code: string; verification_uri: string; expires_in: number };
export type XboxAuthState = { signed_in: boolean; gamertag: string; picture: string; error: string };
export const gta6XboxCodeStart = () => invoke<XboxCode>("gta6_xbox_code_start");
export const gta6XboxStatus = () => invoke<XboxAuthState>("gta6_xbox_status");
export const gta6XboxSignout = () => invoke<void>("gta6_xbox_signout");
export type XhomeLogin = { base_uri: string; gamertag: string };
export type XhomeResponse = { status: number; body: string };
export const gta6XhomeLogin = () => invoke<XhomeLogin>("gta6_xhome_login");
export const gta6XhomeTransferToken = () => invoke<string>("gta6_xhome_transfer_token");
export const gta6XhomeRequest = (method: "GET" | "POST" | "DELETE", path: string, body: string | null, deviceInfo: string) =>
  invoke<XhomeResponse>("gta6_xhome_request", { method, path, body, deviceInfo });
export const listenXboxAuth = (h: (s: XboxAuthState) => void) => tauriListen<XboxAuthState>("optigods:xbox-auth", h);
export const gta6SaveLog = (filename: string, content: string) => invoke<string>("gta6_save_log", { filename, content });
export const playNativeErrorSound = () => invoke<void>("play_error_sound");
export const listenGta6LayerLog = (h: (msg: string) => void) => tauriListen<string>("optigods:gta6-layer-log", h);
export const gta6StreamReload = () => invoke<void>("gta6_stream_reload");
export const gta6StreamController = (on: boolean) => invoke<void>("gta6_stream_controller", { on });
export const gta6StreamSignIn = () => invoke<void>("gta6_stream_signin");
export const gta6StreamSignOut = () => invoke<void>("gta6_stream_signout");
export const listenGta6LayerUser = (h: (json: string) => void) => tauriListen<string>("optigods:gta6-layer-user", h);

// ── Graphics Pack Maker: FiveM's own sky files ───────────────────────────────
export interface NativeFivemSkyStatus {
  fivem_found: boolean;
  fivem_running: boolean;
  /** Folder that holds the sky files. */
  folder: string;
  /** Sky files on this PC that a look can edit. */
  files: string[];
  /** Name of the Opti Gods look that is in the game files right now. */
  installed_pack: string | null;
  installed_files: number;
  /** A look was installed, but something else (usually a FiveM update) replaced its files since. */
  replaced: boolean;
  message: string;
}

export interface NativeFivemSkyFile {
  name: string;
  content: string;
}

const SKY_NEEDS_APP = "Installing a look needs the Opti Gods Windows app.";

export async function fivemSkyStatus(): Promise<NativeFivemSkyStatus> {
  if (!isNative()) throw new Error(SKY_NEEDS_APP);
  return invoke<NativeFivemSkyStatus>("fivem_sky_status");
}

/** The sky files a look starts from: the saved originals while a look is installed. Changes nothing. */
export async function fivemSkyReadBase(): Promise<NativeFivemSkyFile[]> {
  if (!isNative()) throw new Error(SKY_NEEDS_APP);
  return invoke<NativeFivemSkyFile[]>("fivem_sky_read_base");
}

export async function fivemSkyInstall(packName: string, files: NativeFivemSkyFile[]): Promise<NativeFivemSkyStatus> {
  if (!isNative()) throw new Error(SKY_NEEDS_APP);
  return invoke<NativeFivemSkyStatus>("fivem_sky_install", { args: { pack_name: packName, files } });
}

export async function fivemSkyRestore(): Promise<NativeFivemSkyStatus> {
  if (!isNative()) throw new Error(SKY_NEEDS_APP);
  return invoke<NativeFivemSkyStatus>("fivem_sky_restore");
}

export interface ReShadeInstallProgress {
  stage: string;
  percent: number;
}

export interface ReShadeInstallResult {
  ok: boolean;
  version: string;
  message: string;
}

export interface ReShadeInstallSettings {
  logoColor: string;
  textColor: string;
  spin: boolean;
}

export interface ReShadeAssetPayload {
  relativePath: string;
  bytes: number[];
}

export interface ReShadeAssetInstallResult {
  ok: boolean;
  filesInstalled: number;
  message: string;
}

export type RealisticSkyVariant = "natural-blue" | "deeper-blue" | "soft-horizon";

export interface RealisticSkyResult {
  ok: boolean;
  variant: string;
  message: string;
}

export interface GraphicsPackInstallProgress {
  stage: string;
  percent: number;
}

export interface RealisticCloudPackResult {
  ok: boolean;
  filesInstalled: number;
  message: string;
}

export async function installFivemReShade(
  settings: ReShadeInstallSettings,
  onProgress: (stage: string, percent: number) => void,
): Promise<ReShadeInstallResult> {
  if (!isNative()) throw new Error("One-click ReShade installation is available in the Windows app.");
  const unlisten = await tauriListen<ReShadeInstallProgress>(
    "reshade-install-progress",
    (progress) => onProgress(progress.stage, progress.percent),
  );
  try {
    return await invoke<ReShadeInstallResult>("install_fivem_reshade", { settings });
  } finally {
    await unlisten();
  }
}

export async function installFivemReShadeAssets(
  files: ReShadeAssetPayload[],
): Promise<ReShadeAssetInstallResult> {
  if (!isNative()) throw new Error("ReShade asset imports are available in the Windows app.");
  return invoke<ReShadeAssetInstallResult>("install_fivem_reshade_assets", { files });
}

export async function installRealisticSkyVariant(
  variant: RealisticSkyVariant,
): Promise<RealisticSkyResult> {
  if (!isNative()) throw new Error("Realistic FiveM sky packs are available in the Windows app.");
  return invoke<RealisticSkyResult>("install_realistic_sky_variant", { variant });
}

export async function restoreRealisticSky(): Promise<RealisticSkyResult> {
  if (!isNative()) throw new Error("Realistic FiveM sky rollback is available in the Windows app.");
  return invoke<RealisticSkyResult>("restore_realistic_sky");
}

export async function installRealisticCloudContrailPack(
  apiBase: string,
  auth: { nativeAuth?: string; adminKey?: string },
  onProgress: (stage: string, percent: number) => void,
): Promise<RealisticCloudPackResult> {
  if (!isNative()) throw new Error("The Clouds and Contrails pack installs from the Opti Gods Windows app.");
  const unlisten = await tauriListen<GraphicsPackInstallProgress>(
    "realistic-cloud-pack-progress",
    (progress) => onProgress(progress.stage, progress.percent),
  );
  try {
    return await invoke<RealisticCloudPackResult>("install_realistic_cloud_contrail_pack", {
      apiBase,
      nativeAuth: auth.nativeAuth ?? null,
      adminKey: auth.adminKey ?? null,
    });
  } finally {
    await unlisten();
  }
}

export async function restoreRealisticCloudContrailPack(): Promise<RealisticCloudPackResult> {
  if (!isNative()) throw new Error("Clouds and Contrails rollback is available in the Opti Gods Windows app.");
  return invoke<RealisticCloudPackResult>("restore_realistic_cloud_contrail_pack");
}
