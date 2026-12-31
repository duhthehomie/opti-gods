import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { MADE_LABEL, sourceLabel } from "@/lib/gta6-stat-labels";
import { Player, ApiClient, Gamepad } from "@/lib/xcloud-player.js";
import { gta6XhomeLogin, gta6XhomeRequest, gta6XhomeTransferToken, gta6UncappedStatus, gta6PsCaptureStart, gta6PsCaptureStop, isNative, scanHardware, type Gta6LayerSettings } from "@/lib/tauri-bridge";
import { Cadence } from "@/lib/gta6-cadence";
import { FrameWait, type Waiting } from "@/lib/gta6-frame-wait";
import { PadFast } from "@/lib/gta6-pad";
import { logGta6Action, reportGta6Error, gta6StreamTimer } from "@/lib/gta6-errors";
import { FrameGen, mixOf, MIX_TRACK } from "@/lib/gta6-framegen";
import { GlHud } from "@/lib/gl-hud";
import { startFrameSource, type FrameSource } from "@/lib/gta6-frame-source";
import { GapProbe, readRtc } from "@/lib/gta6-gap-probe";
import { StallGuard } from "@/lib/gta6-stall-guard";
import { MotionEvenness } from "@/lib/gta6-evenness";
import { pacingRule, pacingRuleText, PRESET_LOW_END, type PacingRule } from "@/lib/gta6-pacing-rule";
import { fgOn, UNCAPPED, LOW_END_SEARCH_RANGE } from "@/lib/gta6-preset-buttons";
import { FramegenV2, DisplayPacer, RtpClock, AutoTuner, DEFAULT_FG2, GTA_HUD_ZONES, fastTurnBlurCutPercent, type FramegenV2Settings, type HudZone } from "@/lib/framegen-v2";

/** Red error when the Xbox is off, unplugged or asleep and could not be woken. */
const XBOX_OFF = (name: string) => `Your Xbox is not on or could not be reached (${name || "Xbox"}). Turn it on with the Xbox button or Xbox app, wait for the home screen, then press Start streaming again.`;

/**
 * Opti Gods' own Xbox Remote Play player. Signs in with the saved code sign-in (no Microsoft web
 * page), finds the console, opens the session and plays the WebRTC stream in this tab. The video is
 * drawn through the Opti Gods layer (sharpen, render scale, frame multiplier). Session protocol from
 * the MIT-licensed xbox-xcloud-player; every server call goes through the native app.
 */
export type XhomePlayerHandle = { start: () => Promise<void>; stop: () => Promise<void>; unfreeze: () => void; fullscreen: (on: boolean) => void; controller: (on: boolean) => void; snapshot: () => string | null };
// fgOn (frame generation is on) and UNCAPPED (the multiplier value for Uncapped) are defined with the preset rules.
export { fgOn, UNCAPPED };
/** This run started in Uncapped mode (screen sync and the frame-rate limit off; chosen at app start). */
let uncappedRun = false;
/** Resolves once this run's mode is known (the player canvas needs it before its WebGL context is made). */
const uncappedKnown: Promise<void> = isNative() ? gta6UncappedStatus().then(st => { uncappedRun = st.active; }).catch(() => undefined) : Promise.resolve();
let uncappedDone = !isNative();
void uncappedKnown.then(() => { uncappedDone = true; });
export const isUncappedRun = () => uncappedRun;
/** The monitor's real refresh rate, saved from a normal run (in Uncapped mode the page cannot measure it). */
const HZ_KEY = "og-gta6-hz";
/** The monitor's refresh rate as Windows reports it (5.2.175; 0 = not known yet). leaq's 5.2.174 logs: the page only
 *  refreshed ~57 times a second, so the old measured value said 60 (or nothing: "screen ? Hz") on his 165 Hz screen. */
let winHz = 0;
let winHzAsk: Promise<number> | null = null;
/** Asks Windows once per run (display settings of every monitor); the fastest monitor's current rate is used. */
export const loadWindowsHz = (): Promise<number> => {
  if (!isNative()) return Promise.resolve(0);
  if (!winHzAsk) winHzAsk = scanHardware().then(r => {
    const ms = r?.monitors ?? [];
    const best = ms.reduce((b, m) => Math.max(b, m.current_hz ?? 0), 0);
    if (best >= 30 && best <= 1000) { winHz = best; try { localStorage.setItem(HZ_KEY, String(best)); } catch { /* storage full */ } }
    logGta6Action(`screen from Windows: ${ms.length ? ms.map(m => `${m.name} ${m.current_hz ?? "?"} Hz now (max ${m.max_hz ?? "?"} Hz)`).join(", ") : "no monitors listed"}; using ${winHz || "?"} Hz`);
    const slow = ms.find(m => (m.current_hz ?? 0) > 0 && (m.max_hz ?? 0) > (m.current_hz ?? 0) + 2);
    if (slow) logGta6Action(`screen: ${slow.name} runs at ${slow.current_hz} Hz but can do ${slow.max_hz} Hz (Windows Settings > Display > Advanced display > refresh rate)`);
    return winHz;
  }).catch(e => { logGta6Action(`screen from Windows: could not read (${String(e)})`); return 0; });
  return winHzAsk;
};
/** The screen's refresh rate: from Windows when known, else the value saved on an earlier run (0 = never measured). */
export const savedHz = () => { if (winHz) return winHz; try { const v = Number(localStorage.getItem(HZ_KEY)); return v >= 30 && v <= 1000 ? v : 0; } catch { return 0; } };
/** Tooltip for Uncapped: frames above the refresh rate are made (and counted as Made with Framegen) but never shown. */
export const uncappedTip = (hz: number) => `Uses Uncapped mode: Opti Gods restarts with screen sync off so frames above your ${hz ? `${hz} Hz` : ""} screen are really sent out (some tearing is possible). Capped has no tearing.`;

/** Live numbers for the frame rate and pacing panel shown under the picture (outside fullscreen). */
export type Gta6Stats = { fps: number; sent: number; out: number; low: number; hz: number; draw: number; eff: number; src: string; dst: string; fast: boolean; rtx: string; ftMs: number; jitterMs: number; eng: string; latMs: number;
  /** Busy network mode: extra WebRTC buffer in ms (0 = off). */
  busy: number;
  /** Auto quality level (-1 = off), anti-smear strength 0-1, scene cut in the last half second. */
  q: number; str: number; cut: boolean;
  /** Stream timer "mm:ss", the same time the log lines start with ("" while not streaming). Shown in the counter
   *  so it stays visible in fullscreen and in screenshots (leaq, 5.2.200: "so i can better talk to u for logs"). */
  timer: string };
/** rtx-drop: the RTX video is dropping our generated frames. legacy: frame gen v2 could not (re)start, v1 is used. */
export type Gta6Notice = "rtx-drop" | "legacy";
type Props = { settings: Gta6LayerSettings; controllerOn: boolean; onPlaying: (on: boolean) => void; onStatus: (text: string) => void; onFullscreen: (on: boolean) => void; onGpu?: (gpu: string, motionOk: boolean) => void; onStats?: (st: Gta6Stats) => void; onNotice?: (n: Gta6Notice) => void; bar?: ReactNode; capture?: { host: string; name: string };
  /** 5.2.173: the user is on another Opti Gods tab; the stream stays connected but nothing is drawn. */
  background?: boolean };

type Json = Record<string, any>;
const HOLDER_ID = "og-xhome-holder";

/** ApiClient whose requests go through the native app (the streaming servers reject this page's origin). */
class NativeApiClient extends (ApiClient as any) {
  constructor(cfg: Json) { super(cfg); }
  private async call(method: "GET" | "POST" | "DELETE", url: string, body: string | null): Promise<Json> {
    const r = await gta6XhomeRequest(method, url, body, (this as any).getDeviceInfo());
    if (r.body) { try { return JSON.parse(r.body); } catch { /* not JSON */ } }
    if (r.status >= 200 && r.status <= 299) return { status: r.status };
    throw new Error(`Xbox Remote Play answered HTTP ${r.status}${r.body ? ": " + r.body.slice(0, 200) : ""}`);
  }
  get(url: string) { return this.call("GET", url, null); }
  post(url: string, body: string) { return this.call("POST", url, body || ""); }
  delete(url: string) { return this.call("DELETE", url, null); }
}

export const XhomePlayer = forwardRef<XhomePlayerHandle, Props>(function XhomePlayer({ settings, controllerOn, onPlaying, onStatus, onFullscreen, onGpu, onStats, onNotice, bar, capture, background = false }, ref) {
  const captureRef = useRef(capture); captureRef.current = capture;
  const [tap, setTap] = useState(false);
  const statsCb = useRef(onStats); statsCb.current = onStats;
  const noticeCb = useRef(onNotice); noticeCb.current = onNotice;
  const [isFs, setIsFs] = useState(false);
  const fsRef = useRef(false); fsRef.current = isFs;
  // Uncapped fullscreen: the counter is drawn into the picture (GlHud) so nothing covers it and Windows may let it tear.
  const [glHud, setGlHud] = useState(false);
  const [uncReady, setUncReady] = useState(uncappedDone);
  useEffect(() => { if (!uncReady) void uncappedKnown.then(() => setUncReady(true)); }, [uncReady]);
  useEffect(() => { void loadWindowsHz(); }, []);
  const [showBar, setShowBar] = useState(false);
  const barHide = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // RTX + frame gen: the generated frames are fed into this video so NVIDIA RTX Video Super Resolution upscales them.
  const rtxV = useRef<HTMLVideoElement>(null);
  const sRef = useRef(settings); sRef.current = settings;
  const sess = useRef<{ api?: any; stream?: any; player?: any; pad?: any; padFast?: PadFast; timers: number[]; stopped: boolean }>({ timers: [], stopped: true });
  const xboxRetryTimer = useRef(0);
  const xboxRetryAttempt = useRef(0);
  const startRef = useRef<((automaticRetry?: boolean) => Promise<void>) | null>(null);
  const [hud, setHud] = useState<Gta6Stats>({ fps: 0, sent: 0, out: 0, low: 0, hz: 60, draw: 60, eff: 1, src: "", dst: "", fast: false, rtx: "", ftMs: 0, jitterMs: 0, eng: "", latMs: 0, busy: 0, q: -1, str: 1, cut: false, timer: "" });
  // Shown for a few seconds after the stream connects: monitor SDR/HDR, resolution and refresh rate.
  const [badge, setBadge] = useState<{ until: number; text: string } | null>(null);
  const connectedAt = useRef(0);
  // Badge text kept up to date, so it can be shown again every time fullscreen is entered.
  const badgeText = useRef("");
  const padOn = useRef(controllerOn); padOn.current = controllerOn;
  // Stats line + frame-time graph (Ctrl+Shift+F, off by default, not saved).
  const [ov, setOv] = useState(false);
  const ovOn = useRef(false); ovOn.current = ov;
  const [ovText, setOvText] = useState("");
  const graph = useRef<HTMLCanvasElement>(null);
  // Unfreeze: resets frame generation and pacing once the video plays again (set by the layer effect).
  const layerReset = useRef<(() => void) | null>(null);
  const away = useRef(background); away.current = background;
  const awaySet = useRef<((on: boolean) => void) | null>(null);
  useEffect(() => { awaySet.current?.(background); }, [background]);
  const log = (m: string) => logGta6Action(`own player: ${m}`);

  const cleanup = useCallback(async (endSession: boolean) => {
    const s = sess.current;
    if (xboxRetryTimer.current) { window.clearTimeout(xboxRetryTimer.current); xboxRetryTimer.current = 0; }
    s.stopped = true;
    s.timers.forEach(t => window.clearInterval(t)); s.timers = [];
    try { s.pad?.detach(); } catch { /* already gone */ }
    try { s.player?.destroy(); } catch { /* already gone */ }
    if (endSession && s.stream) { try { await s.stream.stop(); log("session stopped"); } catch (e) { log(`stop session: ${String(e)}`); } }
    if (captureRef.current) { void gta6PsCaptureStop().catch(() => {}); setTap(false); }
    s.pad = undefined; s.padFast = undefined; s.player = undefined; s.stream = undefined;
    onPlaying(false);
  }, [onPlaying]);

  useEffect(() => () => { void cleanup(true); }, [cleanup]);

  /** The controller stays plugged in to the Xbox for the whole session (plugging it in again is what made the
   *  Xbox show "has started playing remotely"). Controller OFF instead sends a controller with nothing pressed
   *  60 times a second, so the PC controller's buttons and sticks never reach the game.
   *  5.2.200 (leaq: "the controller always feel VERY heavy"): a controller on this PC is passed on as it is. The
   *  player library cut the first 20% of every stick direction before the game applied its own dead zone on top;
   *  that is off now (gamepad_deadzone 0), the same as a controller plugged into the Xbox. Changes are also sent
   *  the moment they are read instead of with the next video frame (PadFast, lib/gta6-pad.ts). */
  const attachPad = useCallback(() => {
    const s = sess.current;
    if (!s.player || s.pad) return;
    try {
      const pad: any = new Gamepad(0, { enable_keyboard: false, gamepad_deadzone: 0 });
      const real = pad.getGamepadState.bind(pad);
      pad.getGamepadState = () => {
        if (padOn.current) return real();
        // OFF: buttons, sticks and triggers all at rest, and nothing queued from before (held buttons are released).
        pad._gamepadOverride = { buttons: {} };
        const idle = pad.getDefaultFamepadFrame(); idle.GamepadIndex = 0; return idle;
      };
      s.pad = pad; pad.attach(s.player); log(`controller attached (${padOn.current ? "ON" : "OFF: nothing is sent"})`);
      // Without the fast path the controller still works the old way (read 60 times a second, sent with video frames).
      try { s.padFast = new PadFast(pad, s.player._channels.input); log("controller on this PC: no dead zone added, changes sent to the Xbox at once"); }
      catch (e) { log(`controller fast path could not start, using the player's own timing: ${String(e)}`); }
    } catch (e) { reportGta6Error("attach controller", e); }
  }, []);

  const firstPad = useRef(true);
  useEffect(() => {
    if (firstPad.current) { firstPad.current = false; return; }
    log(controllerOn ? "controller ON (this PC's controller reaches the Xbox)" : "controller OFF (the Xbox gets a controller with nothing pressed)");
  }, [controllerOn]);

  const connectPlayer = useCallback(async (consoleName: string) => {
    const s = sess.current;
    let connected = false;
    let failureReported = false;
    let connectionTimer = 0;
    const failConnection = (message: string) => {
      if (failureReported || s.stopped || connected) return;
      failureReported = true;
      window.clearTimeout(connectionTimer);
      reportGta6Error("start streaming", new Error(message));
      onStatus("");
      void cleanup(true);
    };
    // 5.2.164: no forced full picture (keyframe) every 5 s any more. Microsoft's own player doesn't force them; each one
    // is a large burst for the Xbox's encoder and network. A keyframe is now asked for only after real packet loss or
    // a freeze (1 s network check in the drawing effect) and from the Unfreeze button.
    const player = new Player(HOLDER_ID, { keyframe_interval: 0 });
    s.player = player;
    player.onConnectionStateChange((state: string) => {
      log(`connection ${state}`);
      if (state === "connected") { connected = true; window.clearTimeout(connectionTimer); onStatus(""); onPlaying(true); connectedAt.current = performance.now(); window.setTimeout(attachPad, 1000); }
      if (state === "failed" || state === "disconnected") { onStatus("The connection to your Xbox dropped. Press Start streaming again."); }
      if (state === "failed") failConnection(`Could not connect to ${consoleName}. Check that the Xbox is on and Remote Play is enabled, then try streaming again.`);
    });
    connectionTimer = window.setTimeout(() => {
      failConnection(`Could not connect to ${consoleName} within 45 seconds. Make sure the Xbox is on and online, then try streaming again.`);
    }, 45000);
    s.timers.push(connectionTimer);
    player.setChatSdpHandler((offer: any) => {
      s.stream.sendChatSDPOffer(offer).then((r: Json) => player.setRemoteOffer(JSON.parse(r.exchangeResponse).sdp)).catch((e: unknown) => log(`chat sdp: ${String(e)}`));
    });
    const offer = await player.createOffer();
    const sdp = await s.stream.sendSDPOffer(offer);
    const answer = JSON.parse(sdp.exchangeResponse);
    if (answer.status && answer.status !== "success") throw new Error(`Your Xbox refused the video connection (${answer.status}).`);
    player.setRemoteOffer(answer.sdp);
    const candidates = player.getIceCandidates().map((c: any) => JSON.stringify({ candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment }));
    const ice = await s.stream.sendIceCandidates(candidates);
    player.setRemoteIceCandidates(JSON.parse(ice.exchangeResponse));
    log("video connection offered, waiting for the console");
  }, [attachPad, cleanup, onPlaying, onStatus]);

  /** PlayStation: the player (chiaki-ng, a separate program) runs off screen; its window picture is captured into the
   *  same layer as the Xbox video (frame generation, upscale, hotbar, fullscreen). The player plays the sound and
   *  reads the controller itself. */
  const showCapture = useCallback(async () => {
    const s = sess.current;
    const md = navigator.mediaDevices as MediaDevices | undefined;
    if (!md?.getDisplayMedia) throw new Error("This WebView cannot capture the PlayStation player window.");
    let ms: MediaStream;
    try { ms = await md.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: false }); }
    catch (e) { throw new Error(`Could not capture the PlayStation player window: ${String((e as Error)?.message ?? e)}`); }
    if (s.stopped) { ms.getTracks().forEach(t => t.stop()); return; }
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.autoplay = true;
    v.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:fill";
    document.getElementById(HOLDER_ID)?.appendChild(v);
    v.srcObject = ms;
    const track = ms.getVideoTracks()[0];
    const st = track?.getSettings?.() ?? {};
    log(`capture picture ${st.width ?? "?"}x${st.height ?? "?"} at ${st.frameRate ?? "?"} fps (surface ${(st as any).displaySurface ?? "?"})`);
    await v.play().catch(e => log(`capture video play: ${String(e)}`));
    s.player = { getVideoElement: () => v, destroy: () => { ms.getTracks().forEach(t => t.stop()); v.srcObject = null; v.remove(); void gta6PsCaptureStop().catch(() => {}); } };
    track?.addEventListener("ended", () => { if (s.stopped) return; log("capture ended (the PlayStation player closed)"); onStatus("The PlayStation player closed. Press Start streaming again."); void cleanup(true); });
    setTap(false); onStatus(""); onPlaying(true); connectedAt.current = performance.now();
    log("PlayStation picture is shown (controller works inside the player)");
  }, [cleanup, onPlaying, onStatus]);

  const startCapture = useCallback(async (host: string, name: string) => {
    await cleanup(true);
    const s = sess.current;
    s.stopped = false;
    onStatus("Starting the PlayStation player…");
    const title = await gta6PsCaptureStart(host, name);
    log(`player window ready ("${title}"), connecting to ${name}`);
    if (s.stopped) return;
    onStatus("Connecting your PlayStation…");
    // Give the player a moment to connect; if the browser wants a click for screen capture, show a button.
    await new Promise(r => window.setTimeout(r, 2500));
    try { await showCapture(); }
    catch (e) { log(`capture needs a click: ${String(e)}`); onStatus(""); setTap(true); }
  }, [cleanup, onStatus, showCapture]);

  const start = useCallback(async (automaticRetry = false) => {
    if (xboxRetryTimer.current) { window.clearTimeout(xboxRetryTimer.current); xboxRetryTimer.current = 0; }
    if (!automaticRetry) xboxRetryAttempt.current = 0;
    if (captureRef.current) { await startCapture(captureRef.current.host, captureRef.current.name); return; }
    await cleanup(true);
    const s = sess.current;
    s.stopped = false;
    onStatus("Signing in to Xbox Remote Play…");
    const login = await gta6XhomeLogin();
    log(`signed in as ${login.gamertag}, region ${new URL(login.base_uri).host}`);
    const api = new NativeApiClient({ host: "", token: "" });
    s.api = api;
    onStatus("Looking for your Xbox…");
    const list: Json = await api.getConsoles();
    const consoles: Json[] = Array.isArray(list.results) ? list.results : [];
    log(`consoles: ${consoles.map(c => `${c.deviceName} (${c.consoleType}, ${c.powerState}, remote play ${c.playPath ? "yes" : "?"})`).join(" | ") || "none"}`);
    if (!consoles.length) throw new Error("No Xbox found on this account. On the Xbox: Settings > Devices & connections > Remote features > Enable remote features, and sign in with the same account.");
    const pick = consoles.find(c => /^(On|ConnectedStandby)$/i.test(c.powerState)) ?? consoles[0];
    if (!/^(On|ConnectedStandby)$/i.test(pick.powerState)) { log(`${pick.deviceName} power state: ${pick.powerState}`); throw new Error(XBOX_OFF(pick.deviceName)); }
    // Asleep: Microsoft has to wake it first. If that fails the console is really off, unplugged or offline.
    const asleep = !/^On$/i.test(pick.powerState);
    onStatus(asleep ? `Waking ${pick.deviceName}…` : `Starting ${pick.deviceName}…`);
    let stream: any;
    try {
      stream = await api.startStream("home", pick.serverId);
    } catch (error) {
      if (asleep) throw new Error(XBOX_OFF(pick.deviceName));
      throw error;
    }
    s.stream = stream;
    log(`session ${stream.getSessionId()} requested on ${pick.deviceName}`);
    let msalSent = false, connecting = false;
    const started = Date.now();
    const poll = window.setInterval(async () => {
      if (s.stopped || connecting) return;
      try {
        const st: Json = await api.get(stream.getSessionPath() + "/state");
        const state = String(st.state ?? "");
        if (state === "ReadyToConnect" && !msalSent) {
          msalSent = true; onStatus("Your Xbox is answering…");
          const tok = await gta6XhomeTransferToken();
          await stream.sendMSALAuth(tok); log("console sign-in sent");
        } else if (state === "Provisioned") {
          connecting = true; window.clearInterval(poll); onStatus("Connecting video…");
          await connectPlayer(pick.deviceName);
          s.timers.push(window.setInterval(() => { stream.sendKeepalive().catch((e: unknown) => log(`keepalive: ${String(e)}`)); }, 30000));
        } else if (state === "Failed") {
          window.clearInterval(poll);
          const why = st.errorDetails ? `${st.errorDetails.code ?? ""} ${st.errorDetails.message ?? ""}`.trim() : "no details";
          log(`session failed: ${why}`);
          const waitingForWns = !asleep && /WNS|WaitingForServerToRegister/i.test(why);
          if (waitingForWns && xboxRetryAttempt.current < 1) {
            xboxRetryAttempt.current += 1;
            log("Xbox was reported On, but Remote Play has not registered yet; retrying the session once in 5 seconds");
            onStatus("Xbox Remote Play is still registering. Retrying once in 5 seconds…");
            await cleanup(false);
            const retrySession = sess.current;
            retrySession.stopped = false;
            xboxRetryTimer.current = window.setTimeout(() => {
              xboxRetryTimer.current = 0;
              if (retrySession.stopped) return;
              void startRef.current?.(true).catch(async error => {
                reportGta6Error("start streaming", error);
                onStatus("");
                await cleanup(true);
              });
            }, 5000);
            return;
          }
          const unreachable = asleep || /WNS|WaitingForServerToRegister|Offline|NotReachable|Unreachable/i.test(why);
          const message = waitingForWns
            ? `Xbox Remote Play did not register after an automatic retry (${pick.deviceName}). If the Xbox still shows On, restart it and try again.`
            : unreachable ? XBOX_OFF(pick.deviceName) : `Xbox could not start the session: ${why}`;
          reportGta6Error("start streaming", message); onStatus(""); await cleanup(false);
        } else if (Date.now() - started > 90000) {
          window.clearInterval(poll); log(`no answer within 90 s (last state: ${state || "unknown"})`);
          reportGta6Error("start streaming", asleep ? XBOX_OFF(pick.deviceName) : `Your Xbox did not answer within 90 seconds (last state: ${state || "unknown"}).`); onStatus(""); await cleanup(true);
        }
      } catch (e) { window.clearInterval(poll); reportGta6Error("start streaming", e); onStatus(""); await cleanup(true); }
    }, 1000);
    s.timers.push(poll);
  }, [cleanup, connectPlayer, onStatus, startCapture]);
  startRef.current = start;

  // The Opti Gods layer: frame generation (Motion tracking / Motion-aware / Blend), sharpen and output size.
  // NVIDIA RTX upscaling or layer off: the console video is shown directly instead.
  useEffect(() => {
    const cv = canvas.current; if (!cv || !uncReady) return;
    let fg: FrameGen;
    // Uncapped mode (5.2.161): low-latency canvas, so the frames made between screen refreshes are sent out as
    // they are made (Capped mode: off, as before). The log says whether Chromium really gave a low-latency canvas.
    try { fg = new FrameGen(cv, uncappedRun); } catch (e) { reportGta6Error("own player layer", e); return; }
    // uncSend: every made frame goes straight to Windows (low-latency canvas), so in Uncapped the FPS counter counts
    // made frames the way a game's counter counts the frames it sends (5.2.166). Without it, page draws are counted.
    let uncSend = false;
    if (uncappedRun) { const at = (cv.getContext("webgl2") as WebGL2RenderingContext | null)?.getContextAttributes(); uncSend = !!at?.desynchronized; log(`Uncapped: low-latency canvas ${at?.desynchronized ? "on" : "NOT given by Chromium"}`); }
    // WebGL context lost (driver reset, GPU hiccup): the Xbox picture is shown directly until it is restored.
    let glLost = false, glDead = false;
    log(`layer on ${fg.gpu}; motion tracking ${fg.motionOk ? "available" : "not available on this card"}`);
    onGpu?.(fg.gpu, fg.motionOk);
    // Frame generation v2 (default): motion both ways with an occlusion check, HUD protection and
    // vsync-locked pacing (every screen refresh gets the frame for its own moment). It shares the canvas'
    // WebGL2 context with v1, so the engine can be switched while streaming; if it can't start, v1 is used.
    const gl2 = cv.getContext("webgl2") as WebGL2RenderingContext;
    let fg2: FramegenV2 | null = null;
    let ghud: GlHud | null = null, ghudOn = false, ghudFail = false;
    // 5.2.173 black screens (leaq: "restart checkpoint" fades; FiveM shows 900-1000 there): in Uncapped, while the Xbox
    // picture is fully black, extra black frames are sent about every 1 ms. They cost only a clear (no frame gen), so the
    // counter can show very high numbers for that moment; anything visible (spinner, text) ends it.
    let blackNow = false, blackAt = 0, blackN = 0, lastBoost = 0;
    const boostOn = () => blackNow && uncappedRun && !rtxWas;
    // 5.2.168: 6 real frames kept (was 4), so the bigger Smoothest buffer always has an older frame to blend from.
    const SLOTS = 6;
    try { fg2 = new FramegenV2(gl2, SLOTS); } catch (e) { log(`frame gen v2 could not start, using v1: ${String(e)}`); noticeCb.current?.("legacy"); }
    let pacer = new DisplayPacer(SLOTS);
    const rtpClock = new RtpClock();
    // 5.2.204 (log only): how evenly the pictures of the page draws advance in game time (gta6-evenness.ts).
    const even = new MotionEvenness();
    let lastPosMs = 0;
    // Auto quality: steps the motion search down when the screen misses refreshes (session only, not saved).
    let tuner = new AutoTuner();
    let lastRaf2 = 0, cutAt = 0, cuts = 0, tunerLevelWas = 0, statCutKey = "";
    // Uncapped: extra frames between screen refreshes on a fast timer (the screen still shows up to its refresh rate).
    let uncTimer = 0, uncOn = false, hzSavedAt = 0, hzWarned = false, lastR = 0, rafHold = 0;
    // 5.2.165: Uncapped page draws are started from the precise frame clock (worker) once due, not only from a page
    // timer. leaq's RTX 5060 log: the page timer fired only every ~16-18 ms (Windows' default timer step), so the page
    // drew 49-57 times a second at 165 Hz while frame gen made 160-217 frames a second; only page draws reach the screen.
    let rafPending = false, rafDue = 0;
    const rafGapMs = () => Math.max(1, 1000 / (2 * (savedHz() || 60)) - 0.5);
    // Minimized, or on another Opti Gods tab (5.2.173): nothing on screen, so no frames are checked or made.
    const paused = () => document.hidden || away.current;
    const rafFromClock = () => {
      if (!uncappedRun || rafPending || !raf || paused() || performance.now() < rafDue) return;
      rafPending = true; window.clearTimeout(rafHold); raf = requestAnimationFrame(draw);
    };
    // GPU time per made frame (WebGL timer queries; not every PC has them).
    const gpuTimer = gl2?.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
    let gpuQ: WebGLQuery | null = null;
    // Frames per game frame in this run: Uncapped = 8; in Uncapped mode the chosen multiplier is used as is
    // (no refresh rate limits it), and Max FPS = the screen's refresh rate.
    const runMult = (mult: number) => rtxWas && mult !== 1 ? 2 : mult === UNCAPPED ? 8 : mult === 0 ? Math.max(1, Math.round(hz / Math.max(1, srcN))) : Math.max(1, mult);
    // 5.2.159: the Uncapped clock runs on its own worker thread (pace-clock.worker.ts). If the worker can't start,
    // the old message-channel loop is used.
    let clock: Worker | null = null;
    try { clock = new Worker(new URL("../lib/pace-clock.worker.ts", import.meta.url), { type: "module" }); }
    catch (e) { log(`clock worker could not start, using the page loop: ${String(e)}`); }
    let tickN = 0, tickSum = 0, tickMax = 0;
    const uncCh = new MessageChannel();
    const kick = () => { if (clock) clock.postMessage({ wait: 1 }); else uncCh.port2.postMessage(0); };
    const mkTex = () => fg2 ? Array.from({ length: SLOTS }, () => {
      const t = gl2.createTexture()!;
      gl2.bindTexture(gl2.TEXTURE_2D, t);
      for (const [k, v] of [[gl2.TEXTURE_MIN_FILTER, gl2.LINEAR], [gl2.TEXTURE_MAG_FILTER, gl2.LINEAR], [gl2.TEXTURE_WRAP_S, gl2.CLAMP_TO_EDGE], [gl2.TEXTURE_WRAP_T, gl2.CLAMP_TO_EDGE]] as const) gl2.texParameteri(gl2.TEXTURE_2D, k, v);
      return t;
    }) : [];
    let ftex: WebGLTexture[] = mkTex();
    const v2 = () => !!fg2 && (sRef.current.engine ?? "v2") === "v2";
    let fadePairs = 0, fadeNow = false;
    let engWas = "", pairKey2 = "", v2Ready = false, latMs = 0, glErrs = 0;
    // Pacing buffer limits in use (recomputed only when the presets or the saved buffer change).
    let rule: PacingRule = pacingRule(0, 6, false), ruleFor: [number, number, boolean] = [-1, -1, false];
    const fg2Settings = (): FramegenV2Settings => {
      const S = sRef.current;
      // 5.2.204: Low-end GPU limits the motion search to 7 here, when it is used. The button used to write 7 (and
      // 25% sharpening) into the saved settings, which overwrote what the user had tuned by hand.
      const lowEnd = ((S.presets ?? 0) & PRESET_LOW_END) !== 0, range = S.searchRange ?? 10;
      return { ...DEFAULT_FG2, occlusionStrictness: S.occl ?? 0.5, ghostSuppression: S.ghost ?? 5, characterLock: S.charLock ?? 0.015, sharpen: S.sharpen, bright: S.bright ?? 0, look: S.look ?? 0,
        hudAuto: S.hudAuto ?? true, hudZones: (S.hudZones ?? GTA_HUD_ZONES) as HudZone[], searchRange: lowEnd ? Math.min(range, LOW_END_SEARCH_RANGE) : range, temporalPredictor: S.temporal ?? true,
        flowSmoothing: S.flowSmooth ?? true, debugView: (S.debugView ?? 0) as FramegenV2Settings["debugView"], blur: S.blur ?? 0, adaptiveStrength: S.antiSmear ?? true, lite: lowEnd };
    };
    log(`frame gen v2 ${fg2 ? "ready" : "not available"}`);
    // 96x54 sample split into 12x6 areas: a frame counts as new when any one area changed, so small
    // movement (a walking character far away) is not mistaken for a repeated frame.
    const SW = 96, SH = 54, GX = 12, GY = 6;
    const sample = document.createElement("canvas"); sample.width = SW; sample.height = SH; // GPU canvas (not willReadFrequently): the graphics card shrinks the 1080p frame to 96x54 and only that tiny
    // picture is read back. A CPU canvas had to copy the whole decoded frame off the graphics card 60 times a second.
    const sctx = sample.getContext("2d", { willReadFrequently: false })!;
    const cell = new Float32Array(GX * GY);
    const sorted = new Float32Array(GX * GY);
    let diagAt = 0, diagMax = 0, diagDup = 0, diagNew = 0, diagEarly = 0;
    // 5.2.201 (log only): the longest gap of these 10 s at each stage and when it began (how long after the previous
    // 10 s lines). leaq's 15 Dec Xbox logs (5.2.199) have one hole of about 100 ms in every 10 s; these show which
    // stage stopped. gap (gta6-gap-probe.ts) reads WebRTC's counters while such a gap is still open.
    const lg = { arr: 0, arrAt: 0, arrRtp: -1, burst: 0, burstEnd: 0, fresh: 0, freshAt: 0, made: 0, madeAt: 0, tick: 0, tickAt: 0, draw: 0, drawAt: 0, upMax: 0 };
    let tickPrev = 0;
    const gap = new GapProbe({
      stats: async () => { const pc = (sess.current.player as any)?._peerConnection as RTCPeerConnection | undefined; return pc && typeof pc.getStats === "function" && pc.connectionState === "connected" ? readRtc(await pc.getStats()) : null; },
      now: () => performance.now(), later: (f, ms) => { window.setTimeout(f, ms); }, log,
      alive: () => !!raf && !paused() && performance.now() - connectedAt.current > 5000,
    });
    // 5.2.202: a "stuck stream" freeze (video data keeps arriving, no frame gets completed; 3.07 s each in leaq's
    // 16 Dec Xbox logs) is answered with a request for a fresh picture after about a quarter of a second. See
    // gta6-stall-guard.ts. The spacing between two answered freezes is the one askKeyframe uses.
    const stall = new StallGuard({
      stats: async () => { const pc = (sess.current.player as any)?._peerConnection as RTCPeerConnection | undefined; return pc && typeof pc.getStats === "function" && pc.connectionState === "connected" ? readRtc(await pc.getStats()) : null; },
      now: () => performance.now(), later: (f, ms) => { window.setTimeout(f, ms); }, log,
      alive: () => !!raf && !paused() && document.visibilityState === "visible" && performance.now() - connectedAt.current > 5000,
      ask: (ifr) => {
        const c = (sess.current.player as any)?._channels?.control;
        if (!c || typeof c.requestKeyframeRequest !== "function") return false;
        c.requestKeyframeRequest(ifr); lastKfReq = performance.now();
        return true;
      },
    });
    const pollGaps = (t: number) => { gap.poll(t, lastArrive, diagAt); stall.poll(t, lastArrive, busyMs ? 15000 : 5000); };
    // One frame-clock tick on the page (Uncapped): a long gap between two ticks means the page itself paused.
    const noteTick = (t: number) => {
      if (tickPrev) { const g = t - tickPrev; if (g > lg.tick && g < 5000) { lg.tick = g; lg.tickAt = tickPrev - diagAt; } }
      tickPrev = t; pollGaps(t);
    };
    const diagMotion: number[] = [];
    let effM = 1, srcRes = "", dstRes = "";
    let video: HTMLVideoElement | null = null, lastU = 0, uMs = 33.3, uCount = 0, prev: Uint8ClampedArray | null = null, raf = 0, lastKey = "", rafLast = 0, hz = 60, tick = 0;
    const sent: number[] = [], uniq: number[] = [], out: number[] = [], dts: number[] = [], raf1: number[] = [], gaps: number[] = [];
    let lastOut = 0, diagSent = 0;
    // shownAt: when the newest real frame started being shown; period: time each real frame is shown.
    let shownAt = 0, period = 33.3, realN = 0, stagedAt = 0, srcN = 30, paced = 0, lateN = 0;
    // 1% low: the slowest 1% of frame-to-frame gaps on screen over the last few seconds.
    // Timing for the error log (every 10 s): where each frame's time goes, to find what holds the FPS down.
    const perf = { chk: 0, chkMax: 0, chkN: 0, bg: 0, bgMax: 0, bgN: 0, up: 0, upN: 0, cpu: 0, cpuMax: 0, cpuN: 0, rafs: 0, miss: 0, gpu: 0, gpuN: 0 };
    let shownTot = 0, madeTot = 0, madeT0 = 0, madeD = 0, picDirty = false;
    // 5.2.199: time between made frames in Uncapped, for the log: the direct measure of how even the pacing is.
    const madeGaps = new Float32Array(4096); let madeGapN = 0, madeAt = 0;
    const madeText = () => {
      const n = madeGapN; madeGapN = 0;
      if (n < 20) return "-";
      const q = madeGaps.slice(0, n).sort(), lim = 2500 / (Math.max(1, srcN) * runMult(sRef.current.mult | 0));
      let long = 0; for (let i = n - 1; i >= 0 && q[i] > lim; i--) long++;
      return `p50 ${q[n >> 1].toFixed(1)} p95 ${q[Math.floor(n * 0.95)].toFixed(1)} max ${q[n - 1].toFixed(1)} ms, ${long} longer than ${lim.toFixed(1)} ms (2.5 steps)`;
    };
    const shown = (now: number) => { shownTot++; if (lastOut && now - lastOut < 500) { gaps.push(now - lastOut); if (gaps.length > 600) gaps.shift(); } lastOut = now; out.push(now); };
    const low1 = () => { if (gaps.length < 20) return 0; const q = gaps.slice().sort((x, y) => y - x); return 1000 / q[Math.floor(q.length / 100)]; };
    const RATES = [60, 75, 90, 100, 120, 144, 165, 170, 175, 180, 200, 240, 280, 300, 360];
    const recent = (a: number[], now: number) => { while (a.length && now - a[0] > 1000) a.shift(); return a.length; };
    // RTX + frame gen: Opti Gods makes the in-between frames at the stream's own size, then feeds them to a
    // video element so NVIDIA RTX Video Super Resolution upscales them to the screen. If the feed shows no
    // frames within 3 seconds, it falls back to RTX alone and says so on the counter.
    const rv = rtxV.current;
    let gen: any = null, genW: any = null, capTrack: any = null, rtxFail = false, rtxWas = false, rtxSince = 0, rtxFrames = 0;
    // RTX + frame gen v2 smoothness check: for 5 s compare the frames the RTX video presents with the frames we made.
    let rtxChk: { from: number; fed: number; shownAt0: number; feedT: number[]; showT: number[] } | null = null, rtxChecked = false;
    const spread = (t: number[]) => { if (t.length < 20) return 0; const g = t.slice(1).map((v, i) => v - t[i]).sort((a, b) => a - b); return g[Math.floor(g.length * 0.95)] - g[g.length >> 1]; };
    const rtxFg = () => { const S = sRef.current; return !glLost && !!S.vsr && S.enabled && fgOn(S.mult) && !rtxFail && !!rv; };
    // Canvas capture: the fallback when the track generator can't make video frames on this PC.
    let seenTok = 0;
    const watchRtx = () => { if (!rv) return; const tok = ++seenTok; rv.requestVideoFrameCallback(function seen(t) { if (tok !== seenTok) return; rtxFrames++; if (rtxChk) rtxChk.showT.push(t); rv.requestVideoFrameCallback(seen); }); };
    const useCapture = () => {
      if (!rv) return;
      const st = (cv as any).captureStream?.(0) as MediaStream | undefined;
      if (!st) throw new Error("this Windows WebView can't feed generated frames to a video");
      capTrack = st.getVideoTracks()[0]; rv.srcObject = st; log("RTX + frame gen: feeding frames (canvas capture)");
    };
    const rtxStart = () => {
      if (!rv) return;
      if (!gen && !capTrack) {
        const G = (window as any).MediaStreamTrackGenerator;
        if (G && typeof (window as any).VideoFrame === "function") { gen = new G({ kind: "video" }); genW = gen.writable.getWriter(); rv.srcObject = new MediaStream([gen]); log("RTX + frame gen: feeding frames (track generator)"); }
        else useCapture();
        watchRtx();
      }
      void rv.play().catch((e: unknown) => log(`RTX + frame gen video: ${String(e)}`));
      // The 3 s check starts at the first frame we actually feed (5.2.151 log: it started before the stream
      // connected, so it always "failed" and turned frame gen off, leaving 30 FPS).
      rtxSince = 0; rtxFrames = 0;
    };
    const feed = (now: number) => {
      if (!rtxSince) rtxSince = now;
      if (genW) {
        if (genW.desiredSize !== null && genW.desiredSize <= 0) return; // the video is behind: skip this frame
        let f: any;
        try { f = new (window as any).VideoFrame(cv, { timestamp: Math.round(now * 1000) }); }
        catch (e) {
          // 5.2.139 log: "Failed to construct 'VideoFrame'" on an RTX 5060. Switch to canvas capture instead of giving up on RTX + frame gen.
          log(`RTX + frame gen: track generator failed (${String(e)}), switching to canvas capture`);
          try { genW.close?.(); gen.stop?.(); } catch { /* already stopped */ }
          genW = null; gen = null;
          useCapture(); watchRtx(); void rv?.play().catch(() => {}); rtxSince = now; rtxFrames = 0;
          capTrack?.requestFrame?.();
          return;
        }
        genW.write(f).catch(() => { try { f.close(); } catch { /* closed */ } });
      } else capTrack?.requestFrame?.();
      if (rtxChk) { rtxChk.fed++; rtxChk.feedT.push(now); }
    };
    const direct = () => { const S = sRef.current; return glLost || !S.enabled || (!!S.vsr && !rtxFg() && !(rtxFail && fgOn(S.mult))); }; // RTX feed failed: keep frame gen, drop RTX
    // Cadence lock: the Xbox streams 60 frames a second and a 30 FPS game changes only every other one.
    // Each stream frame's slot comes from its RTP timestamp (90 kHz clock, 1500 per 1/60 s), so the new
    // game frames always sit on the same odd or even slot. The slot whose frames change more is locked as
    // the "new frame" slot, so every game frame counts once, also in slow or still scenes (the old
    // change-only check missed many of them there: game FPS read 15-25, 2x fell under 60, 1% low under 30).
    const cadence = new Cadence();
    let slotSrc = "none";
    // 5.2.159: in Uncapped, once the cadence is locked only 3 of every 12 frames get the picture check (it read
    // back pixels on the main thread for every frame: ~3.9 ms x 560 per 10 s); the rest go by their RTP slot.
    let chkPhase = 0;
    // 5.2.172: what one picture check costs (it waits for the graphics card). RTX 3060 friend's 5.2.171 log, fullscreen while
    // screen sharing: 11-16 ms per check, and while the game's frame rate was irregular every frame was checked (483-556
    // per 10 s = 5-6 s of every 10 s spent waiting), so frames made fell from ~200 to 100-130/s. Above 4 ms a check,
    // (2.5 ms since 5.2.173) the irregular mode checks 3 frames in a row out of every 6 (9 above 8 ms); the frames between follow the slot pattern.
    let chkCost = 0, chkLimited = false, chkSkipEarly = 0, smartWas = false;
    // Black Xbox picture (loading, "restart checkpoint" fades): see boostOn. d = the 96x54 picture.
    const noteBlack = (d: Uint8ClampedArray, now: number) => {
      let lum = 0, top = 0;
      for (let i = 0; i < d.length; i += 4) { const v = d[i] + d[i + 1] + d[i + 2]; lum += v; if (v > top) top = v; }
      const black = lum / (SW * SH * 3) < 3 && top < 72;
      if (black === blackNow) return;
      blackNow = black;
      if (black) { blackAt = now; blackN = 0; if (uncappedRun && !rtxWas) log("black screen: extra black frames on"); }
      else if (blackN) log(`black screen over after ${((now - blackAt) / 1000).toFixed(1)} s: ${blackN} extra black frames (${Math.round(blackN * 1000 / Math.max(1, now - blackAt))}/s)`);
    };
    // How much picture d differs from picture p (both 96x54): mx = the area that changed most, md = the median area
    // (the even, whole-picture encoder noise), motion = mx - md, m = the whole picture's average change.
    const picDiff = (d: Uint8ClampedArray, p: Uint8ClampedArray) => {
      cell.fill(0); let s = 0;
      for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
        const i = (y * SW + x) * 4;
        const v = Math.abs(d[i] - p[i]) + Math.abs(d[i + 1] - p[i + 1]) + Math.abs(d[i + 2] - p[i + 2]);
        s += v; cell[((y * GY) / SH | 0) * GX + ((x * GX) / SW | 0)] += v;
      }
      const per = (SW / GX) * (SH / GY) * 3;
      let mx = 0; for (let k = 0; k < cell.length; k++) { sorted[k] = cell[k] / per; mx = Math.max(mx, sorted[k]); }
      sorted.sort(); const md = sorted[sorted.length >> 1];
      return { mx, md, motion: mx - md, m: s / (SW * SH * 3) };
    };
    // 5.2.199: in Uncapped, while the game's frame rate is regular, the picture check runs on its own worker
    // (picture-check.worker.ts) instead of stopping the page's thread 15 times a second for 1.5-6 ms each (up to 37 ms
    // in leaq's 15 Dec Xbox logs; replay test at 8x: about 4 fewer late frames and 1 fewer visible hold every second).
    // Frames are counted by their slot at once, as 9 of every 12 already were; the result only updates the lock a few
    // ms later. Capped mode, RTX, or a worker that can't run: the check stays on the page's thread.
    let chkW: Worker | null = null, chkSeq = 0, chkBusy = 0, chkLost = 0, chkFrame = 0;
    // 5.2.203: the same while the game's frame rate is irregular. There the picture has to decide each frame, so the
    // frame waits in waitQ (gta6-frame-wait.ts) until the worker's picture of it is back, and the page's thread keeps
    // making frames meanwhile. Until 5.2.202 the page's thread read those pictures back itself: about 2 ms each (up to
    // 20) on leaq's RTX 5060 and 6-20 ms (up to 95) on a tester's RTX 4060 in their 16 Dec Xbox logs. Replay test with
    // the tester's cost at 8x: 150-200 frames made a second with a hold over 50 ms about once a second on the page's
    // thread, 210-232 and almost none off it.
    type Held = { pic: VideoFrame; rtp: number };
    const chkSent = new Map<number, { slot: number; at: number; n: number; w?: Waiting<Held> }>();
    let chkPrev: { slot: number; d: Uint8ClampedArray } | null = null;
    // bgCost = what one check costs on the worker (median of the last 32). Above 8 ms the frame right after a new one
    // is not sent: it counts as a repeat, as on the page's thread since 5.2.176. Above 18 ms the answer comes too late
    // to wait for: frames go by the stream's rhythm at once, and 3 of every 6 are still checked to keep that rhythm right.
    const bgCosts: number[] = []; let bgCost = 0, bgSkip = false, bgNoWait = false, waitPhase = 0, waitNewAt = 0, waitSaid = false;
    const closePic = (w: Waiting<Held>) => { try { w.frame.pic.close(); } catch { /* already closed */ } };
    const waitQ = new FrameWait<Held>(cadence, picDiff, (w, isNew, cut, st, now) => {
      try {
        slotSrc = "rtp";
        if (st) { diagMax = Math.max(diagMax, st.mx); if (diagMotion.length < 1200) diagMotion.push(Math.round(st.motion * 10) / 10); }
        if (!isNew) diagDup++;
        else { diagNew++; if (st && waitNewAt && w.at - waitNewAt < 25) diagEarly++; waitNewAt = w.at; newFrame(now, w.frame.pic, w.frame.rtp, undefined, cut); }
      } catch (e) { reportGta6Error("own player layer", e); }
      finally { closePic(w); }
    }, closePic);
    const chkOff = (why: string) => { if (!chkW) return; chkW.terminate(); chkW = null; chkSent.clear(); chkPrev = null; waitQ.flush(performance.now(), true); log(`picture checks stay on the page's thread: ${why}`); };
    if (uncappedRun && typeof (window as any).VideoFrame === "function" && typeof (window as any).OffscreenCanvas === "function") {
      try {
        chkW = new Worker(new URL("../lib/picture-check.worker.ts", import.meta.url), { type: "module" });
        chkW.onmessage = (e: MessageEvent<{ id: number; d?: Uint8ClampedArray; ms?: number; error?: string }>) => {
          const r = e.data, q = chkSent.get(r.id);
          if (!q) return;
          chkSent.delete(r.id);
          const t = performance.now();
          if (r.error || !r.d) { chkPrev = null; if (q.w) waitQ.fail(q.w, t); if (++chkLost >= 3) chkOff(r.error || "no picture came back"); return; }
          if (!perf.bgN && !chkLost && chkSeq <= 3) log("picture checks now run off the page's thread");
          chkLost = 0;
          const c = r.ms ?? 0; perf.bg += c; perf.bgN++; if (c > perf.bgMax) perf.bgMax = c;
          bgCosts.push(c); if (bgCosts.length > 32) bgCosts.shift();
          { const sorted_ = bgCosts.slice().sort((a, b) => a - b); bgCost = sorted_[sorted_.length >> 1]; }
          noteBlack(r.d, q.at);
          // 5.2.203: a frame that was waiting for this picture is decided now. Otherwise (a sample while the frame rate
          // is regular, or an answer that came after its frame was counted by its slot) it only updates what the lock knows.
          const waited = !!q.w && waitQ.answer(q.w, r.d, t);
          if (!(waited && q.w!.byPicture) && chkPrev && chkPrev.slot === q.slot - 1) {
            const st = picDiff(r.d, chkPrev.d);
            cadence.note(q.at, q.slot, Math.max(st.motion, st.md), st.m > 40, st.md);
            diagMax = Math.max(diagMax, st.mx);
            if (diagMotion.length < 1200) diagMotion.push(Math.round(st.motion * 10) / 10);
          }
          chkPrev = { slot: q.slot, d: r.d };
          if (!waited) waitQ.seen(q.slot, r.d);
        };
        chkW.onerror = (e) => chkOff(e.message || "the worker was blocked");
      } catch (e) { chkW = null; log(`picture checks stay on the page's thread: ${String(e)}`); }
    }
    // Sends a copy of this frame to the worker. 0 = no worker (check it here on the page's thread), 1 = sent,
    // 2 = not sent because the worker is still busy. w = the frame waiting for this answer (5.2.203).
    const sendCheck = (frame: VideoFrame | undefined, slot: number, at: number, w?: Waiting<Held>): 0 | 1 | 2 => {
      if (!chkW || !video) return 0;
      // No answer after 1.5 s and 60 more frames: drop what is waiting. Three times in a row: the worker is not working.
      const first = chkSent.values().next().value;
      if (first && at - first.at > 1500 && chkFrame - first.n > 60) { chkSent.clear(); chkPrev = null; if (++chkLost >= 3) { chkOff("the worker stopped answering"); return 0; } }
      // The worker is still on earlier frames (one check can take 15-37 ms): skip this check, don't queue frames up.
      if (chkSent.size >= 3) { chkBusy++; return 2; }
      let f: VideoFrame | null = null;
      try {
        f = frame ? frame.clone() : new VideoFrame(video);
        const id = ++chkSeq;
        chkW.postMessage({ id, frame: f }, [f]);
        chkSent.set(id, { slot, at, n: chkFrame, w });
        return 1;
      } catch (e) { try { f?.close(); } catch { /* already closed */ } chkOff(String(e)); return 0; }
    };
    // RTP step check (log only): if the Xbox's frame steps are not exactly 1500 (e.g. 1501/1502 at 59.94 FPS),
    // rounding rtp / 1500 slips a slot now and then, which would explain the climbing "resyncs".
    let rtpPrev = -1, rtpOddN = 0, rtpOdd = 0, rtpStepN = 0, rtpSlot = 0;
    let lastArrive = 0, rafN = 0, rafT0 = 0, shownT0 = 0, rafNewN = 0;
    // 5.2.164 freeze evidence: WebRTC's network counters every second (packets and data that reached this PC, loss,
    // round trip), so each freeze line can say whether the Xbox stopped sending or the frames were stuck on the way.
    type NetS = { t: number; pk: number; kb: number; lost: number; pli: number; fr: number; rtt: number };
    const net: NetS[] = []; let lastKfReq = 0, burstAt = 0, burstN = 0, maxRafGap = 0, lastRafAt = 0, pathId = "", jbDelay = -1, jbCount = 0;
    // 5.2.171 busy network: a download on the same connection holds the Xbox's frames up and then delivers them in
    // bunches. Leaq's two download logs: 47 freezes of 0.4-0.8 s, each followed by 8-20 frames at once, round trip
    // 104 -> 332 ms, about 10% of frames dropped by WebRTC, and the Xbox fell to 720p. With the 0 ms WebRTC buffer
    // those late bunches are thrown away. 3 network freezes within 20 s turns this mode on: WebRTC may hold 100 ms
    // (160 ms if freezes continue after 20 s) so the bunches play out evenly. Back to 0 after 45 s without a freeze.
    // 5.2.178: only short freezes (under 0.9 s) count. Leaq's five logs of 11 Dec: pauses of 1-4.8 s in groups, with
    // clean video in between (late p50 8 ms). The mode came on after each group (25-59% of the session); WebRTC then
    // held ~70-85 ms more (measured from its counters), and for the next 10-20 s frames reached the pacer 25-92 ms
    // late, so frames made fell from ~235 to 12-104 a second. A 100 ms buffer cannot bridge a pause of a second or
    // more; with the mode off, the same logs are back at full speed right after a pause. A long pause is logged as
    // a dropout and keeps the mode off for the next 20 s (its shorter pieces belong to the same dropout).
    const netFreezes: number[] = []; let busyMs = 0, busySince = 0, lastNetFreeze = 0, lastDropout = -1e9;
    const noteNetFreeze = (now: number, gap: number) => {
      if (gap >= 900) {
        lastDropout = now; netFreezes.length = 0;
        log(`connection dropout: ${(gap / 1000).toFixed(1)} s without video. Extra buffering cannot cover a pause this long, so the delay stays as low as it was`);
        return;
      }
      if (now - lastDropout < 20000) return;
      lastNetFreeze = now; netFreezes.push(now);
      while (netFreezes.length && netFreezes[0] < now - 20000) netFreezes.shift();
      if (netFreezes.length < 3) return;
      const want = busyMs === 0 ? 100 : busyMs < 160 && now - busySince > 20000 ? 160 : busyMs;
      if (want === busyMs) return;
      if (!busyMs) busySince = now;
      log(`busy network: ${netFreezes.length} short freezes in 20 s; WebRTC may now hold up to ${want} ms of video so late frames play evenly instead of being dropped`);
      busyMs = want;
    };
    const askKeyframe = (why: string) => {
      // 5.2.168: at most one every 5 s. Leaq's log: during a bad network patch we asked every 1-2 s; each keyframe is a
      // very large frame, which adds to the congestion, and the Xbox then dropped the stream from 1080p to 720p.
      // 5.2.171: at most one every 15 s while the network is busy.
      const now = performance.now(); if (now - lastKfReq < (busyMs ? 15000 : 5000)) return; lastKfReq = now;
      try { (sess.current.player as any)?._channels?.control?.requestKeyframeRequest?.(true); log(`keyframe asked from the Xbox (${why})`); } catch { /* optional */ }
    };
    const netTimer = window.setInterval(() => {
      const pc = (sess.current.player as any)?._peerConnection as RTCPeerConnection | undefined;
      if (!pc || typeof pc.getStats !== "function" || pc.connectionState !== "connected") return;
      // 5.2.169: ask WebRTC for the smallest video buffer (a preference; the browser may keep more).
      // 5.2.171: more while the network is busy (see noteNetFreeze), back to 0 once it has been calm for 45 s.
      if (busyMs && performance.now() - lastNetFreeze > 45000) { log(`busy network over: no freeze for 45 s, WebRTC video buffer back to 0 ms`); busyMs = 0; netFreezes.length = 0; }
      for (const rx of pc.getReceivers()) { const r = rx as any; if (rx.track?.kind === "video" && "jitterBufferTarget" in r && r.jitterBufferTarget !== busyMs) { try { r.jitterBufferTarget = busyMs; log(`video jitterBufferTarget set to ${busyMs}`); } catch (e) { log(`video jitterBufferTarget ${busyMs} refused: ${String(e)}`); } } }
      const readAt = performance.now();
      void pc.getStats().then(r => {
        try { gap.setBase(readRtc(r), readAt); } catch { /* log only */ }
        let v: any = null, rtt = -1, pairId = "", pair: any = null;
        const byId = new Map<string, any>();
        r.forEach((x: any) => { byId.set(x.id, x); if (x.type === "inbound-rtp" && x.kind === "video") v = x; if (x.type === "transport" && x.selectedCandidatePairId) pairId = x.selectedCandidatePairId; });
        // 5.2.178: round trip of the pair that really carries the stream. The last "nominated" pair in the list was
        // used before, which can be an unused one (the 11 Dec logs read 1351 ms and 518 ms for whole sessions).
        pair = pairId ? byId.get(pairId) : null;
        if (!pair) byId.forEach((x: any) => { if (x.type === "candidate-pair" && x.state === "succeeded" && (x.selected || x.nominated) && (!pair || (x.bytesReceived ?? 0) > (pair.bytesReceived ?? 0))) pair = x; });
        if (pair && typeof pair.currentRoundTripTime === "number") rtt = pair.currentRoundTripTime * 1000;
        if (pair && pair.id !== pathId) {
          pathId = pair.id;
          const lc = byId.get(pair.localCandidateId), rc = byId.get(pair.remoteCandidateId);
          const kind = (c: any) => !c ? "unknown" : c.candidateType === "relay" ? "relay server" : c.candidateType === "srflx" ? "public address" : c.candidateType === "prflx" ? "address learned while connecting" : "own network address";
          const la = String(lc?.address ?? lc?.ip ?? ""), ra = String(rc?.address ?? rc?.ip ?? "");
          // Network part (first 64 bits) of an IPv6 address; "" for IPv4, a hidden address or a Teredo address
          // (2001:0::/32 goes over the internet, and two Teredo addresses can share their first 64 bits).
          const net6 = (a: string) => {
            if (!a.includes(":")) return "";
            const [h, t] = a.split("%")[0].split("::"), hs = h ? h.split(":") : [], ts = t ? t.split(":") : [];
            const all = t === undefined ? hs : [...hs, ...Array(Math.max(0, 8 - hs.length - ts.length)).fill("0"), ...ts];
            const n = all.length === 8 ? all.slice(0, 4).map(x => parseInt(x, 16).toString(16)).join(":") : "";
            return n === "0:0:0:0" || n.startsWith("2001:0:") ? "" : n;
          };
          const lan = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|fe80:)/i.test(ra) || (!!net6(ra) && net6(ra) === net6(la));
          const where = !ra ? "address not shown" : lan ? "inside the home network" : ra.includes(":") && !net6(la) ? "IPv6 address, cannot tell from here whether it is inside the home network" : "outside the home network";
          // Only stated when the Xbox's address is known to be in the home network and this PC is not going through a VPN.
          const direct = lan && lc?.candidateType === "host" && lc?.networkType !== "vpn";
          log(`stream path: this PC (${kind(lc)}${lc?.networkType ? `, ${lc.networkType}` : ""}) to the Xbox (${kind(rc)}, ${where}), ${lc?.protocol ?? "?"}${direct ? ". Direct between the two devices: the internet line is not part of this path" : ""}`);
        }
        if (!v) return;
        const cur: NetS = { t: performance.now(), pk: v.packetsReceived ?? 0, kb: (v.bytesReceived ?? 0) / 1024, lost: v.packetsLost ?? 0, pli: v.pliCount ?? 0, fr: v.framesReceived ?? 0, rtt };
        const last = net[net.length - 1];
        // The browser already asks the Xbox for a fresh picture itself when one is damaged (pli), and resends small
        // losses (nack), so only a big loss in one second needs our own request.
        if (last && cur.lost - last.lost >= 20) askKeyframe(`${cur.lost - last.lost} packets lost`);
        net.push(cur); if (net.length > 8) net.shift();
      }).catch(() => {});
    }, 1000);
    const netText = () => {
      if (net.length < 2) return "network counters not ready";
      const per = net.slice(1).map((c, i) => { const a = net[i], dt = Math.max(0.2, (c.t - a.t) / 1000); return `${Math.round((c.pk - a.pk) / dt)} pk/${Math.round((c.fr - a.fr) / dt)} fr`; });
      const l = net[net.length - 1];
      return `last seconds (packets/frames per s, oldest first): ${per.join(", ")}; lost total ${l.lost}, round trip ${l.rtt >= 0 ? `${Math.round(l.rtt)} ms` : "?"}`;
    };
    // 5.2.170: Uncapped takes frames straight from the video track as they are decoded. requestVideoFrameCallback
    // only runs on page draws (57 a second in the 5.2.169 log), so a frame could wait up to ~17 ms to be noticed.
    // The callback keeps running to measure that wait, and takes over again if the track reader goes quiet.
    let source: FrameSource | null = null, sourceTrack: MediaStreamTrack | null = null, sourceAt = 0;
    const seenAt = new Map<number, number>(), noticed: number[] = [];
    const startSource = () => {
      const track = (video?.srcObject as MediaStream | null)?.getVideoTracks?.()[0];
      if (!uncappedRun || !track || track === sourceTrack) return;
      source?.stop(); sourceTrack = track; sourceAt = 0; seenAt.clear();
      source = startFrameSource(track, (frame, rtp) => {
        if (!sourceAt) log("frames now come straight from the video track");
        sourceAt = performance.now();
        seenAt.set(rtp, sourceAt); if (seenAt.size > 60) seenAt.delete(seenAt.keys().next().value!);
        onFrame(sourceAt, { rtpTimestamp: rtp }, frame);
      }, (why) => { log(`direct frame reading off: ${why}`); sourceAt = 0; });
    };
    // A new game frame: count it and hand its picture to frame generation. now = when it was counted: on arrival, or
    // (5.2.203) when its picture check came back, so the pacer times the frame from when it could really be used.
    const newFrame = (now: number, picture: HTMLVideoElement | VideoFrame, rtp: unknown, meta: any, cut: boolean) => {
      if (!video) return;
      if (lastU) { const du = now - lastU; if (du < 250) uMs = uMs * 0.85 + du * 0.15; if (du > lg.fresh && du < 5000) { lg.fresh = du; lg.freshAt = lastU - diagAt; } }
      lastU = now; uCount++; uniq.push(now);
      if (direct()) shown(now);
      if (!direct()) {
        try {
          if (v2() && fg2) {
            // v2: upload into a free slot, build its motion pyramid, and queue it on the media clock.
            const slot = pacer.freeSlot(), u0 = performance.now();
            gl2.bindTexture(gl2.TEXTURE_2D, ftex[slot]); gl2.pixelStorei(gl2.UNPACK_FLIP_Y_WEBGL, false);
            gl2.texImage2D(gl2.TEXTURE_2D, 0, gl2.RGBA8, gl2.RGBA, gl2.UNSIGNED_BYTE, picture);
            fg2.resize(video.videoWidth, video.videoHeight, curW || video.videoWidth, curH || video.videoHeight);
            fg2.buildPyramid(slot, ftex[slot]); { const up = performance.now() - u0; perf.up += up; perf.upN++; if (up > lg.upMax) lg.upMax = up; }
            const sec = typeof rtp === "number" ? rtpClock.toSeconds(rtp) : typeof meta?.mediaTime === "number" ? meta.mediaTime : now / 1000;
            pacer.push(slot, sec, now, cut, performance.now()); realN++;
          }
          // Frame pacing: hold the new real frame and show it on an even clock (see paint()).
          else if (sRef.current.pace) { if (fg.stage(video, cut, (mixOf(sRef.current) & MIX_TRACK) !== 0)) { realN++; lateN++; shownAt = now; period = 1000 / srcN; } stagedAt = now; }
          else { fg.push(video, cut, (mixOf(sRef.current) & MIX_TRACK) !== 0); shownAt = now; period = uMs; realN++; }
        } catch (e) { reportGta6Error("own player layer", e); }
      }
      else { fg.reset(); pacer.reset(); fg2?.reset(); v2Ready = false; }
    };
    const onFrame = (_t: number, meta?: any, direct_?: VideoFrame) => {
      if (!video) return;
      const now = performance.now();
      if (!direct_ && sourceAt && now - sourceAt < 1000) {
        const a = seenAt.get(meta?.rtpTimestamp);
        if (a !== undefined && noticed.length < 900) noticed.push(now - a);
        video.requestVideoFrameCallback(onFrame);
        return;
      }
      // 5.2.173: on another Opti Gods tab or minimized: keep the stream (sound, controller) but skip the picture
      // check and frame upload; drawing restarts with fresh pacing on return.
      if (paused()) { lastArrive = now; prev = null; waitQ.clear(); if (!direct_) video.requestVideoFrameCallback(onFrame); return; }
      const picture: HTMLVideoElement | VideoFrame = direct_ ?? video;
      sent.push(now); diagSent++; chkFrame++;
      // Freeze recorder: a gap in the video from the Xbox (network or console) is logged with its length,
      // so a short freeze can be told apart from the PC pausing the picture (logged in draw()).
      if (burstAt && now - burstAt < 300) burstN++;
      else if (burstAt) { log(`after the freeze: ${burstN} frames arrived in the first 300 ms (${burstN >= 8 ? "a burst: frames were held up on the way and then delivered" : "normal pace: no backlog followed"})`); burstAt = 0; }
      // 5.2.202: a stuck stream that the stall guard ended early (under 350 ms) is handled here too.
      if (lastArrive > 0 && (now - lastArrive > 350 || stall.wasStuck(lastArrive)) && now - connectedAt.current > 5000) {
        const gap = now - lastArrive, rtpNow = meta?.rtpTimestamp;
        const rtpJump = typeof rtpNow === "number" && rtpPrev >= 0 ? Math.round(((rtpNow - rtpPrev) >>> 0) / 90) : -1;
        // 5.2.202: the stall guard read WebRTC's counters during this gap: video data kept arriving, no frame was completed.
        const stuck = stall.wasStuck(lastArrive);
        log(`freeze: no video for ${Math.round(gap)} ms; Xbox picture clock moved ${rtpJump >= 0 ? `${rtpJump} ms` : "?"} (${stuck ? "a stuck stream: the video data kept reaching this PC the whole time, but the browser completed no frame from it" : rtpJump < 0 ? "unknown" : rtpJump < 100 ? "this frame was made right after the last one, so it was held up or resent on the way here" : "the Xbox kept making frames, but the ones in between never arrived"}); page loop longest pause ${Math.round(maxRafGap)} ms; ${netText()}`);
        // Only when frames were lost on the way: if the Xbox's own picture paused, nothing is missing.
        // 5.2.171: and only when packets were really lost. Leaq's download logs asked 14 times with 1 packet lost in
        // total: the Xbox had skipped those frames itself, so the picture was intact and each keyframe only added data.
        burstAt = now; burstN = 0;
        // 5.2.199: after a pause of half a second or more the frame before the pause is stale. Motion tracking and
        // blending between it and the first new frame smear (leaq: smearing after drops), and frames still queued in the
        // pacer replay old motion. Start fresh from the first frame that arrives, as Unfreeze does.
        // 5.2.202: also after a stuck stream of any length (the picture restarts from a fresh key frame).
        if (gap >= 500 || stuck) { try { fg.reset(); pacer.reset(); fg2?.reset(); } catch { /* optional */ } pairKey2 = ""; statCutKey = ""; v2Ready = false; prev = null; chkPrev = null; waitQ.clear(); lastKey = ""; }
        // Not a network freeze when this PC paused the page (tabbed out, minimized) or the stream was reconnecting.
        // 5.2.202: nor when the stream was stuck: the data kept arriving, so it is no dropout and no reason to buffer
        // more, and the fresh picture that ended it was already asked for (by the stall guard or by the browser).
        if (!stuck) {
          if (document.visibilityState === "visible" && maxRafGap < 200 && gap < 5000) noteNetFreeze(now, gap);
          const lostNear = net.length >= 2 ? net[net.length - 1].lost - net[Math.max(0, net.length - 4)].lost : -1;
          if (rtpJump < 0 || rtpJump >= 100) { if (lostNear !== 0) askKeyframe("after a freeze"); else log("no keyframe asked: no packets were lost, the picture is intact"); }
        }
      }
      // 5.2.201 (log only): the longest gap between arriving frames, the Xbox's picture clock across it, and how many frames came right after it.
      if (now < lg.burstEnd) lg.burst++;
      if (lastArrive > 0) { const g = now - lastArrive; if (g > lg.arr && g < 5000) { lg.arr = g; lg.arrAt = lastArrive - diagAt; lg.arrRtp = typeof meta?.rtpTimestamp === "number" && rtpPrev >= 0 ? ((meta.rtpTimestamp - rtpPrev) >>> 0) / 90 : -1; lg.burst = 1; lg.burstEnd = now + 100; } }
      gap.arrived(now); stall.arrived(now);
      lastArrive = now;
      let dup = false, cut = false;
      const rtp = meta?.rtpTimestamp, pf = meta?.presentedFrames;
      // 5.2.169: count slots from the step between frames. The Xbox's steps are never exactly 1500 (1440/1530 in every log),
      // so rounding the absolute rtp / 1500 can slip a slot.
      if (typeof rtp === "number" && rtpPrev >= 0) { const d = (rtp - rtpPrev) >>> 0; if (d > 0) rtpSlot += d < 180000 ? Math.max(1, Math.round(d / 1500)) : 1; }
      const slot = typeof rtp === "number" ? rtpSlot : typeof pf === "number" ? pf : -1;
      if (typeof rtp === "number") {
        if (rtpPrev >= 0) { const dt = (rtp - rtpPrev) >>> 0; if (dt > 0 && dt < 2000) { rtpStepN++; if (dt !== 1500) { rtpOddN++; rtpOdd = dt; } } }
        rtpPrev = rtp;
      }
      // 5.2.203: irregular game frame rate in Uncapped: the frame waits for the worker's picture of it and is counted when
      // the answer is back, or after 20 ms by the stream's rhythm. Nothing is read back on the page's thread. With RTX on,
      // v1, or frames that don't come straight from the track, the check below is used as before.
      const offOK = uncappedRun && !!chkW && !!direct_ && typeof rtp === "number" && cadence.locked && !rtxWas && !direct() && v2() && !!fg2;
      if (waitQ.waiting) waitQ.flush(now, !offOK); // frames ahead of this one are decided first, always in arrival order
      if (offOK && (waitQ.waiting || cadence.isFree(now))) {
        let pic: VideoFrame | null = null;
        try { pic = direct_!.clone(); } catch { /* the frame can't be kept: it is decided below, at once */ }
        if (pic) {
          bgSkip = bgSkip ? bgCost > 6 : bgCost > 8;
          bgNoWait = bgNoWait ? bgCost > 14 : bgCost > 18;
          waitQ.deadlineMs = bgNoWait ? 0 : 20;
          if (!waitSaid) { waitSaid = true; log("irregular game frame rate: frames now wait for their picture check off the page's thread (20 ms at most)"); }
          // No copy goes to the worker when its answer would not be used: the frame rate is regular again (this frame only
          // queues behind the ones still waiting), the worker is too slow to wait for (3 of every 6 still go, for the
          // rhythm), or it is slow and this is the frame right after a new one.
          const free = cadence.isFree(now);
          const skip = !free || (bgNoWait ? (waitPhase++ % 6) >= 3 : bgSkip && !waitQ.waiting && cadence.sinceNew(slot) === 1);
          if (skip && free && !bgNoWait) chkSkipEarly++;
          const w = waitQ.add(slot, now, { pic, rtp });
          if (!skip) w.sent = sendCheck(direct_, slot, now, w) === 1;
          waitQ.flush(now);
          prev = null;
          return;
        }
        waitQ.flush(now, true);
      }
      // While the game's frame rate is irregular every frame is checked; once regular, a few of every 13 are.
      const locked = uncappedRun && cadence.locked && slot >= 0 && !cadence.isFree(now);
      // Uncapped only: Capped (leaq's approved 4x setup) keeps checking every frame.
      // 5.2.178: once limited, stay limited until a check costs under 1.5 ms (was 2.0). Leaq's 11 Dec logs: the cost
      // read 2.6-3.2 ms unlimited and 1.9-2.0 ms limited, so the mode flipped about once a second (793 times each way
      // in 23 minutes); every flip restarts the picture comparison, and the flip lines filled half the log.
      const limitK = !uncappedRun || !(chkLimited ? chkCost > 1.5 : chkCost > 2.5) ? 0 : chkCost > 8 ? 9 : 6; // 5.2.173: from 4 ms (leaq's 5060: 3.8-5 ms x 600 per 10 s with Low-end GPU off)
      if ((limitK > 0) !== chkLimited) { chkLimited = limitK > 0; log(chkLimited ? `picture checks limited: each costs ${chkCost.toFixed(1)} ms, so the irregular mode checks 3 of every ${limitK} frames` : `picture checks back to every frame when irregular (${chkCost.toFixed(1)} ms each)`); }
      // 5.2.176: irregular game frame rate and checks at 2.5-8 ms (leaq's 5060): instead of 3 of every 6 frames (the rest
      // guessed from the odd/even slot, often wrong when the game's frames are uneven), every frame 2+ slots after the last
      // new one is checked against the last checked picture; only the frame right after a new one is skipped as a repeat.
      // Same number of checks (~30/s), but each new game frame is seen by the picture, at most one slot late.
      const smartSkip = !locked && limitK === 6 && slot >= 0 && cadence.locked && cadence.isFree(now);
      // 5.2.178 (review): a new picture compares with the last checked one only while smart skipping; on a switch, start fresh.
      if (smartSkip !== smartWas) { smartWas = smartSkip; prev = null; }
      const since = cadence.sinceNew(slot);
      let doCheck = smartSkip ? (since >= 2 || since < 1)
        : !locked ? (!limitK || slot < 0 || !cadence.locked || (chkPhase++ % limitK) < 3)
        // 5.2.203: 3 of every 13, not 12. A game holding a steady 25 or 20 FPS repeats its pattern every 12 stream frames,
        // so the same 3 places were sampled every time and could miss the off-rhythm frames for as long as it lasted.
        : (chkPhase++ % (rtxWas ? 60 : 13)) < 3; // 5.2.169: RTX log, 15-25 ms per check
      if (smartSkip && !doCheck) chkSkipEarly++;
      // 5.2.199: regular frame rate in Uncapped: this check runs off the page's thread and the frame goes by its slot.
      if (doCheck && locked && sendCheck(direct_, slot, now)) doCheck = false;
      try {
        let d: Uint8ClampedArray | null = null;
        if (doCheck) {
          const c0 = performance.now(); sctx.drawImage(picture, 0, 0, SW, SH); d = sctx.getImageData(0, 0, SW, SH).data;
          const c = performance.now() - c0; perf.chk += c; perf.chkN++; if (c > perf.chkMax) perf.chkMax = c;
          chkCost = chkCost ? chkCost * 0.9 + Math.min(c, 60) * 0.1 : c;
          noteBlack(d, now);
        }
        if (d && prev) {
          const { mx, md, motion, m } = picDiff(d, prev); // motion = change in one area above the even, whole-picture encoder noise
          // The Xbox streams 60 frames a second; at 30 FPS every other frame repeats the last one with
          // a little extra detail from the encoder. A frame 1 stream frame after a new one must
          // change clearly to count, so that encoder detail is not taken for game movement.
          const early = lastU > 0 && now - lastU < 25;
          cut = m > 40;
          if (slot >= 0) {
            slotSrc = typeof rtp === "number" ? "rtp" : "presented";
            dup = cadence.isDuplicate(now, slot, Math.max(motion, md), cut, md);
          } else dup = early ? !(motion > 6 || md > 6) : !(motion > 1.2 || md > 2.5);
          diagMax = Math.max(diagMax, mx); if (dup) diagDup++; else { diagNew++; if (early) diagEarly++; }
          if (diagMotion.length < 1200) diagMotion.push(Math.round(motion * 10) / 10);
        } else if (locked || (slot >= 0 && cadence.locked)) {
          dup = cadence.isDuplicate(now, slot, null, cut);
          if (dup) diagDup++; else diagNew++;
        }
        if (d || !smartSkip) prev = d; // smart skipping compares with the last checked picture
      } catch { /* first frames */ }
      if (!dup) newFrame(now, picture, rtp, meta, cut);
      if (!direct_) video.requestVideoFrameCallback(onFrame);
    };
    const draw = (now: number) => {
      sess.current.padFast?.tick();
      if (waitQ.waiting) waitQ.flush(performance.now());
      if (lastRafAt) { const g = now - lastRafAt; if (g > maxRafGap) maxRafGap = g; } lastRafAt = now;
      if (now - lastArrive < 400) maxRafGap = 0; // only page pauses during a video gap count
      // Uncapped mode (5.2.156 log): with screen sync off the page drew 700-850 times a second while focused, and the
      // Xbox video then came in at ~22 new frames a second with a 0.4-0.7 s freeze every few seconds (frames made ~110).
      // Tabbed out (page draws ~120) the same stream gave 30 new frames and no freezes. Page draws are capped at twice
      // the screen's refresh rate; frames are still made on their own clock in between.
      if (uncappedRun) {
        // Next page draw: from the frame clock as soon as it is due (rafFromClock), or this page timer as a fallback.
        rafPending = false; rafDue = now + rafGapMs(); window.clearTimeout(rafHold);
        rafHold = window.setTimeout(() => { if (raf && !rafPending && !paused()) { rafPending = true; raf = requestAnimationFrame(draw); } }, rafGapMs());
      }
      else raf = requestAnimationFrame(draw);
      // Uncapped mode check: how often the page may draw. Above the screen's Hz = screen sync is really off.
      perf.rafs++; if (!uncappedRun && rafLast && hz && now - rafLast > 1.5 * (1000 / hz) && now - rafLast < 300) perf.miss++;
      if (uncappedRun) { rafN++; if (!rafT0) { rafT0 = now; shownT0 = shownTot; madeT0 = madeTot; } else if (now - rafT0 >= 5000) { const outN = shownTot - shownT0, madeN = madeTot - madeT0; shownT0 = shownTot; madeT0 = madeTot; const per = (n: number) => Math.round(n * 1000 / (now - rafT0)); log(`uncapped check: page draws ${per(rafN)}/s, frames made ${per(madeN)}/s, ${uncSend ? `sent straight to Windows (FPS counter) ${per(outN)}/s, page draws with a new picture ${per(rafNewN)}/s` : `new frames on screen ${per(outN)}/s`}${ghudOn ? ", counter drawn into the picture" : ""} (screen ${savedHz() || "?"} Hz)`); rafN = 0; rafNewN = 0; rafT0 = now; } }
      if (rafLast > 0 && now - rafLast > 300 && document.visibilityState === "visible" && now - connectedAt.current > 5000) log(`freeze: this PC paused the picture for ${Math.round(now - rafLast)} ms (video from the Xbox ${now - lastArrive < 300 ? "kept coming" : "also stopped"})`);
      // 5.2.201 (log only): the longest gap between page draws, and a WebRTC reading once the video has been quiet for 45 ms.
      if (rafLast > 0) { const g = now - rafLast; if (g > lg.draw && g < 5000) { lg.draw = g; lg.drawAt = rafLast - diagAt; } }
      pollGaps(now);
      if (uncappedRun) hz = savedHz() || 60;
      else if (rafLast) { dts.push(now - rafLast); if (dts.length > 120) dts.shift(); if (dts.length >= 60) {
        // Monitor refresh = the fastest steady gaps (when the PC is busy some frames are late, so the median would read too low).
        const s = dts.slice().sort((x, y) => x - y), raw = 1000 / s[Math.floor(s.length * 0.1)];
        hz = RATES.reduce((b, r) => (Math.abs(r - raw) < Math.abs(b - raw) ? r : b), 60);
        if (Math.abs(hz - raw) > raw * 0.06) hz = Math.round(raw);
        if (now - hzSavedAt > 5000) { hzSavedAt = now;
          // Windows' value wins (5.2.175); the page's own refresh is only saved when Windows could not be asked.
          if (winHz && hz < winHz * 0.8 && !hzWarned) { hzWarned = true; log(`page refresh measured ${hz}/s but Windows runs the screen at ${winHz} Hz`); }
          if (!winHz) try { localStorage.setItem(HZ_KEY, String(hz)); } catch { /* storage full */ } }
      } }
      raf1.push(now);
      rafLast = now;
      // FPS counter = frames that reach the screen: a new picture counts once at the next page draw, so frames
      // made between page draws (Uncapped) and overwritten before the screen picks them up are not counted.
      if (picDirty) { picDirty = false; if (uncSend) rafNewN++; else shown(now); }
      if (now - diagAt > 10000 && video) {
        if (diagAt) {
          const q = diagMotion.slice().sort((x, y) => x - y), at = (f: number) => q.length ? q[Math.min(q.length - 1, Math.floor(q.length * f))] : 0;
          if (v2() && glErrs < 5) { const er = gl2.getError(); if (er) { glErrs++; log(`frame gen v2 WebGL error ${er}`); } }
          log(`fades last 10 s: ${fadePairs} frame pairs blended`); fadePairs = 0;
          const ls = fg2?.lastStats, w = pacer.takeWaits();
          log(`frames last 10 s: engine ${v2() ? `v2 (delay about ${Math.round(latMs)} ms, jitter buffer ${pacer.jitterBufferMs} ms (using ${pacer.bufferMs.toFixed(1)}), waited for the Xbox ${w.n}x (${Math.round(w.ms)} ms in total, longest ${w.max.toFixed(1)} ms), quality ${(sRef.current.autoQ ?? true) ? `L${tuner.level}` : "manual"}, scene cuts ${cuts}${ls ? `, motion ${Math.round(ls.motionPx)} px, strength ${Math.round(ls.strength * 100)}%, bad match ${Math.round(ls.badFraction * 100)}%, fast-turn blur cut ${fastTurnBlurCutPercent(fg2?.fastPan ?? 0)}%` : ""})` : "v1"}${glLost ? ", WebGL context LOST (picture shown directly)" : ""}, Xbox sent ${diagSent}, shown ${recent(out, now)} FPS (made ${Math.round((madeTot - madeD) / 10)}/s)${(() => { const o = outMs + (outAt ? now - Math.max(outAt, diagAt) : 0); return o > 200 ? `, tabbed out ${(o / 1000).toFixed(1)} s of these 10 s` : ""; })()}${sRef.current.pace ? `, pacing moved ${paced} frames, ${lateN} late` : ""}, ${diagNew} new (${diagEarly} right after another), ${diagDup} repeated, cadence ${slotSrc} slot ${cadence.par} ${cadence.isFree(now) ? "irregular" : "regular"} change ${cadence.chg[0].toFixed(1)}/${cadence.chg[1].toFixed(1)} resyncs ${cadence.resyncs}, went irregular ${cadence.freeEntries}x, change p25 ${at(0.25)} p50 ${at(0.5)} p75 ${at(0.75)} max ${diagMax.toFixed(1)}, ${video.videoWidth}x${video.videoHeight}, ${rtxFg() ? `RTX + ${sRef.current.mult}x mix${mixOf(sRef.current)}, RTX video showed ${rtxFrames}` : sRef.current.vsr ? "RTX" : `${sRef.current.mult === 0 ? "match screen" : sRef.current.mult === UNCAPPED ? "Uncapped (8 per game frame)" : `${sRef.current.mult}x`} ${v2() ? "v2" : `mix${mixOf(sRef.current)}`}`}`);
          madeD = madeTot; outMs = 0;
          { const pf = sess.current.padFast; if (pf) log(pf.takeLine((now - diagAt) / 1000, padOn.current)); }
          log(`pacing check: frame arrival ${pacer.lateText}, rtp steps ${rtpStepN} (${rtpOddN} not 1500${rtpOddN ? `, last ${rtpOdd}` : ""})${uncappedRun ? `, clock ${clock ? `worker ${Math.round(tickN / 10)} ticks/s, late avg ${(tickSum / Math.max(1, tickN)).toFixed(2)} ms max ${tickMax.toFixed(1)}` : "page loop"}, made-frame gaps ${madeText()}` : ""}`);
          if (uncappedRun) { const q = noticed.splice(0).sort((a, b) => a - b); log(q.length ? `noticing delay saved by direct reading: p50 ${q[q.length >> 1].toFixed(1)} p95 ${q[Math.floor(q.length * 0.95)].toFixed(1)} ms (${q.length} frames)` : `direct frame reading: ${sourceAt ? "on, nothing to compare" : "not in use"}`); }
          log(`motion evenness (what the page draws put on the canvas): ${even.take()}`);
          rtpStepN = rtpOddN = 0; tickN = tickSum = tickMax = 0;
          { const at = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
            log(`longest gaps last 10 s (time = how long after the previous 10 s lines it began): video frames arriving ${lg.arr.toFixed(1)} ms at ${at(lg.arrAt)} (Xbox picture clock moved ${lg.arrRtp >= 0 ? `${Math.round(lg.arrRtp)} ms` : "?"} across it, ${lg.burst} frames in the next 100 ms), new game frames ${lg.fresh.toFixed(1)} ms at ${at(lg.freshAt)}${uncappedRun ? `, frames made ${lg.made.toFixed(1)} ms at ${at(lg.madeAt)}, frame clock on the page ${lg.tick.toFixed(1)} ms at ${at(lg.tickAt)}` : ""}, page draws ${lg.draw.toFixed(1)} ms at ${at(lg.drawAt)}, slowest frame upload ${lg.upMax.toFixed(1)} ms`); }
          // Freeze cause: WebRTC's own counters (totals; compare with the previous line). lost/nack rising = network,
          // dropped rising with no loss = this PC's decoder.
          const pc = (sess.current.player as any)?._peerConnection as RTCPeerConnection | undefined;
          if (pc && typeof pc.getStats === "function") void pc.getStats().then(r => r.forEach((x: any) => {
            if (x.type === "inbound-rtp" && x.kind === "video") log(`rtc: received ${x.framesReceived ?? "?"} decoded ${x.framesDecoded ?? "?"} dropped ${x.framesDropped ?? "?"} lost ${x.packetsLost ?? "?"} nack ${x.nackCount ?? "?"} pli ${x.pliCount ?? "?"} key ${x.keyFramesDecoded ?? "?"} freezes ${x.freezeCount ?? "?"} decode ${typeof x.totalDecodeTime === "number" ? x.totalDecodeTime.toFixed(1) : "?"} s, jitter ${typeof x.jitter === "number" ? Math.round(x.jitter * 1000) : "?"} ms, held in WebRTC ${(() => { const n = (x.jitterBufferEmittedCount ?? 0) - jbCount, d = (x.jitterBufferDelay ?? 0) - jbDelay; const t = jbDelay >= 0 && n > 0 ? `${(1000 * d / n).toFixed(1)} ms per frame in the last 10 s` : "? in the last 10 s"; jbDelay = x.jitterBufferDelay ?? 0; jbCount = x.jitterBufferEmittedCount ?? 0; return t; })()} (avg ${x.jitterBufferEmittedCount ? Math.round(1000 * x.jitterBufferDelay / x.jitterBufferEmittedCount) : "?"} ms since start, asked to hold ${busyMs} ms)`);
            if (x.type === "inbound-rtp" && x.kind === "video") { const rtt = net.length ? net[net.length - 1].rtt : -1; log(`delay parts: Opti Gods about ${Math.round(latMs)} ms (estimate); measured: round trip ${rtt >= 0 ? Math.round(rtt) : "?"} ms, decode ${x.framesDecoded ? (1000 * x.totalDecodeTime / x.framesDecoded).toFixed(1) : "?"} ms per frame since start`); }
          })).catch(() => {});
        }
        if (diagAt) { const av = (a: number, n: number) => (n ? (a / n).toFixed(1) : "-");
          log(`timing last 10 s: page draws ${Math.round(perf.rafs / 10)}/s (${perf.miss} late for the screen), frame work avg ${av(perf.cpu, perf.cpuN)} ms max ${perf.cpuMax.toFixed(1)}, Xbox frame check avg ${av(perf.chk, perf.chkN)} ms max ${perf.chkMax.toFixed(1)} (${perf.chkN}x on the page's thread${chkSkipEarly ? `, ${chkSkipEarly} skipped right after a new frame` : ""})${perf.bgN || chkBusy ? `, off the page's thread ${perf.bgN}x avg ${av(perf.bg, perf.bgN)} ms max ${perf.bgMax.toFixed(1)}${chkBusy ? ` (${chkBusy} skipped: still busy)` : ""}` : ""}${(() => { const ws = waitQ.stats; return ws.n ? `, irregular frame rate: ${ws.n} frames waited for their check avg ${(ws.waitMs / ws.n).toFixed(1)} ms max ${ws.waitMax.toFixed(1)} (${ws.byPicture} decided by the picture, ${ws.late} answers too late, ${ws.notSent} not sent, ${ws.noRef} nothing to compare with; one check costs ${bgCost.toFixed(1)} ms${bgNoWait ? ", too slow to wait for" : bgSkip ? ", the frame after a new one is skipped" : ""})` : ""; })()}, upload avg ${av(perf.up, perf.upN)} ms, graphics card per made frame ${gpuTimer ? `${av(perf.gpu, perf.gpuN)} ms` : "not measurable"}, output ${curW}x${curH}`); }
        Object.assign(perf, { chk: 0, chkMax: 0, chkN: 0, bg: 0, bgMax: 0, bgN: 0, up: 0, upN: 0, cpu: 0, cpuMax: 0, cpuN: 0, rafs: 0, miss: 0, gpu: 0, gpuN: 0 });
        Object.assign(waitQ.stats, { n: 0, waitMs: 0, waitMax: 0, byPicture: 0, late: 0, notSent: 0, noRef: 0 });
        Object.assign(lg, { arr: 0, arrAt: 0, arrRtp: -1, burst: 0, burstEnd: 0, fresh: 0, freshAt: 0, made: 0, madeAt: 0, tick: 0, tickAt: 0, draw: 0, drawAt: 0, upMax: 0 });
        diagAt = now; chkSkipEarly = 0; chkBusy = 0; cuts = 0; paced = 0; lateN = 0; diagSent = 0; diagMax = 0; diagDup = 0; diagNew = 0; diagEarly = 0; diagMotion.length = 0;
      }
      if (now - tick > 300) { tick = now; recent(uniq, now);
        // Frame pacing: average time between frames on screen and how much it wobbles (lower = smoother).
        const g = gaps.slice(-120); let ftMs = 0, jitterMs = 0;
        if (g.length >= 10) { ftMs = g.reduce((a, b) => a + b, 0) / g.length; jitterMs = Math.sqrt(g.reduce((a, b) => a + (b - ftMs) ** 2, 0) / g.length); }
        const st = { fps: recent(uniq, now), sent: recent(sent, now), out: recent(out, now), low: low1(), hz, draw: recent(raf1, now), eff: direct() ? 1 : effM, src: srcRes, dst: dstRes, fast: false, rtx: rtxFail && sRef.current.vsr ? "failed" : rtxFg() ? "fg" : "", ftMs, jitterMs, eng: v2() ? "v2" : "v1", latMs: v2() ? latMs : 0, busy: busyMs,
          q: v2() && (sRef.current.autoQ ?? true) ? tuner.level : -1, str: v2() ? (fg2?.lastStats?.strength ?? 1) : 1, cut: now - cutAt < 500, timer: gta6StreamTimer() };
        // Effective multiplier = what is really shown ÷ the game's own frames (5.5x on 165 Hz from 30).
        if (!direct() && st.fps > 0 && st.out > 0) st.eff = Math.round((st.out / st.fps) * 10) / 10;
        setHud(st); statsCb.current?.(st);
        // Uncapped fullscreen: counter drawn into the picture, so no HTML sits on top of it (Windows only lets a
        // picture tear when nothing covers it). Not with RTX (the picture is fed to the RTX video) or the v1 engine.
        const wantG = uncSend && fsRef.current && !!sRef.current.hud && v2() && !direct() && !rtxWas && !glLost && !ghudFail && cv.clientWidth > 0;
        if (wantG && !ghud) { try { ghud = new GlHud(gl2); } catch (e) { ghudFail = true; log(`counter in the picture could not start: ${String(e)}`); } }
        const nowG = wantG && !!ghud;
        if (nowG !== ghudOn) { ghudOn = nowG; setGlHud(nowG); log(nowG ? "Uncapped fullscreen: counter drawn into the picture (nothing on top of it)" : "counter back to normal"); }
        if (ghudOn && ghud) {
          const tm = st.timer ? ` · Timer ${st.timer}` : "";
          const parts = st.fps === 0 && st.sent > 0 ? [{ text: "Still picture", color: "#ff9a3d" }, { text: tm, color: "#ffffff" }] : st.eff > 1
            ? [{ text: `${MADE_LABEL} ${st.out}`, color: "#ff9a3d" }, { text: ` · ${sourceLabel(captureRef.current ? "PlayStation" : "Xbox")} ${st.fps} · 1% LOW ${st.low.toFixed(0)} · ${st.eff}x${tm}`, color: "#ffffff" }]
            : [{ text: `FPS ${st.out}`, color: "#ff9a3d" }, { text: ` · 1% LOW ${st.low.toFixed(0)}${tm}`, color: "#ffffff" }];
          try { ghud.setText(parts, cv.width / cv.clientWidth); } catch (e) { ghudFail = true; ghudOn = false; setGlHud(false); log(`counter in the picture failed: ${String(e)}`); }
        }
        if (ovOn.current) {
          const ls = fg2?.lastStats, isV2 = v2() && !direct();
          setOvText(`Game ${st.fps} fps | Output ${st.out} fps | ${isV2 ? `+${Math.round(latMs)} ms` : "+? ms"} | Motion ${isV2 && ls ? Math.round(ls.motionPx) : "-"} px | Strength ${isV2 ? Math.round((ls?.strength ?? 1) * 100) : 100}% | Quality ${(sRef.current.autoQ ?? true) ? `L${tuner.level}` : "manual"} | ${isV2 ? "v2" : direct() ? "direct" : "v1"}${glLost ? " | GL LOST" : ""}${now - cutAt < 500 ? " | CUT" : ""}`);
          const gc = graph.current, g2 = gc?.getContext("2d");
          if (gc && g2) {
            // Last 120 screen refresh gaps; a flat line = smooth. Scale 0-50 ms, dashed line = one refresh.
            const W = gc.width, H = gc.height, ys = (ms: number) => H - Math.min(1, ms / 50) * H;
            g2.clearRect(0, 0, W, H); g2.fillStyle = "rgba(0,0,0,.45)"; g2.fillRect(0, 0, W, H);
            g2.strokeStyle = "rgba(255,255,255,.35)"; g2.setLineDash([3, 3]); g2.beginPath(); g2.moveTo(0, ys(1000 / hz)); g2.lineTo(W, ys(1000 / hz)); g2.stroke(); g2.setLineDash([]);
            const d = dts.slice(-120); g2.strokeStyle = "#ff9a3d"; g2.beginPath();
            d.forEach((v, i) => { const x = (i / 119) * W; if (i) g2.lineTo(x, ys(v)); else g2.moveTo(x, ys(v)); }); g2.stroke();
          }
        }
        if (video?.videoWidth && dts.length >= 60) {
          const dpr = window.devicePixelRatio || 1, hdr = window.matchMedia?.("(dynamic-range: high)").matches;
          badgeText.current = `${hdr ? "HDR" : "SDR"} monitor · ${Math.round(screen.width * dpr)}×${Math.round(screen.height * dpr)} · ${hz} Hz|Xbox stream SDR ${video.videoHeight}p${recent(uniq, now) > 45 ? 60 : 30} · ${video.videoWidth}×${video.videoHeight}`;
        }
        const ca = connectedAt.current;
        if (ca && badgeText.current && now - ca > 2500) { connectedAt.current = 0; setBadge({ until: Date.now() + 10000, text: badgeText.current }); }
      }
      const v = sess.current.player?.getVideoElement?.() as HTMLVideoElement | undefined;
      const eng = v2() ? "v2" : "v1";
      if (eng !== engWas) { if (engWas) log(`frame gen engine ${eng}`); engWas = eng; fg.reset(); pacer.reset(); fg2?.reset(); v2Ready = false; pairKey2 = ""; }
      if (v && v !== video) { video = v; fg.reset(); pacer.reset(); fg2?.reset(); v2Ready = false; prev = null; waitQ.clear(); v.style.opacity = "0.001"; v.requestVideoFrameCallback(onFrame); }
      startSource();
      if (!v) video = null;
      const S = sRef.current;
      if (video && video.videoWidth) {
        srcRes = `${video.videoWidth}x${video.videoHeight}`;
        if (direct()) {
          // Shown directly: the picture is drawn at its on-screen size (NVIDIA RTX upscales to this size).
          const b = box.current?.getBoundingClientRect(), va = video.videoWidth / video.videoHeight, dpr = window.devicePixelRatio || 1;
          if (b) { const dw = Math.min(b.width, b.height * va); dstRes = `${Math.round(dw * dpr)}x${Math.round((dw / va) * dpr)}`; }
        }
      }
      if (!S.vsr) rtxFail = false;
      const both = rtxFg();
      if (both !== rtxWas) {
        rtxWas = both;
        if (both) { try { rtxStart(); } catch (e) { rtxFail = true; reportGta6Error("RTX + frame generation", e); } }
        else if (rv) { rv.style.display = "none"; rv.pause(); }
      }
      if (both && rtxSince && now - rtxSince > 3000 && rtxFrames === 0) {
        rtxFail = true; rtxWas = false; if (rv) { rv.style.display = "none"; rv.pause(); }
        log("RTX + frame gen: the RTX video showed no frames in 3 s, keeping frame gen without RTX upscaling");
      }
      if (!both) { rtxChk = null; rtxChecked = false; }
      else if (v2() && !rtxChecked && rtxFrames > 0) {
        if (!rtxChk) rtxChk = { from: now, fed: 0, shownAt0: rtxFrames, feedT: [], showT: [] };
        else if (now - rtxChk.from > 5000) {
          const shownN = rtxFrames - rtxChk.shownAt0, ratio = rtxChk.fed ? shownN / rtxChk.fed : 1, extra = spread(rtxChk.showT) - spread(rtxChk.feedT);
          log(`RTX + frame gen v2 check: RTX video showed ${shownN} of ${rtxChk.fed} frames (${Math.round(ratio * 100)}%), frame-time spread ${extra >= 0 ? "+" : ""}${extra.toFixed(1)} ms vs our frames`);
          if (ratio < 0.95 || extra > 2) noticeCb.current?.("rtx-drop");
          rtxChecked = true; rtxChk = null;
        }
      }
      if (!video || direct()) { cv.style.display = "none"; if (rv) rv.style.display = "none"; if (video) video.style.opacity = direct() ? "1" : "0.001"; return; }
      video.style.opacity = "0.001";
      // Keep the console's picture shape (no stretching in fullscreen on 16:10 or ultrawide screens).
      const bx = box.current?.getBoundingClientRect();
      if (!bx || bx.width < 2 || bx.height < 2) return;
      const va = (video.videoWidth || 16) / (video.videoHeight || 9);
      // PlayStation capture: fill the whole box (no black bars at any window size or screen shape).
      const fill = !!captureRef.current;
      const dw = fill ? bx.width : Math.min(bx.width, bx.height * va), dh = fill ? bx.height : dw / va;
      const css = `${Math.round(dw)}px`;
      for (const el of rv ? [cv, rv] : [cv]) if (el.style.width !== css || el.style.height !== `${Math.round(dh)}px`) { el.style.width = css; el.style.height = `${Math.round(dh)}px`; el.style.left = `${Math.round((bx.width - dw) / 2)}px`; el.style.top = `${Math.round((bx.height - dh) / 2)}px`; }
      const r = { width: dw, height: dh };
      let w: number, h: number;
      if (both) {
        // RTX + frame gen: frames are made at the stream's own size; NVIDIA upscales them to the screen.
        w = video.videoWidth; h = video.videoHeight;
        const dpr = window.devicePixelRatio || 1; dstRes = `${Math.round(dw * dpr)}x${Math.round(dh * dpr)}`;
      } else {
        if (S.out) { h = S.out; w = Math.round((h * r.width) / r.height); }
        else { const dpr = (window.devicePixelRatio || 1) * S.scale; w = Math.round(r.width * dpr); h = Math.round(r.height * dpr); }
        // Low-end GPU: never make frames bigger than the stream itself (the screen scales them up for free).
        if ((S.presets ?? 0) & 8 && video.videoHeight && h > video.videoHeight) { w = Math.round((w * video.videoHeight) / h); h = video.videoHeight; }
        dstRes = `${w}x${h}`;
      }
      curW = w; curH = h;
      // 5.2.202 (log only): the size the picture is made at, the size it is shown at and the monitor's own size.
      // leaq: sharp in a window, softer in fullscreen; no log so far says what his monitor's resolution is.
      // Logged when a size changes (at most once a second) and every 2 minutes, so it stays in the last 600 lines.
      if (now - sizeAt > 1000) { // looked at once a second, so nothing is built per frame
        sizeAt = now;
        const dpr = window.devicePixelRatio || 1, sw = Math.round(dw * dpr), sh = Math.round(dh * dpr);
        const key = `${w}x${h} ${sw}x${sh} ${Math.round(screen.width * dpr)}x${Math.round(screen.height * dpr)}`;
        if (key !== sizeWas || now - sizeSaid > 120000) {
          sizeWas = key; sizeSaid = now;
          log(`picture size: made at ${w}x${h}, shown at ${sw}x${sh} screen pixels${Math.abs(sh - h) > 1 ? ` (the browser scales it ${(sh / h).toFixed(2)}x)` : ""}; stream ${video.videoWidth}x${video.videoHeight}; monitor ${Math.round(screen.width * dpr)}x${Math.round(screen.height * dpr)}, Windows scale ${Math.round(dpr * 100)}%${!both && (S.presets ?? 0) & 8 ? "; Low-end GPU is on (the picture is never made bigger than the stream)" : ""}`);
        }
      }
      const w0 = performance.now();
      if (v2()) paint2(now); else paint(now);
      if (v2() && v2Ready) even.note(now, lastPosMs);
      { const c = performance.now() - w0; perf.cpu += c; perf.cpuN++; if (c > perf.cpuMax) perf.cpuMax = c; }
      cv.style.display = (v2() ? v2Ready : fg.frames >= 2) ? "block" : "none";
      // RTX + frame gen: the RTX video sits on top; the canvas stays drawn underneath (nearly invisible) so it keeps producing frames.
      // (An empty video is see-through, so the canvas stays visible until the RTX video shows its first frame.)
      cv.style.opacity = both && rtxFrames > 0 ? "0.001" : "1";
      if (rv) rv.style.display = both ? "block" : "none";
    };
    let curW = 0, curH = 0, sizeWas = "", sizeAt = -1e9, sizeSaid = -1e9;
    const snapSrc = (now: number) => { const src = recent(uniq, now) || 30; srcN = Math.abs(src - 30) <= 3 ? 30 : Math.abs(src - 60) <= 4 ? 60 : src; };
    // v2: one frame per screen refresh, for that refresh's exact moment in game time (165 Hz from a 30 FPS
    // game = 5.5 per game frame, evenly). The multiplier is a cap (0 = Match screen). Frames beyond the
    // screen's refresh rate are never shown, so there is no uncapped mode.
    const paint2 = (now: number) => {
      const S = sRef.current;
      if (!video || direct() || !curW || !fg2) return;
      snapSrc(now);
      const mult = S.mult | 0;
      // Uncapped mode: every frame is a fixed step in game time (8x = 8 per game frame), so frames are only
      // made when the step changes, at the chosen rate rather than as fast as the loop spins.
      pacer.multiplierCap = uncappedRun ? (mult === 1 ? 1 : runMult(mult)) : rtxWas && mult !== 1 ? 2 : mult === 0 ? 0 : mult === 1 ? 1 : mult === UNCAPPED ? 8 : mult;
      pacer.fixedVsyncMs = uncappedRun ? 1000 / (Math.max(1, srcN) * runMult(mult)) : 0;
      // Pacing buffer limits from the presets (gta6-pacing-rule.ts, with the history of the numbers):
      // 5.2.169: with Smoothest and Lowest delay both lit, Lowest delay limits the buffer.
      // 5.2.173: Uncapped with Smoothest on: Lowest delay capped the buffer at 4+20 = 24 ms, but leaq's Xbox frames
      // arrived up to p95 28-36 ms late, so the newest frame ran out ~100 times every 10 s and every step after it was
      // skipped (8x made 80-160/s, not 240). Uncapped now lets the buffer cover that lateness (about +10 ms delay, only
      // while frames really arrive that late). Capped is unchanged.
      // 5.2.175: with Smoothest on, the buffer also covers uneven game frames (see DisplayPacer.coverGaps), within the
      // same limits as above (Uncapped Smoothest + Lowest delay: chosen buffer + 32 ms at most).
      // 5.2.204: Uncapped with Smoothest on starts the buffer at 16 ms and covers 95% of late frames (was 4 or 10 ms
      // and 90%), with the same highest buffer as before. Capped and every setup without Smoothest are unchanged.
      { const pr = S.presets ?? 0, jm = S.jitterMs ?? 6;
        if (pr !== ruleFor[0] || jm !== ruleFor[1] || uncappedRun !== ruleFor[2]) { ruleFor = [pr, jm, uncappedRun]; rule = pacingRule(pr, jm, uncappedRun); log(`pacing buffer rule: ${pacingRuleText(rule)}${rule.floorMs !== jm ? ` (saved buffer ${jm} ms; Smoothest in Uncapped starts at ${rule.floorMs})` : ""}`); } }
      pacer.jitterBufferMs = rule.floorMs; pacer.autoExtraMs = rule.extraMs; pacer.autoPct = rule.pct; pacer.coverGaps = rule.coverGaps;
      pacer.steadyFrameTime = uncappedRun; // 5.2.199: see DisplayPacer.noteGap
      pacer.onRaf(now);
      const dRaf = lastRaf2 ? now - lastRaf2 : 0; lastRaf2 = now;
      // Low-end GPU preset: auto quality never goes above level 2 (L2 = search range 7).
      tuner.minLevel = (S.presets ?? 0) & 8 ? 2 : 0;
      if (dRaf && !uncappedRun) tuner.onFrame(now, dRaf, 1000 / pacer.refreshHz);
      if (tuner.level !== tunerLevelWas) { log(`auto quality: level ${tunerLevelWas} -> ${tuner.level}${(S.autoQ ?? true) ? "" : " (not used: Auto quality is off)"}`); tunerLevelWas = tuner.level; }
      // Async per-pair stats (never blocks): scene cuts / menus / loading screens and the anti-smear strength.
      try { const fa = fg2.pollFade(); if (fa !== null) { fadeNow = fa >= 8; if (fa >= 3) fadePairs++; } } catch (e) { log(`fade check: ${String(e)}`); }
      // A whole-picture fade is blended, not treated as a scene cut (which would be a hard step).
      try { const ps = fg2.pollStats(); if (ps?.sceneCut && !fadeNow) { cutAt = now; cuts++; statCutKey = pairKey2; if (cuts <= 6) { const a = `Xbox ${recent(uniq, now)} shown ${recent(out, now)}`, m = Math.round(ps.motionPx), e = ps.meanError.toFixed(2); log(`camera cut: before: ${a}, motion ${m} px, error ${e}`); setTimeout(() => { try { log(`camera cut +1 s: Xbox ${recent(uniq, performance.now())} shown ${recent(out, performance.now())}`); } catch {} }, 1000); } } } catch (e) { log(`frame gen v2 stats: ${String(e)}`); }
      render2(now);
      // Uncapped: keep making frames between refreshes (stops by itself when Uncapped is turned off).
      // Uncapped mode run (5.2.152 log: the page only drew 60-113 times a second there, in uneven bursts, so 4x showed
      // ~60): every frame gen multiplier makes its frames on this even clock instead of waiting for page draws.
      if ((uncappedRun ? mult !== 1 : mult === UNCAPPED) && !uncOn && !paused()) { uncOn = true; kick(); }
    };
    // One frame for this exact moment. Called every screen refresh, and in Uncapped also between refreshes.
    const render2 = (now: number) => {
      const S = sRef.current;
      if (!video || direct() || !curW || !fg2) return;
      const mult = S.mult | 0;
      const smp = pacer.sample(now);
      if (!smp) return;
      let st = fg2Settings();
      // Auto quality only ever makes the search cheaper than the user's own setting.
      if (S.autoQ ?? true) { const L = tuner.levels[tuner.level]; st = { ...st, searchRange: Math.min(st.searchRange, L.searchRange), flowSmoothing: st.flowSmoothing && L.flowSmoothing }; }
      let resized = false;
      if (cv.width !== curW || cv.height !== curH) { cv.width = curW; cv.height = curH; resized = true; }
      try {
        fg2.resize(video.videoWidth, video.videoHeight, curW, curH);
        if (smp.a !== smp.b && smp.key !== pairKey2) { if (!smp.cut) fg2.estimate(smp.a, smp.b, ftex[smp.a], ftex[smp.b], st); else { cutAt = now; cuts++; } pairKey2 = smp.key; }
        // Scene cut (the CPU check on arrival or the GPU check on this pair): no blending, no blur;
        // show the old picture until halfway, then the new one.
        const cut = smp.cut || (statCutKey !== "" && statCutKey === smp.key);
        let t = smp.a === smp.b ? 0 : smp.t;
        if (cut) t = t < 0.5 ? 0 : 1;
        // Uncapped mode: the loop runs far faster than frames are needed; only draw when the frame changes.
        // Picture key: a real frame has the same key whether it ends one pair (t = 1) or starts the next (t = 0),
        // so it is never counted (or drawn in Uncapped) twice. Before, 2x showed 72 (2.3x) instead of 60.
        const ids = smp.key.split(":");
        const pic = t <= 0.0001 ? `r${ids[0]}` : t >= 0.9999 ? `r${ids[ids.length - 1]}` : `${smp.key}:${t.toFixed(4)}`;
        // Same picture as the last draw: skip it (the canvas keeps showing it). Saves the graphics card the
        // repeats at 2x-6x and in Uncapped mode.
        if (pic === lastKey && !resized) {
          if (!boostOn() || now - lastBoost < 0.9) return;
          // Black screen: the same black picture again, as a plain clear (+ the counter when it is in the picture).
          lastBoost = now;
          gl2.bindFramebuffer(gl2.FRAMEBUFFER, null); gl2.viewport(0, 0, curW, curH);
          gl2.clearColor(0, 0, 0, 1); gl2.clear(gl2.COLOR_BUFFER_BIT); gl2.clearColor(0, 0, 0, 0);
          if (ghudOn && ghud) { try { ghud.draw(curW, curH, Math.round(6 * curH / Math.max(1, cv.clientHeight))); } catch { /* drawn normally next frame */ } }
          madeTot++; picDirty = true; blackN++; madeAt = 0;
          if (uncSend) shown(now);
          return;
        }
        if (uncappedRun) {
          // Auto quality in Uncapped mode: a frame that comes 1.5x later than planned counts as missed.
          if (lastR && now - lastR < 250) tuner.onFrame(now, now - lastR, 1000 / (Math.max(1, srcN) * runMult(mult)));
          lastR = now;
        }
        const tq = gpuTimer && !gpuQ ? gl2.createQuery() : null;
        if (tq && gpuTimer) gl2.beginQuery(gpuTimer.TIME_ELAPSED_EXT, tq);
        fg2.render(ftex[smp.a], ftex[smp.b], t, cut ? { ...st, blur: 0 } : st, { fbo: null, w: curW, h: curH, flipY: true });
        if (ghudOn && ghud) { try { ghud.draw(curW, curH, Math.round(6 * curH / Math.max(1, cv.clientHeight))); } catch (e) { ghudFail = true; ghudOn = false; setGlHud(false); log(`counter in the picture failed, using the normal counter: ${String(e)}`); } }
        if (tq && gpuTimer) { gl2.endQuery(gpuTimer.TIME_ELAPSED_EXT); gpuQ = tq; }
        if (gpuQ && gpuQ !== tq && gpuTimer && gl2.getQueryParameter(gpuQ, gl2.QUERY_RESULT_AVAILABLE)) {
          if (!gl2.getParameter(gpuTimer.GPU_DISJOINT_EXT)) { const ms = gl2.getQueryParameter(gpuQ, gl2.QUERY_RESULT) / 1e6; perf.gpu += ms; perf.gpuN++; tuner.gpuMs = tuner.gpuMs < 0 ? ms : tuner.gpuMs * 0.9 + ms * 0.1; }
          gl2.deleteQuery(gpuQ); gpuQ = null;
        }
        v2Ready = true; latMs = smp.latencyMs;
        lastPosMs = smp.aMs + t * (smp.bMs - smp.aMs); // the game time of the picture now on the canvas (log only)
        effM = mult === 1 ? 1 : rtxWas ? 2 : uncappedRun ? runMult(mult) : mult === UNCAPPED ? 8 : mult === 0 ? Math.round((hz / srcN) * 10) / 10 : Math.min(mult, Math.round((hz / srcN) * 10) / 10);
        if (pic !== lastKey) {
          lastKey = pic; madeTot++; picDirty = true;
          if (uncappedRun) { if (madeAt && now - madeAt < 500 && madeGapN < madeGaps.length) madeGaps[madeGapN++] = now - madeAt; if (madeAt && now - madeAt > lg.made && now - madeAt < 5000) { lg.made = now - madeAt; lg.madeAt = madeAt - diagAt; } madeAt = now; }
          if (uncSend) shown(now);
          if (rtxWas) { try { feed(now); } catch (e) { rtxFail = true; log(`RTX + frame gen feed: ${String(e)}`); } }
        }
      } catch (e) { reportGta6Error("frame gen v2", e); }
    };
    // Uncapped loop: a message-channel loop (timers are clamped to 4 ms) that makes each frame gen step when it is due.
    // It sleeps with a timer while the next frame is more than 6 ms away and waits out the rest on this loop.
    uncCh.port1.onmessage = () => {
      if (waitQ.waiting) waitQ.flush(performance.now()); // 5.2.203: a frame whose picture check is overdue is counted now
      const S = sRef.current;
      const m = S.mult | 0;
      if (!(uncappedRun ? m !== 1 : m === UNCAPPED) || !v2() || direct() || paused() || !raf) { uncOn = false; tickPrev = 0; return; }
      // render2 only draws when the step changed; then sleep until the pacer's next step (+0.3 ms so it has
      // really moved), so every step is made exactly once at its own moment: 2x = a steady 60 from a 30 FPS game.
      { const t0 = performance.now(); noteTick(t0); render2(t0); } rafFromClock(); sess.current.padFast?.tick();
      // Timers can fire several ms late (5.2.156 log: 8x made 155-185 a second instead of 240, steps 4.2 ms apart),
      // so the last 6 ms before a step are waited out on this loop instead of a timer.
      const wait = boostOn() ? 1 : Math.min(20, pacer.msToNextStep(performance.now()) + 0.3);
      if (wait > 6) uncTimer = window.setTimeout(() => uncCh.port2.postMessage(0), wait - 5); else uncCh.port2.postMessage(0);
    };
    if (clock) {
      clock.onmessage = (e: MessageEvent<number>) => {
        if (waitQ.waiting) waitQ.flush(performance.now());
        const m = sRef.current.mult | 0;
        if (!(uncappedRun ? m !== 1 : m === UNCAPPED) || !v2() || direct() || paused() || !raf) { uncOn = false; tickPrev = 0; return; }
        tickN++; tickSum += e.data; if (e.data > tickMax) tickMax = e.data;
        { const t0 = performance.now(); noteTick(t0); render2(t0); } rafFromClock(); sess.current.padFast?.tick();
        // Also wake for the next page draw (rafDue), so draws are not held to frame-gen steps alone.
        const tNow = performance.now(), toDraw = uncappedRun && !rafPending ? Math.max(0, rafDue - tNow) : 99;
        clock?.postMessage({ wait: boostOn() ? 1 : Math.min(20, pacer.msToNextStep(tNow) + 0.3, toDraw + 0.1) });
      };
      clock.onerror = (e) => { log(`clock worker failed, using the page loop: ${e.message || "blocked"}`); clock?.terminate(); clock = null; uncOn = false; };
    }
    const paint = (now: number) => {
      const S = sRef.current;
      if (!video || direct() || !curW) return;
      // v1: 0 = Match screen = 8x capped to the screen. Always capped (frames beyond the refresh are never shown).
      // v1 has no Uncapped mode: it is treated as 8x capped.
      let m = (S.mult | 0) === 0 || (S.mult | 0) === UNCAPPED ? 8 : Math.max(1, S.mult | 0);
      // Measured rates wobble (30 can read as 31), so snap to the console's real 30/60 first;
      // otherwise 2x would switch itself off on a 60 Hz monitor.
      snapSrc(now);
      if (m > 1 && srcN * m > hz * 1.02) m = Math.max(1, Math.floor((hz * 1.02) / srcN));
      effM = m;
      if (S.pace) {
        // Frame pacing: real frames arrive unevenly (17 ms, 50 ms...). Show each one exactly one game
        // frame after the last, on the same clock, so the in-between frames are evenly spaced too.
        const P = 1000 / srcN, due = shownAt + P, half = 500 / hz;
        // Lowest delay with pacing: only frames that come in far too early (bunched up) are held back,
        // and only until about 1/3 of a game frame before their slot, so pacing adds much less delay.
        const early = S.lowDelay ? Math.max(half, P * 0.35) : half;
        if (fg.pending && (now >= due - early || now - stagedAt > P * 1.5 || !shownAt)) {
          fg.commit((mixOf(S) & MIX_TRACK) !== 0); realN++;
          const onClock = shownAt && Math.abs(now - due) < P * 0.5;
          if (!onClock && shownAt) lateN++; else paced++;
          shownAt = onClock && !(S.lowDelay && now < due) ? due : now; period = P;
        }
      }
      if (fg.frames < 2) return;
      // Each real frame is shown as m steps (1/m ... m/m); the screen FPS counts each step once.
      const step = m > 1 ? Math.min(m, Math.max(1, Math.ceil(((now - shownAt) / period) * m - 1e-4))) : 1;
      const key = realN + ":" + step;
      try { fg.render({ t: step / m, mix: mixOf(S), blur: S.blur ?? 0, sharpen: S.sharpen, w: curW, h: curH, videoW: video.videoWidth, videoH: video.videoHeight }); }
      catch (e) { reportGta6Error("own player layer", e); }
      if (key !== lastKey) {
        lastKey = key; shown(now);
        if (rtxWas) { try { feed(now); } catch (e) { rtxFail = true; log(`RTX + frame gen feed: ${String(e)}`); } }
      }
    };
    const onLost = (e: Event) => { e.preventDefault(); glLost = true; ghud = null; log("WebGL context lost: showing the Xbox picture directly until the graphics card is back"); };
    const onRestored = () => {
      if (glDead) return;
      try {
        fg = new FrameGen(cv);
        try { fg2 = new FramegenV2(gl2, SLOTS); } catch (e) { fg2 = null; log(`frame gen v2 could not restart, using v1: ${String(e)}`); noticeCb.current?.("legacy"); }
        ftex = mkTex(); pacer = new DisplayPacer(SLOTS); tuner = new AutoTuner(); tunerLevelWas = 0;
        pairKey2 = ""; v2Ready = false; lastKey = ""; prev = null; waitQ.clear(); glLost = false;
        log("WebGL context restored: frame generation is back");
      } catch (e) { glDead = true; reportGta6Error("restore frame generation after a graphics reset (the Xbox picture stays shown directly)", e); }
    };
    // Window/tab hidden: stop drawing. On return, start the pacer fresh so it does not try to catch up.
    // Tab-out recorder: alt-tab / clicking another window (not only minimizing) is logged with its length, and
    // each 10 s frames line says how much of it was spent tabbed out, so a low window can be explained.
    let outAt = 0, outMs = 0;
    const onBlur = () => { if (!outAt) { outAt = performance.now(); log("tabbed out: Opti Gods lost focus"); } };
    const onFocus = () => { if (!outAt) return; const now = performance.now(); outMs += now - Math.max(outAt, diagAt); log(`tabbed back in after ${((now - outAt) / 1000).toFixed(1)} s`); outAt = 0; };
    const pauseDraw = (why: string) => { if (!raf) return; cancelAnimationFrame(raf); window.clearTimeout(rafHold); window.clearTimeout(uncTimer); raf = 0; rafPending = false; uncOn = false; log(why); };
    const resumeDraw = (why: string) => {
      if (raf || paused()) return;
      pacer = new DisplayPacer(SLOTS); fg2?.reset(); fg.reset(); pairKey2 = ""; v2Ready = false; rafLast = 0; lastRaf2 = 0; dts.length = 0; prev = null; waitQ.clear(); lastKey = "";
      log(why);
      raf = requestAnimationFrame(draw);
    };
    const onVis = () => {
      if (document.hidden) { pauseDraw("hidden: drawing paused"); return; }
      resumeDraw("visible again: drawing resumed with fresh pacing");
    };
    awaySet.current = (on) => {
      if (on) pauseDraw("on another Opti Gods tab: stream kept connected, drawing paused");
      else resumeDraw("back on the GTA 6 tab: drawing resumed with fresh pacing");
    };
    cv.addEventListener("webglcontextlost", onLost);
    cv.addEventListener("webglcontextrestored", onRestored);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur); window.addEventListener("focus", onFocus);
    layerReset.current = () => { fg.reset(); pacer.reset(); fg2?.reset(); pairKey2 = ""; statCutKey = ""; v2Ready = false; prev = null; waitQ.clear(); lastKey = ""; log("unfreeze: frame generation and pacing reset"); };
    raf = requestAnimationFrame(draw);
    return () => {
      source?.stop(); source = null;
      layerReset.current = null; awaySet.current = null; window.clearInterval(netTimer); window.clearTimeout(uncTimer); window.clearTimeout(rafHold); uncCh.port1.onmessage = null; uncCh.port1.close(); clock?.terminate(); clock = null; chkW?.terminate(); chkW = null; waitQ.clear();
      cv.removeEventListener("webglcontextlost", onLost); cv.removeEventListener("webglcontextrestored", onRestored); document.removeEventListener("visibilitychange", onVis);
      setGlHud(false);
      window.removeEventListener("blur", onBlur); window.removeEventListener("focus", onFocus);
      cancelAnimationFrame(raf); fg.destroy(); try { fg2?.dispose(); ftex.forEach(t => gl2.deleteTexture(t)); } catch { /* context gone */ }
      try { genW?.close?.(); gen?.stop?.(); capTrack?.stop?.(); } catch { /* already stopped */ }
      if (rv) rv.srcObject = null;
    };
  }, [uncReady]);

  // Windowed play (5.2.154 log): with the sidebar and header showing, Windows let the page draw only ~83 times a
  // second on a 165 Hz screen (fullscreen: 156-165). The animated wordmark and Updates heartbeat repaint the page on
  // every refresh; while the player is open they keep running but update 30 times a second (index.css og-stream-live).
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("og-stream-live");
    return () => root.classList.remove("og-stream-live");
  }, []);

  useEffect(() => {
    const f = () => { const on = document.fullscreenElement === box.current; setIsFs(on); setShowBar(false); onFullscreen(on); if (on && badgeText.current) setBadge({ until: Date.now() + 10000, text: badgeText.current }); };
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, [onFullscreen]);

  // Ctrl+Shift+F: stats line + frame-time graph. F11: fullscreen (same as double-click).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.code === "KeyF") { e.preventDefault(); if (!e.repeat) logGta6Action(`own player: stats line with frame-time graph ${ovOn.current ? "hidden" : "shown"} (Ctrl+Shift+F)`); setOv(v => !v); return; }
      if (away.current) return;
      if (e.key === "F11" && !e.ctrlKey && !e.altKey && sess.current.player) {
        e.preventDefault();
        if (document.fullscreenElement) void document.exitFullscreen(); else void box.current?.requestFullscreen().catch(er => reportGta6Error("fullscreen", er));
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  useImperativeHandle(ref, () => ({
    start: () => start().catch(async e => { onStatus(""); await cleanup(true); throw e; }),
    stop: () => cleanup(true),
    unfreeze: () => { const v = sess.current.player?.getVideoElement?.() as HTMLVideoElement | undefined; void v?.play().then(() => layerReset.current?.()).catch(() => {}); try { sess.current.player?._channels?.control?.requestKeyframeRequest?.(true); } catch { /* optional */ } box.current?.focus(); },
    fullscreen: on => { if (on) void box.current?.requestFullscreen().catch(e => reportGta6Error("fullscreen", e)); else if (document.fullscreenElement) void document.exitFullscreen(); },
    controller: on => { padOn.current = on; },
    // A still picture of the stream for the HUD zone editor (the video element itself, not the canvas).
    snapshot: () => {
      const v = sess.current.player?.getVideoElement?.() as HTMLVideoElement | undefined;
      if (!v?.videoWidth) return null;
      const c = document.createElement("canvas"); c.width = 640; c.height = Math.round((640 * v.videoHeight) / v.videoWidth);
      try { c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.8); } catch { return null; }
    },
  }), [start, cleanup, onStatus]);

  return (
    <div ref={box} tabIndex={-1} data-testid="gta6-own-player" className={"relative h-full w-full overflow-hidden bg-black outline-none" + (isFs ? "" : " rounded-2xl")}
      onMouseMove={e => {
        if (!isFs) return;
        const r = box.current!.getBoundingClientRect();
        // Fullscreen: move the mouse to the top middle of the screen to show the Opti Gods bar.
        const near = e.clientY - r.top < 90 && Math.abs(e.clientX - (r.left + r.width / 2)) < r.width * 0.3;
        if (near) { window.clearTimeout(barHide.current); setShowBar(true); }
        else if (showBar && e.clientY - r.top > 140) { window.clearTimeout(barHide.current); barHide.current = window.setTimeout(() => setShowBar(false), 700); }
      }}
      onDoubleClick={e => { if ((e.target as HTMLElement).closest("[data-og-bar]")) return; if (document.fullscreenElement) void document.exitFullscreen(); else void box.current?.requestFullscreen().catch(() => {}); }}>
      <div id={HOLDER_ID} className="absolute inset-0" />
      {isFs && bar && (showBar || !glHud) && (
        <div data-og-bar="true" data-testid="gta6-fs-bar" onMouseEnter={() => window.clearTimeout(barHide.current)}
          className={"absolute left-1/2 top-0 z-20 -translate-x-1/2 transition-all duration-200 " + (showBar ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-full opacity-0")}>
          <div className="mt-2 flex items-center gap-2 rounded-full px-2 py-1.5" style={{ background: "rgba(29,0,46,.92)", border: "1px solid rgba(255,90,170,.5)" }}>
            {bar}
            <button type="button" data-testid="button-gta6-fs-exit" onClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); }} className="rounded-full px-3 py-1 text-xs font-bold text-white" style={{ background: "#d4121f" }}>Exit fullscreen</button>
          </div>
        </div>
      )}
      <canvas ref={canvas} className="pointer-events-none absolute left-0 top-0" style={{ display: "none" }} />
      {tap && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/70">
          <button type="button" data-testid="button-gta6-ps-show" onClick={() => { void showCapture().catch(e => reportGta6Error("show PlayStation picture", e)); }} className="rounded-full px-6 py-3 text-sm font-bold text-white" style={{ background: "#3a7bff" }}>Show the PlayStation picture</button>
        </div>
      )}
      {ov && (
        <div className="pointer-events-none absolute left-1.5 top-1.5 z-10 flex flex-col items-start gap-0.5" data-testid="gta6-stats-overlay">
          <div className="whitespace-nowrap rounded px-1.5 py-[1px] text-[10px] leading-[1.35] text-white" style={{ fontFamily: "Consolas, monospace", background: "rgba(0,0,0,.55)" }} data-testid="text-gta6-stats-line">{ovText || "Waiting for the stream…"}</div>
          <canvas ref={graph} width={240} height={36} className="rounded" style={{ width: 240, height: 36 }} data-testid="gta6-frametime-graph" />
        </div>
      )}
      <video ref={rtxV} muted playsInline autoPlay data-testid="gta6-rtx-fg-video" className="pointer-events-none absolute left-0 top-0" style={{ display: "none", objectFit: "fill" }} />
      {sess.current.player && (settings.hud || (badge && badge.until > Date.now())) && (
        // Top middle, small: GTA's own HUD uses the corners (wanted stars and money top right, map bottom left).
        <div className="pointer-events-none absolute left-1/2 top-1.5 z-10 flex -translate-x-1/2 flex-col items-center gap-1">
          {settings.hud && !glHud && (
            <div className="whitespace-nowrap rounded px-1.5 py-[1px] text-[10px] font-bold leading-[1.35] text-white" data-testid="gta6-own-fps"
              style={{ fontFamily: "Consolas, monospace", background: "rgba(29,0,46,.6)", border: "1px solid rgba(255,80,160,.4)" }}>
              {hud.fps === 0 && hud.sent > 0 ? <span className="text-[#ff9a3d]">Still picture</span> : (
                hud.eff > 1 ? (
                // Frame gen on: frames we made, and the console's own raw game frames they are made from.
                <><span className="text-[#ff9a3d]" data-testid="text-gta6-fps">{MADE_LABEL} {hud.out}</span> · <span data-testid="text-gta6-fps-source">{sourceLabel(capture ? "PlayStation" : "Xbox")} {hud.fps}</span> · 1% LOW {hud.low.toFixed(0)} · {hud.eff}x{hud.rtx === "fg" ? " · RTX" : ""}</>
              ) : (
                <><span className="text-[#ff9a3d]" data-testid="text-gta6-fps">FPS {hud.out}</span> · 1% LOW {hud.low.toFixed(0)}{hud.rtx === "fg" ? " · RTX" : ""}</>
              )
              )}
              {/* Stream timer (same time as the log lines), so it is visible in fullscreen and in screenshots. */}
              {hud.timer ? <span data-testid="text-gta6-counter-timer"> · Timer {hud.timer}</span> : null}
            </div>
          )}
          {badge && badge.until > Date.now() && (
            <div className="rounded px-1.5 py-[1px] text-center text-[10px] font-bold leading-[1.35] text-white" data-testid="gta6-connect-badge"
              style={{ fontFamily: "Consolas, monospace", background: "rgba(0,0,0,.6)", border: "1px solid rgba(255,255,255,.25)" }}>
              {badge.text.split("|").map(l => <div key={l}>{l}</div>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
