/**
 * Opti Gods frame generation for the GTA 6 stream (WebGL2, any graphics card).
 *
 * "Motion tracking" mode: for every new real frame from the console, a luma pyramid is built and a
 * hierarchical symmetric block search finds where each part of the picture moved between the last
 * two real frames (coarse full search, then predictor + small refinement per level, then a vector
 * median to remove noise). In-between frames are drawn by moving each part to its in-between
 * position (A at x - t*v, B at x + (1-t)*v). Where the two moved samples disagree (something
 * appeared or disappeared) it falls back to the nearest real frame instead of ghosting, and on a
 * camera cut it shows the real frames only. A contrast-adaptive sharpen runs last.
 *
 * Other modes: Blend (crossfade) and Motion-aware (crossfade, no blend where it moves). The modes can
 * run together (bitmask): still parts crossfade, moving parts are tracked, and where tracking is unsure
 * the nearest real frame is shown unmoved.
 */

/** mix: which frame generators run together. 1 = Blend, 2 = Motion-aware, 4 = Motion tracking (7 = all three). */
/** blur: motion blur along the motion (0 off ... 1 strong), like RSMB; needs Motion tracking. */
export type FrameGenDraw = { t: number; mix: number; sharpen: number; w: number; h: number; videoW: number; videoH: number; blur?: number };

export const MIX_BLEND = 1, MIX_AWARE = 2, MIX_TRACK = 4, MIX_ALL = 7;
/** The modes a settings object turns on (older saved settings only have one method: 0 Blend, 1 Motion-aware, 2 Motion tracking). */
export const mixOf = (s: { mix?: number; method: number }) => { const m = (s.mix ?? 0) & 7; return m || (1 << Math.max(0, Math.min(2, s.method | 0))); };
export const mixName = (m: number) => m === MIX_ALL ? "Tracking + Aware + Blend" : [m & MIX_TRACK ? "Motion tracking" : "", m & MIX_AWARE ? "Motion-aware" : "", m & MIX_BLEND ? "Blend" : ""].filter(Boolean).join(" + ");
/** The single method the Microsoft page understands (it has no Motion tracking): the strongest mode turned on. */
export const methodOf = (m: number) => (m & MIX_TRACK ? 2 : m & MIX_AWARE ? 1 : 0);

const VS = `#version 300 es
out vec2 uv;
void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

/** Luma downsample: four bilinear taps around the destination texel. */
const FS_LUMA = `#version 300 es
precision highp float; in vec2 uv; uniform sampler2D s; uniform vec2 o; uniform int rgb; out vec4 c;
float L(vec2 p){ vec3 x = texture(s, p).rgb; return rgb == 1 ? dot(x, vec3(.299, .587, .114)) : x.r; }
void main(){ float l = (L(uv + vec2(-o.x, -o.y)) + L(uv + vec2(o.x, -o.y)) + L(uv + vec2(-o.x, o.y)) + L(uv + vec2(o.x, o.y))) * .25; c = vec4(l, 0., 0., 1.); }`;

/** Symmetric block search. Vectors are stored in texture (UV) units, so every level can reuse them. */
const FS_SEARCH = `#version 300 es
precision highp float; in vec2 uv;
uniform sampler2D A; uniform sampler2D B; uniform sampler2D P;
uniform vec2 lp; uniform vec2 pp; uniform int coarse; uniform int r; out vec4 o;
float cost(vec2 v){
  // 4x4 texel patch (6x6 on the coarse level, where one texel is about 32 screen pixels).
  float s = 0.; vec2 h = v * .5; int n = coarse == 1 ? 6 : 4; float c = float(n - 1) * .5;
  for (int y = 0; y < 6; y++) for (int x = 0; x < 6; x++) {
    if (x >= n || y >= n) continue;
    vec2 q = uv + (vec2(float(x), float(y)) - c) * lp;
    s += abs(texture(A, q - h).r - texture(B, q + h).r);
  }
  return s * 16. / float(n * n) + .004 * length(v / lp);
}
void main(){
  vec2 best = vec2(0.); float bc = cost(best);
  if (coarse == 1) {
    for (int j = -10; j <= 10; j++) for (int i = -10; i <= 10; i++) {
      vec2 v = vec2(float(i), float(j)) * lp; float c = cost(v); if (c < bc) { bc = c; best = v; }
    }
  } else {
    // Predictors from the coarser level: here, the 4 neighbours, and a wider ring so the motion of
    // the surrounding area can correct a wrong coarse match.
    const vec2 off[13] = vec2[13](vec2(0, 0), vec2(1, 0), vec2(-1, 0), vec2(0, 1), vec2(0, -1), vec2(3, 0), vec2(-3, 0), vec2(0, 3), vec2(0, -3), vec2(3, 3), vec2(-3, 3), vec2(3, -3), vec2(-3, -3));
    for (int k = 0; k < 13; k++) { vec2 cv = texture(P, uv + off[k] * pp).xy; float c = cost(cv); if (c < bc) { bc = c; best = cv; } }
    vec2 c0 = best;
    for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
      if ((i == 0 && j == 0) || abs(i) > r || abs(j) > r) continue;
      vec2 v = c0 + vec2(float(i), float(j)) * lp; float c = cost(v); if (c < bc) { bc = c; best = v; }
    }
    // In a third-person game the player stays near the middle of the screen while the camera turns:
    // the background moves fast, the character (and its feet) hardly moves. Small parts like feet only
    // get the background's motion from the coarser levels, so also try "not moving" and the small
    // motions around it; otherwise the background is drawn over the feet and they vanish.
    for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
      if ((i == 0 && j == 0) || abs(i) > r || abs(j) > r) continue;
      vec2 v = vec2(float(i), float(j)) * lp; float c = cost(v); if (c < bc) { bc = c; best = v; }
    }
  }
  o = vec4(best, bc, 1.);
}`;

/** Vector median of the 3x3 neighbourhood: removes single wrong vectors. */
const FS_MEDIAN = `#version 300 es
precision highp float; in vec2 uv; uniform sampler2D F; uniform vec2 fp; out vec4 o;
void main(){
  vec2 v[9]; int k = 0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { v[k] = texture(F, uv + vec2(float(i), float(j)) * fp).xy; k++; }
  vec2 b = v[4]; float bd = 1e9;
  for (int a = 0; a < 9; a++) { float d = 0.; for (int c = 0; c < 9; c++) d += length(v[a] - v[c]); if (d < bd) { bd = d; b = v[a]; } }
  o = vec4(b, texture(F, uv).z, 1.);
}`;

/** In-between frame at time t between real frames A (t=0) and B (t=1). */
const FS_INTERP = `#version 300 es
precision highp float; in vec2 uv;
uniform sampler2D A; uniform sampler2D B; uniform sampler2D F; uniform vec2 fpx; uniform float t; uniform int mode; uniform int cut; uniform int up; uniform float blur; out vec4 o;
// Catmull-Rom upscale in 9 reads (sharper than plain stretching); used when the output is bigger than the stream.
vec3 cr(sampler2D T, vec2 p){
  vec2 ts = vec2(textureSize(T, 0)), sp = p * ts, tp = floor(sp - .5) + .5, f = sp - tp;
  vec2 w0 = f * (-.5 + f * (1. - .5 * f)), w1 = 1. + f * f * (-2.5 + 1.5 * f), w2 = f * (.5 + f * (2. - 1.5 * f)), w3 = f * f * (-.5 + .5 * f);
  vec2 w12 = w1 + w2, t0 = (tp - 1.) / ts, t3 = (tp + 2.) / ts, tm = (tp + w2 / w12) / ts;
  vec3 r = (texture(T, vec2(t0.x, t0.y)).rgb * w0.x + texture(T, vec2(tm.x, t0.y)).rgb * w12.x + texture(T, vec2(t3.x, t0.y)).rgb * w3.x) * w0.y
         + (texture(T, vec2(t0.x, tm.y)).rgb * w0.x + texture(T, vec2(tm.x, tm.y)).rgb * w12.x + texture(T, vec2(t3.x, tm.y)).rgb * w3.x) * w12.y
         + (texture(T, vec2(t0.x, t3.y)).rgb * w0.x + texture(T, vec2(tm.x, t3.y)).rgb * w12.x + texture(T, vec2(t3.x, t3.y)).rgb * w3.x) * w3.y;
  return clamp(r, 0., 1.);
}
vec3 S(sampler2D T, vec2 p){ return up == 1 ? cr(T, p) : texture(T, p).rgb; }
float agree(vec2 c, float t){ return length(texture(A, uv - t * c).rgb - texture(B, uv + (1. - t) * c).rgb); }
// The motion for this pixel. Candidates: its own vector, the ones 2 and 6 flow cells around it, and
// "not moving". When the camera turns fast, the background vector also "agrees" on the spot where a
// foot is (both real frames show background there), which made the feet vanish. So among the
// candidates that agree well enough, the one that moves least wins: the thing in front (the player,
// who stays near the middle of the screen) is kept instead of the background behind it.
vec2 pick(float t){
  vec2 c[10]; float d[10];
  const vec2 off[9] = vec2[9](vec2(0, 0), vec2(2, 0), vec2(-2, 0), vec2(0, 2), vec2(0, -2), vec2(6, 0), vec2(-6, 0), vec2(0, 6), vec2(0, -6));
  float bd = 1e9;
  for (int k = 0; k < 9; k++) { c[k] = texture(F, uv + off[k] * fpx).xy; d[k] = agree(c[k], t); bd = min(bd, d[k]); }
  c[9] = vec2(0.); d[9] = agree(c[9], t); bd = min(bd, d[9]);
  vec2 v = c[0]; float bm = 1e9;
  for (int k = 0; k < 10; k++) {
    if (d[k] > bd + .08) continue;
    float m = length(c[k]) + (k == 0 ? -.002 : 0.);
    if (m < bm) { bm = m; v = c[k]; }
  }
  return v;
}
// Motion blur along the motion (like RSMB): 5 samples over a window w (in game-frame time) around t.
// sure = 1 blends the two moved real frames; 0 uses the nearer one only (parts that show up or hide).
vec3 along(vec2 v, float t, float w, float sure){
  vec3 s = vec3(0.);
  for (int k = 0; k < 5; k++) {
    float tk = clamp(t + (float(k) - 2.) * .25 * w, 0., 1.);
    vec3 a = texture(A, uv - tk * v).rgb, b = texture(B, uv + (1. - tk) * v).rgb;
    s += mix(tk < .5 ? a : b, mix(a, b, tk), sure);
  }
  return s * .2;
}
// Motion tracking: the two real frames moved to the in-between position. Where they agree, the moved
// mix (motion blurred when blur is on); where they don't (something appears or hides, or the camera
// turns too fast to track), a smooth motion-blurred smear instead of a hard switch, so nothing tears.
vec3 track(float t){
  vec2 v = pick(t);
  vec3 a = S(A, uv - t * v), b = S(B, uv + (1. - t) * v);
  vec2 q = 2. / vec2(textureSize(A, 0));
  float e = length(a - b);
  e = max(e, length(texture(A, uv - t * v + vec2(q.x, 0)).rgb - texture(B, uv + (1. - t) * v + vec2(q.x, 0)).rgb));
  e = max(e, length(texture(A, uv - t * v - vec2(q.x, 0)).rgb - texture(B, uv + (1. - t) * v - vec2(q.x, 0)).rgb));
  e = max(e, length(texture(A, uv - t * v + vec2(0, q.y)).rgb - texture(B, uv + (1. - t) * v + vec2(0, q.y)).rgb));
  e = max(e, length(texture(A, uv - t * v - vec2(0, q.y)).rgb - texture(B, uv + (1. - t) * v - vec2(0, q.y)).rgb));
  vec3 sure = blur > .001 ? along(v, t, blur, 1.) : mix(a, b, t);
  float u = smoothstep(.06, .18, e);
  if (u < .001) return sure;
  return mix(sure, along(v, t, max(blur, .5), 0.), u);
}
void main(){
  vec3 col;
  bool tr = (mode & 4) != 0, aw = (mode & 2) != 0;
  // Real frames are shown as they are, except with motion blur on (so every frame has the same blur).
  bool real = t >= .999 || t <= .001;
  if (cut == 1 || (real && (!tr || blur <= .001))) col = t < .5 ? S(A, uv) : S(B, uv);
  else if (mode == 4) col = track(t);
  else {
    vec3 a0 = S(A, uv), b0 = S(B, uv);
    float d0 = length(a0 - b0);
    if (mode == 1) col = mix(a0, b0, t);
    else if (mode == 2) { float w = mix(t, step(.5, t), smoothstep(.06, .28, d0)); col = mix(a0, b0, w); }
    else {
      // Several modes together (all three by default):
      //  still parts (the two real frames match here)  -> smooth crossfade (Blend / Motion-aware)
      //  moving parts                                  -> moved to the in-between spot (Motion tracking),
      //                                                   motion-blurred where tracking is unsure
      //  without tracking                              -> nearest real frame (Motion-aware) or crossfade (Blend)
      vec3 fade = mix(a0, b0, t);
      vec3 moving = tr ? track(t) : (aw ? (t < .5 ? a0 : b0) : fade);
      col = mix(moving, fade, 1. - smoothstep(.03, .10, d0));
    }
  }
  o = vec4(col, 1.);
}`;

/** Contrast-adaptive sharpen to the screen (flips to screen orientation). */
const FS_OUT = `#version 300 es
precision highp float; in vec2 uv; uniform sampler2D M; uniform vec2 px; uniform float sh; out vec4 o;
void main(){
  vec2 tc = vec2(uv.x, 1. - uv.y);
  vec3 c = texture(M, tc).rgb;
  if (sh <= .001) { o = vec4(c, 1.); return; }
  vec3 n = texture(M, tc + vec2(0., -px.y)).rgb, w = texture(M, tc + vec2(-px.x, 0.)).rgb, e = texture(M, tc + vec2(px.x, 0.)).rgb, s = texture(M, tc + vec2(0., px.y)).rgb;
  vec3 mn = min(c, min(min(n, w), min(e, s))), mx = max(c, max(max(n, w), max(e, s)));
  vec3 amp = sqrt(clamp(min(mn, 1. - mx) / max(mx, vec3(.0001)), 0., 1.));
  vec3 k = -amp * mix(.125, .2, sh);
  o = vec4(clamp((c + (n + w + e + s) * k) / (1. + 4. * k), 0., 1.), 1.);
}`;

type Target = { tex: WebGLTexture; fb: WebGLFramebuffer; w: number; h: number };
type Prog = { p: WebGLProgram; u: (name: string) => WebGLUniformLocation | null };

const LEVELS = 4;

export class FrameGen {
  readonly gpu: string;
  /** False when the card cannot store motion vectors; Motion tracking then falls back to Motion-aware. */
  readonly motionOk: boolean;
  private gl: WebGL2RenderingContext;
  private progs: Record<"luma" | "search" | "median" | "interp" | "out", Prog>;
  // Three frame slots: the pair being shown (a, b) and one waiting to be shown (p), for frame pacing.
  private frame: (Target | null)[] = [null, null, null];
  private pyr: Target[][] = [[], [], []];
  /** Which real frame each pyramid was built from, so a stale one is never compared. */
  private pyrOf = [-1, -1, -1];
  private a = 0; private p = -1; private pCut = false;
  private flow: Target[] = [];
  private flowFinal: Target | null = null;
  private flowStore: Target | null = null;
  private mid: Target | null = null;
  private cur = 1;
  private cut = false;
  private count = 0;
  private vw = 0; private vh = 0;

  /** desync (Uncapped mode only, 5.2.161): Chromium's low-latency canvas. Every drawn frame goes to the screen as
   *  soon as it is drawn (its own overlay, tearing allowed with screen sync off) instead of waiting for the page's
   *  next compositor frame. Capped mode keeps it off (no tearing). */
  constructor(canvas: HTMLCanvasElement, desync = false) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "high-performance", desynchronized: desync });
    if (!gl) throw new Error("WebGL2 is not available on this PC, so the Opti Gods layer cannot run.");
    this.gl = gl;
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    this.gpu = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    this.motionOk = !!gl.getExtension("EXT_color_buffer_float");
    const mk = (fs: string): Prog => {
      const sh = (type: number, src: string) => {
        const o = gl.createShader(type)!; gl.shaderSource(o, src); gl.compileShader(o);
        if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error("Opti Gods layer shader: " + (gl.getShaderInfoLog(o) ?? "compile failed"));
        return o;
      };
      const p = gl.createProgram()!;
      gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("Opti Gods layer link: " + (gl.getProgramInfoLog(p) ?? "failed"));
      const cache = new Map<string, WebGLUniformLocation | null>();
      return { p, u: n => { if (!cache.has(n)) cache.set(n, gl.getUniformLocation(p, n)); return cache.get(n)!; } };
    };
    this.progs = { luma: mk(FS_LUMA), search: mk(FS_SEARCH), median: mk(FS_MEDIAN), interp: mk(FS_INTERP), out: mk(FS_OUT) };
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
  }

  /** Real frames uploaded since the stream (re)started; in-between frames need two. */
  get frames() { return Math.min(2, this.count); }
  /** A real frame is uploaded and waiting to be shown. */
  get pending() { return this.p >= 0; }
  reset() { this.count = 0; this.p = -1; }

  private target(old: Target | null, w: number, h: number, fmt: "rgba8" | "r8" | "rgba16f"): Target {
    if (old && old.w === w && old.h === h) return old;
    const gl = this.gl;
    if (old) { gl.deleteTexture(old.tex); gl.deleteFramebuffer(old.fb); }
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (fmt === "r8") gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    else if (fmt === "rgba16f") gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }

  private pass(prog: Prog, dst: Target | null, w: number, h: number, tex: [string, WebGLTexture | null][], set: (u: Prog["u"]) => void) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(prog.p);
    tex.forEach(([name, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(prog.u(name), i); });
    set(prog.u);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Uploads one new real frame and shows it right away. */
  push(video: HTMLVideoElement, cut: boolean, motion: boolean) { this.stage(video, cut, motion); this.commit(motion); }

  /** Uploads one new real frame from the console without showing it yet (frame pacing shows it on time).
   *  Returns true when an older waiting frame had to be shown right away to make room. */
  stage(video: HTMLVideoElement, cut: boolean, motion: boolean): boolean {
    const gl = this.gl;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return false;
    if (vw !== this.vw || vh !== this.vh) { this.vw = vw; this.vh = vh; this.count = 0; this.p = -1; }
    const forced = this.p >= 0;
    if (forced) this.commit(motion); // two arrived within one step: show the older one now
    const i = [0, 1, 2].find(k => k !== this.a && k !== this.cur)!;
    const f = this.target(this.frame[i], vw, vh, "rgba8");
    this.frame[i] = f;
    gl.bindTexture(gl.TEXTURE_2D, f.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, video);
    this.p = i; this.pCut = cut;
    return forced;
  }

  /** Shows the waiting real frame and, in Motion tracking mode, finds the motion from the last one. */
  commit(motion: boolean) {
    if (this.p < 0) return;
    const gl = this.gl;
    this.a = this.cur; this.cur = this.p; this.p = -1;
    const i = this.cur, f = this.frame[i]!, vw = f.w, vh = f.h;
    this.count++;
    this.cut = this.pCut;
    if (!motion || !this.motionOk) { this.flowFinal = null; return; }
    // Luma pyramid for this frame: 480 wide, then halves.
    let src: Target = f, rgb = 1;
    for (let l = 0; l < LEVELS; l++) {
      const w = Math.max(8, Math.round(480 / 2 ** l)), h = Math.max(4, Math.round((480 * vh) / vw / 2 ** l));
      const dst = this.target(this.pyr[i][l] ?? null, w, h, "r8");
      this.pyr[i][l] = dst;
      const s = src;
      this.pass(this.progs.luma, dst, w, h, [["s", s.tex]], u => { gl.uniform2f(u("o"), 0.25 / w, 0.25 / h); gl.uniform1i(u("rgb"), rgb); });
      src = dst; rgb = 0;
    }
    this.pyrOf[i] = this.count;
    if (this.count < 2 || this.cut || this.pyrOf[this.a] !== this.count - 1) { this.flowFinal = null; return; }
    const a = this.pyr[this.a], b = this.pyr[i];
    if (a.length < LEVELS || a[0].w !== b[0].w || a[0].h !== b[0].h) return;
    // Coarse-to-fine motion search; one vector per 2x2 luma texels, and per texel on the finest
    // level (about 4x4 screen pixels at 1080p) so small moving parts such as feet get their own.
    let prev: Target | null = null;
    for (let l = LEVELS - 1; l >= 0; l--) {
      const lw = b[l].w, lh = b[l].h, gw = l === 0 ? lw : Math.max(4, lw >> 1), gh = l === 0 ? lh : Math.max(2, lh >> 1);
      const dst = this.target(this.flow[l] ?? null, gw, gh, "rgba16f");
      this.flow[l] = dst;
      const p = prev;
      this.pass(this.progs.search, dst, gw, gh, [["A", a[l].tex], ["B", b[l].tex], ["P", p ? p.tex : null]], u => {
        gl.uniform2f(u("lp"), 1 / lw, 1 / lh);
        gl.uniform2f(u("pp"), p ? 1 / p.w : 0, p ? 1 / p.h : 0);
        gl.uniform1i(u("coarse"), p ? 0 : 1);
        gl.uniform1i(u("r"), l >= 2 ? 2 : 1);
      });
      prev = dst;
    }
    const fin = this.target(this.flowStore, prev!.w, prev!.h, "rgba16f");
    this.flowStore = fin; this.flowFinal = fin;
    const src0 = prev!;
    this.pass(this.progs.median, fin, fin.w, fin.h, [["F", src0.tex]], u => gl.uniform2f(u("fp"), 1 / src0.w, 1 / src0.h));
  }

  /** Draws one screen frame at time t (0 = previous real frame, 1 = newest real frame). */
  render(d: FrameGenDraw) {
    const gl = this.gl;
    const a = this.frame[this.a], b = this.frame[this.cur];
    if (!a || !b) return;
    const canvas = gl.canvas as HTMLCanvasElement;
    if (canvas.width !== d.w || canvas.height !== d.h) { canvas.width = d.w; canvas.height = d.h; }
    // Motion tracking needs motion vectors (cards without float buffers, or the first frame after a cut):
    // without them it is left out, and Motion-aware takes its place when nothing else is on.
    let mode = d.mix & 7;
    if ((mode & 4) && (!this.motionOk || !this.flowFinal)) mode = (mode & 3) || 2;
    const mid = this.target(this.mid, d.w, d.h, "rgba8");
    this.mid = mid;
    this.pass(this.progs.interp, mid, d.w, d.h, [["A", a.tex], ["B", b.tex], ["F", this.flowFinal?.tex ?? null]], u => {
      gl.uniform1f(u("t"), d.t); gl.uniform1i(u("mode"), mode); gl.uniform1f(u("blur"), Math.max(0, Math.min(1, d.blur ?? 0))); gl.uniform1i(u("cut"), this.cut ? 1 : 0);
      gl.uniform2f(u("fpx"), this.flowFinal ? 1 / this.flowFinal.w : 0, this.flowFinal ? 1 / this.flowFinal.h : 0);
      gl.uniform1i(u("up"), d.w > a.w * 1.05 || d.h > a.h * 1.05 ? 1 : 0);
    });
    this.pass(this.progs.out, null, d.w, d.h, [["M", mid.tex]], u => {
      gl.uniform2f(u("px"), 1 / (d.videoW || 1920), 1 / (d.videoH || 1080)); gl.uniform1f(u("sh"), d.sharpen);
    });
  }

  destroy() {
    const gl = this.gl;
    for (const t of [...this.frame, ...this.pyr[0], ...this.pyr[1], ...this.pyr[2], ...this.flow, this.flowStore, this.mid]) if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    Object.values(this.progs).forEach(p => gl.deleteProgram(p.p));
  }
}

/** True for NVIDIA GeForce RTX cards (RTX Video Super Resolution needs RTX 20 series or newer). */
export const isNvidiaRtx = (gpu: string) => /nvidia/i.test(gpu) && /\bRTX\b/i.test(gpu);
/** NVIDIA RTX series of a graphics card name (20, 30, 40, 50...), or null when it is not a GeForce RTX card with a 4-digit model. */
export const nvidiaRtxSeries = (gpu: string): number | null => {
  // "RTX" plus a 4-digit model is only used by NVIDIA (AMD is "RX"), so the maker's name is not required: some scans
  // report just "GeForce RTX 5070" or "RTX 5070". Quadro RTX 4000/5000/6000/8000 are 20-series chips with other numbers.
  if (/quadro/i.test(gpu)) return null;
  const m = /\bRTX\s*(\d)0\d{2}(?!\d)/i.exec(gpu);
  return m ? Number(m[1]) * 10 : null;
};
/** OGSS (the realism filter button of the GTA 6 tab) is offered on NVIDIA RTX 30-series cards and newer (leaq, 2026-12-31). */
export const OGSS_MIN_RTX_SERIES = 30;
export const ogssAllowedOn = (gpu: string) => (nvidiaRtxSeries(gpu) ?? 0) >= OGSS_MIN_RTX_SERIES;
