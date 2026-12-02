import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Player, ApiClient, Gamepad } from "@/lib/xcloud-player.js";
import { gta6XhomeLogin, gta6XhomeRequest, gta6XhomeTransferToken, type Gta6LayerSettings } from "@/lib/tauri-bridge";
import { logGta6Action, reportGta6Error } from "@/lib/gta6-errors";

/**
 * Opti Gods' own Xbox Remote Play player. Signs in with the saved code sign-in (no Microsoft web
 * page), finds the console, opens the session and plays the WebRTC stream in this tab. The video is
 * drawn through the Opti Gods layer (sharpen, render scale, frame multiplier). Session protocol from
 * the MIT-licensed xbox-xcloud-player; every server call goes through the native app.
 */
export type XhomePlayerHandle = { start: () => Promise<void>; stop: () => Promise<void>; unfreeze: () => void; fullscreen: (on: boolean) => void; controller: (on: boolean) => void };
type Props = { settings: Gta6LayerSettings; onPlaying: (on: boolean) => void; onStatus: (text: string) => void; onFullscreen: (on: boolean) => void };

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

const VS = "attribute vec2 p;varying vec2 uv;void main(){uv=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}";
const FS = `precision highp float;varying vec2 uv;uniform sampler2D a,b;uniform float t,sh;uniform vec2 px;uniform int mo;
vec3 smp(vec2 o){vec2 c=uv+o*px;vec3 A=texture2D(a,c).rgb,B=texture2D(b,c).rgb;float w=t;
  if(mo==1){float d=length(A-B);w=mix(t,step(.5,t),smoothstep(.06,.28,d));}
  return mix(A,B,w);}
void main(){vec3 c=smp(vec2(0.)),n=smp(vec2(0.,-1.)),w=smp(vec2(-1.,0.)),e=smp(vec2(1.,0.)),so=smp(vec2(0.,1.));
vec3 mn=min(c,min(min(n,w),min(e,so))),mx=max(c,max(max(n,w),max(e,so)));
vec3 amp=sqrt(clamp(min(mn,1.-mx)/max(mx,vec3(.0001)),0.,1.));
vec3 k=-amp*mix(.125,.2,sh);gl_FragColor=vec4(clamp((c+(n+w+e+so)*k)/(1.+4.*k),0.,1.),1.);}`;

export const XhomePlayer = forwardRef<XhomePlayerHandle, Props>(function XhomePlayer({ settings, onPlaying, onStatus, onFullscreen }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sRef = useRef(settings); sRef.current = settings;
  const sess = useRef<{ api?: any; stream?: any; player?: any; pad?: any; timers: number[]; stopped: boolean }>({ timers: [], stopped: true });
  const [hud, setHud] = useState({ fps: 0, sent: 0, out: 0, hz: 60 });
  const log = (m: string) => logGta6Action(`own player: ${m}`);

  const cleanup = useCallback(async (endSession: boolean) => {
    const s = sess.current;
    s.stopped = true;
    s.timers.forEach(t => window.clearInterval(t)); s.timers = [];
    try { s.pad?.detach(); } catch { /* already gone */ }
    try { s.player?.destroy(); } catch { /* already gone */ }
    if (endSession && s.stream) { try { await s.stream.stop(); log("session stopped"); } catch (e) { log(`stop session: ${String(e)}`); } }
    s.pad = undefined; s.player = undefined; s.stream = undefined;
    onPlaying(false);
  }, [onPlaying]);

  useEffect(() => () => { void cleanup(true); }, [cleanup]);

  const attachPad = useCallback(() => {
    const s = sess.current;
    if (!s.player || s.pad) return;
    try { s.pad = new Gamepad(0, { enable_keyboard: false }); s.pad.attach(s.player); log("controller attached"); }
    catch (e) { reportGta6Error("attach controller", e); }
  }, []);

  const connectPlayer = useCallback(async () => {
    const s = sess.current;
    const player = new Player(HOLDER_ID, { keyframe_interval: 5 });
    s.player = player;
    player.onConnectionStateChange((state: string) => {
      log(`connection ${state}`);
      if (state === "connected") { onStatus(""); onPlaying(true); window.setTimeout(attachPad, 1000); }
      if (state === "failed" || state === "disconnected") { onStatus("The connection to your Xbox dropped. Press Start streaming again."); }
    });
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
  }, [attachPad, onPlaying, onStatus]);

  const start = useCallback(async () => {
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
    if (!/^(On|ConnectedStandby)$/i.test(pick.powerState)) throw new Error(`${pick.deviceName} is ${pick.powerState}. Turn the Xbox on (or set Power to Sleep) and press Start streaming again.`);
    onStatus(`Starting ${pick.deviceName}…`);
    const stream = await api.startStream("home", pick.serverId);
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
          await connectPlayer();
          s.timers.push(window.setInterval(() => { stream.sendKeepalive().catch((e: unknown) => log(`keepalive: ${String(e)}`)); }, 30000));
        } else if (state === "Failed") {
          window.clearInterval(poll);
          const why = st.errorDetails ? `${st.errorDetails.code ?? ""} ${st.errorDetails.message ?? ""}`.trim() : "no details";
          reportGta6Error("start streaming", `Xbox could not start the session: ${why}`); onStatus(""); await cleanup(false);
        } else if (Date.now() - started > 90000) {
          window.clearInterval(poll); reportGta6Error("start streaming", `Your Xbox did not answer within 90 seconds (last state: ${state || "unknown"}).`); onStatus(""); await cleanup(true);
        }
      } catch (e) { window.clearInterval(poll); reportGta6Error("start streaming", e); onStatus(""); await cleanup(true); }
    }, 1000);
    s.timers.push(poll);
  }, [cleanup, connectPlayer, onStatus]);

  // The Opti Gods layer: draws the console video through the sharpen/interpolation shader.
  useEffect(() => {
    const cv = canvas.current; if (!cv) return;
    const gl = cv.getContext("webgl", { alpha: false, antialias: false, powerPreference: "high-performance" });
    if (!gl) { reportGta6Error("own player layer", "WebGL is not available"); return; }
    const sh = (t: number, src: string) => { const o = gl.createShader(t)!; gl.shaderSource(o, src); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o) ?? "shader"); return o; };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog); gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = [0, 1].map(() => { const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; });
    gl.uniform1i(gl.getUniformLocation(prog, "a"), 0); gl.uniform1i(gl.getUniformLocation(prog, "b"), 1);
    const U = { t: gl.getUniformLocation(prog, "t"), sh: gl.getUniformLocation(prog, "sh"), px: gl.getUniformLocation(prog, "px"), mo: gl.getUniformLocation(prog, "mo") };
    const sample = document.createElement("canvas"); sample.width = 32; sample.height = 18; const sctx = sample.getContext("2d", { willReadFrequently: true })!;
    let video: HTMLVideoElement | null = null, cur = 0, frames = 0, lastU = 0, uMs = 33.3, uCount = 0, prev: Uint8ClampedArray | null = null, raf = 0, lastKey = "", rafLast = 0, hz = 60, tick = 0;
    const sent: number[] = [], uniq: number[] = [], out: number[] = [], dts: number[] = [];
    const recent = (a: number[], now: number) => { while (a.length && now - a[0] > 1000) a.shift(); return a.length; };
    const onFrame = () => {
      if (!video) return;
      const now = performance.now(); sent.push(now);
      let dup = false;
      try { sctx.drawImage(video, 0, 0, 32, 18); const d = sctx.getImageData(0, 0, 32, 18).data; if (prev) { let s = 0; for (let i = 0; i < d.length; i += 4) s += Math.abs(d[i] - prev[i]) + Math.abs(d[i + 1] - prev[i + 1]) + Math.abs(d[i + 2] - prev[i + 2]); dup = s / ((d.length / 4) * 3) < 0.35; } prev = d; } catch { /* first frames */ }
      if (!dup) {
        if (lastU) { const du = now - lastU; if (du < 250) uMs = uMs * 0.85 + du * 0.15; }
        lastU = now; uCount++; uniq.push(now);
        cur ^= 1; gl.activeTexture(gl.TEXTURE0 + cur); gl.bindTexture(gl.TEXTURE_2D, tex[cur]);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video); frames = Math.min(2, frames + 1);
      }
      video.requestVideoFrameCallback(onFrame);
    };
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (rafLast) { dts.push(now - rafLast); if (dts.length > 120) dts.shift(); if (dts.length >= 60) { const s = dts.slice().sort((x, y) => x - y); hz = Math.round(1000 / s[Math.floor(s.length / 2)]); } }
      rafLast = now;
      const v = sess.current.player?.getVideoElement?.() as HTMLVideoElement | undefined;
      if (v && v !== video) { video = v; frames = 0; prev = null; v.style.opacity = "0.001"; v.requestVideoFrameCallback(onFrame); }
      if (!v) video = null;
      const S = sRef.current;
      if (!video || !S.enabled || frames < 2) { cv.style.display = "none"; if (video) video.style.opacity = S.enabled ? "0.001" : "1"; return; }
      cv.style.display = "block"; video.style.opacity = "0.001";
      const dpr = (window.devicePixelRatio || 1) * S.scale, r = cv.getBoundingClientRect();
      const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; gl.viewport(0, 0, w, h); }
      let m = Math.max(1, S.mult | 0);
      const src = recent(uniq, now) || 30;
      if (S.autoLimit && m > 1 && src * m > hz * 1.02) m = Math.max(1, Math.floor(hz / src));
      let t = 1;
      if (m > 1) { t = Math.min(1, (now - lastU) / uMs); t = Math.min(1, Math.ceil(t * m - 1e-4) / m); }
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex[cur ^ 1]);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex[cur]);
      gl.uniform1f(U.t, t); gl.uniform1f(U.sh, S.sharpen); gl.uniform1i(U.mo, S.method === 1 ? 1 : 0);
      gl.uniform2f(U.px, 1 / (video.videoWidth || 1920), 1 / (video.videoHeight || 1080));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      const key = uCount + ":" + Math.round(t * m); if (key !== lastKey) { lastKey = key; out.push(now); }
      if (now - tick > 300) { tick = now; setHud({ fps: recent(uniq, now), sent: recent(sent, now), out: recent(out, now), hz }); }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const f = () => onFullscreen(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, [onFullscreen]);

  useImperativeHandle(ref, () => ({
    start: () => start().catch(async e => { onStatus(""); await cleanup(true); throw e; }),
    stop: () => cleanup(true),
    unfreeze: () => { const v = sess.current.player?.getVideoElement?.() as HTMLVideoElement | undefined; void v?.play().catch(() => {}); try { sess.current.player?._channels?.control?.requestKeyframeRequest?.(true); } catch { /* optional */ } box.current?.focus(); },
    fullscreen: on => { if (on) void box.current?.requestFullscreen().catch(e => reportGta6Error("fullscreen", e)); else if (document.fullscreenElement) void document.exitFullscreen(); },
    controller: on => { const s = sess.current; if (on) attachPad(); else { try { s.pad?.detach(); } catch { /* gone */ } s.pad = undefined; } },
  }), [start, cleanup, attachPad, onStatus]);

  return (
    <div ref={box} tabIndex={-1} data-testid="gta6-own-player" className="relative h-full w-full overflow-hidden rounded-2xl bg-black outline-none"
      onDoubleClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); else void box.current?.requestFullscreen().catch(() => {}); }}>
      <div id={HOLDER_ID} className="absolute inset-0" />
      <canvas ref={canvas} className="pointer-events-none absolute inset-0 h-full w-full" style={{ display: "none" }} />
      {settings.hud && sess.current.player && (
        <div className="pointer-events-none absolute right-3 top-2 rounded bg-black/60 px-2 py-1 text-right font-mono text-[11px] text-white" data-testid="gta6-own-fps">
          <div className="text-[18px] text-[#ff9a3d]">FPS {hud.fps}</div>
          <div className="opacity-80">Stream sends {hud.sent} · screen {hud.out} ({settings.mult}x) · {hud.hz} Hz</div>
        </div>
      )}
    </div>
  );
});
