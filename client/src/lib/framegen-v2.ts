// framegen-v2.ts — Opti Gods frame generation, v2 (design from Claude, wired in by Opti Gods).
// WebGL2 only (needs EXT_color_buffer_float). Source-agnostic: takes WebGL textures only, so the same
// engine works for Xbox and (later) PlayStation Remote Play.
//
// Opti Gods changes to the original: output-size changes no longer throw away the motion data,
// reset() for a new stream, motion blur (RSMB style) along the chosen motion, and the pacer keeps a
// frame id (slots are reused) and a scene-cut flag per frame.
// Polish pass (Claude prompt 2): pollStats() async per-pair stats (scene cuts / menus / loading screens
// are shown without interpolation and reset the motion history; hard pairs get less interpolation to cut
// smearing), AutoTuner (steps quality down on missed vsyncs), adaptiveStrength setting.
//
// What changes vs v1:
//  1. Two flow fields (A→B and B→A) instead of one symmetric field, so every generated pixel can be
//     checked for occlusion (forward-backward consistency). This is the main fix for ghosting/halos
//     around the character and legs vanishing.
//  2. Temporal predictor: last pair's flow seeds this pair's search. Camera turns are continuous, so
//     fast pans that exceed the search range get locked on anyway.
//  3. Texture-aware search: flat areas (road, sky) and compression blocks lean on neighbours instead of
//     returning noise. Confidence-weighted, edge-aware flow smoothing replaces the 3x3 median.
//  4. HUD protection: an auto mask (pixels that stay static while the world moves) plus fixed zones.
//     HUD pixels are crossfaded in place, never warped.
//  5. Ghost suppression: where the match is poor, blending goes to the nearer frame instead of a
//     50/50 double image.
//  6. Real frames go through the exact same resample + sharpen as generated ones → no sharpness pulse.
//  7. DisplayPacer: t is computed from the real vsync time, not a fixed step, so any refresh rate
//     (165 Hz / 30 fps = 5.5x) is perfectly even. The 2x–8x multiplier becomes a cap.

/** Convert the eased fast-turn detector into the blur left on the picture. */
export const fastTurnBlurScale = (fastPan: number): number => 1 - Math.max(0, Math.min(1, fastPan));
export const fastTurnBlurCutPercent = (fastPan: number): number => Math.round((1 - fastTurnBlurScale(fastPan)) * 100);
/** Low match confidence should raise the exponent so weights collapse toward the nearer real frame. */
export const GHOST_CONFIDENCE_EXPONENT_GLSL = "mix(1.0, u_ghost, 1.0 - conf)";
export const LOW_CONFIDENCE_INTERP_TRUST_GLSL = "smoothstep(0.05, 0.35, conf)";

// ───────────────────────────────── shaders ─────────────────────────────────

const VS = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// Luma downsample. Level 0 reads RGBA video, others read R8 luma. 4 bilinear taps = box filter,
// which also knocks down H.264/H.265 block noise before the search.
const FS_LUMA = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_dstTexel;
uniform int u_isColor;
in vec2 v_uv;
out vec4 o;
float L(vec2 uv) {
  vec4 c = texture(u_src, uv);
  return u_isColor == 1 ? dot(c.rgb, vec3(0.299, 0.587, 0.114)) : c.r;
}
void main() {
  vec2 d = u_dstTexel * 0.25;
  float l = 0.25 * (L(v_uv + vec2(-d.x, -d.y)) + L(v_uv + vec2(d.x, -d.y)) +
                    L(v_uv + vec2(-d.x,  d.y)) + L(v_uv + vec2(d.x,  d.y)));
  o = vec4(l, 0.0, 0.0, 1.0);
}`;

// Hierarchical block search, one direction (cur → ref). Flow stored in UV units (resolution-free).
// Output: xy = vector, z = SAD of best match (lower = more confident), w = flatness.
const FS_SEARCH = `#version 300 es
precision highp float;
uniform sampler2D u_cur;
uniform sampler2D u_ref;
uniform sampler2D u_coarse;
uniform sampler2D u_temporal;
uniform vec2 u_texel;
uniform int u_coarsest;
uniform int u_range;
uniform int u_half;
uniform int u_useTemporal;
uniform float u_lambda;
in vec2 v_uv;
out vec4 o;

float g_lam;
vec2 g_pred;

const vec2 RING[8] = vec2[8](vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
                             vec2(1.0, 1.0), vec2(-1.0, 1.0), vec2(1.0, -1.0), vec2(-1.0, -1.0));

float sad(vec2 v) {
  float s = 0.0;
  for (int j = -u_half; j < u_half; j++) {
    for (int i = -u_half; i < u_half; i++) {
      vec2 off = (vec2(float(i), float(j)) + 0.5) * u_texel;
      s += abs(texture(u_cur, v_uv + off).r - texture(u_ref, v_uv + off + v).r);
    }
  }
  vec2 q = v_uv + v;
  float oob = (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) ? 0.25 : 0.0;
  return s / float(4 * u_half * u_half) + oob;
}

float cost(vec2 v) { return sad(v) + g_lam * length((v - g_pred) / u_texel); }

void main() {
  float m = 0.0, m2 = 0.0;
  for (int j = -u_half; j < u_half; j++) {
    for (int i = -u_half; i < u_half; i++) {
      float l = texture(u_cur, v_uv + (vec2(float(i), float(j)) + 0.5) * u_texel).r;
      m += l; m2 += l * l;
    }
  }
  float n = float(4 * u_half * u_half);
  m /= n;
  float sd = sqrt(max(m2 / n - m * m, 0.0));
  float flatness = 1.0 - smoothstep(0.01, 0.05, sd);
  // Flat patches can't be matched reliably: make them follow their neighbours/predictor.
  g_lam = u_lambda * (1.0 + 1.0 * flatness); // 5.2.169: 10x held dim road and sky at zero motion

  vec2 temporal = u_useTemporal == 1 ? texture(u_temporal, v_uv).xy : vec2(0.0);
  vec2 best;
  float bc;

  if (u_coarsest == 1) {
    g_pred = temporal;
    g_lam *= 0.25;
    best = vec2(0.0);
    bc = cost(best);
    for (int j = -u_range; j <= u_range; j++) {
      for (int i = -u_range; i <= u_range; i++) {
        vec2 v = vec2(float(i), float(j)) * u_texel;
        float c = cost(v);
        if (c < bc) { bc = c; best = v; }
      }
    }
    // Second window around last pair's motion: catches pans faster than the search range.
    if (u_useTemporal == 1) {
      for (int j = -2; j <= 2; j++) {
        for (int i = -2; i <= 2; i++) {
          vec2 v = temporal + vec2(float(i), float(j)) * u_texel;
          float c = cost(v);
          if (c < bc) { bc = c; best = v; }
        }
      }
    }
  } else {
    vec2 c0 = texture(u_coarse, v_uv).xy;
    g_pred = c0;
    vec2 cand[7];
    cand[0] = c0;
    cand[1] = texture(u_coarse, v_uv + vec2( 2.0, 0.0) * u_texel).xy;
    cand[2] = texture(u_coarse, v_uv + vec2(-2.0, 0.0) * u_texel).xy;
    cand[3] = texture(u_coarse, v_uv + vec2(0.0,  2.0) * u_texel).xy;
    cand[4] = texture(u_coarse, v_uv + vec2(0.0, -2.0) * u_texel).xy;
    cand[5] = temporal;
    cand[6] = vec2(0.0);
    best = cand[0];
    bc = cost(best);
    for (int k = 1; k < 7; k++) {
      float c = cost(cand[k]);
      if (c < bc) { bc = c; best = cand[k]; }
    }
  }

  // Refinement: two integer rings, then a half-texel ring.
  for (int it = 0; it < 3; it++) {
    float stepSize = it < 2 ? 1.0 : 0.5;
    vec2 center = best;
    for (int k = 0; k < 8; k++) {
      vec2 v = center + RING[k] * stepSize * u_texel;
      float c = cost(v);
      if (c < bc) { bc = c; best = v; }
    }
  }

  o = vec4(best, sad(best), flatness);
}`;

// Confidence-weighted, edge-aware (joint bilateral) flow smoothing. Kills block-shaped outliers from
// compression without dragging background motion across the character's silhouette.
const FS_REFINE = `#version 300 es
precision highp float;
uniform sampler2D u_flow;
uniform sampler2D u_luma;
uniform vec2 u_texel;
uniform int u_enable;
in vec2 v_uv;
out vec4 o;
void main() {
  vec4 c = texture(u_flow, v_uv);
  if (u_enable == 0) { o = c; return; }
  float lc = texture(u_luma, v_uv).r;
  vec2 acc = vec2(0.0);
  float wsum = 0.0;
  for (int j = -2; j <= 2; j++) {
    for (int i = -2; i <= 2; i++) {
      vec2 uv = v_uv + vec2(float(i), float(j)) * u_texel;
      vec4 f = texture(u_flow, uv);
      float l = texture(u_luma, uv).r;
      float w = exp(-float(i * i + j * j) / 4.5)
              * exp(-abs(l - lc) * 30.0)
              / (f.z * 40.0 + 0.02);
      acc += f.xy * w;
      wsum += w;
    }
  }
  o = vec4(acc / wsum, c.z, c.w);
}`;

// Auto HUD mask (half video res, ping-pong). A pixel becomes "HUD" if it has a sharp edge, stays
// unchanged between frames, while the scene around it is clearly moving. Rises slowly, drops fast.
const FS_HUD = `#version 300 es
precision highp float;
uniform sampler2D u_prev;
uniform sampler2D u_A;
uniform sampler2D u_B;
uniform sampler2D u_coarse;
uniform vec2 u_videoPx;
uniform float u_rise;
uniform float u_fall;
in vec2 v_uv;
out vec4 o;
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
void main() {
  vec2 px = 1.0 / u_videoPx;
  vec3 a = texture(u_A, v_uv).rgb;
  vec3 d = abs(a - texture(u_B, v_uv).rgb);
  float diff = max(d.r, max(d.g, d.b));
  float edge = abs(luma(texture(u_A, v_uv + vec2(px.x, 0.0)).rgb) - luma(texture(u_A, v_uv - vec2(px.x, 0.0)).rgb))
             + abs(luma(texture(u_A, v_uv + vec2(0.0, px.y)).rgb) - luma(texture(u_A, v_uv - vec2(0.0, px.y)).rgb));
  float scene = length(texture(u_coarse, v_uv).xy * u_videoPx);
  float m = texture(u_prev, v_uv).r;
  if (diff > 0.10) m -= u_fall;
  else if (diff < 0.03 && edge > 0.12 && scene > 4.0) m += u_rise;
  o = vec4(clamp(m, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

// Interpolation at time t. Super-SloMo style flow-at-t approximation from both flow fields,
// candidate selection (keeps the character), occlusion-aware blending, HUD hold, Catmull-Rom resample.
const FS_INTERP = `#version 300 es
precision highp float;
uniform sampler2D u_A;
uniform sampler2D u_B;
uniform sampler2D u_fwd;
uniform sampler2D u_bwd;
uniform sampler2D u_hud;
uniform vec2 u_videoPx;
uniform vec2 u_flowTexel;
uniform float u_t;
uniform float u_occStrict;
uniform float u_ghost;
uniform float u_tieTol;
uniform int u_hudAuto;
uniform vec4 u_zones[4];
uniform int u_zoneCount;
uniform int u_uploadFlipY;
uniform int u_debug;
uniform float u_blur;
uniform float u_strength;
uniform int u_lite;
uniform float u_pan; // 0 = still scene, 1 = the whole picture is moving
uniform sampler2D u_fade; // 4x3 areas: 1 = this area only changed brightness (a fade)
uniform vec2 u_gflow; // 5.2.204: the whole picture's own motion (a camera turn), UV per game frame
uniform float u_gtrust; // 0 = no common motion, 1 = most of the picture moves together
in vec2 v_uv;
out vec4 o;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

vec4 catmull(sampler2D tex, vec2 uv) {
  vec2 size = u_videoPx;
  vec2 sp = uv * size;
  vec2 tp1 = floor(sp - 0.5) + 0.5;
  vec2 f = sp - tp1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (tp1 - 1.0) / size;
  vec2 t3 = (tp1 + 2.0) / size;
  vec2 t12 = (tp1 + w2 / w12) / size;
  vec4 r = texture(tex, vec2(t0.x,  t0.y))  * w0.x  * w0.y
         + texture(tex, vec2(t12.x, t0.y))  * w12.x * w0.y
         + texture(tex, vec2(t3.x,  t0.y))  * w3.x  * w0.y
         + texture(tex, vec2(t0.x,  t12.y)) * w0.x  * w12.y
         + texture(tex, vec2(t12.x, t12.y)) * w12.x * w12.y
         + texture(tex, vec2(t3.x,  t12.y)) * w3.x  * w12.y
         + texture(tex, vec2(t0.x,  t3.y))  * w0.x  * w3.y
         + texture(tex, vec2(t12.x, t3.y))  * w12.x * w3.y
         + texture(tex, vec2(t3.x,  t3.y))  * w3.x  * w3.y;
  return clamp(r, 0.0, 1.0);
}

float matchErr(vec2 p, vec2 a, vec2 b) {
  vec2 px = 2.0 / u_videoPx;
  float e = abs(luma(texture(u_A, p + a).rgb) - luma(texture(u_B, p + b).rgb));
  e += abs(luma(texture(u_A, p + a + vec2(px.x, 0.0)).rgb) - luma(texture(u_B, p + b + vec2(px.x, 0.0)).rgb));
  e += abs(luma(texture(u_A, p + a - vec2(px.x, 0.0)).rgb) - luma(texture(u_B, p + b - vec2(px.x, 0.0)).rgb));
  e += abs(luma(texture(u_A, p + a + vec2(0.0, px.y)).rgb) - luma(texture(u_B, p + b + vec2(0.0, px.y)).rgb));
  e += abs(luma(texture(u_A, p + a - vec2(0.0, px.y)).rgb) - luma(texture(u_B, p + b - vec2(0.0, px.y)).rgb));
  return e * 0.2;
}

// Fade / UI check with no motion: how much the picture's shape differs once an even brightness change is
// taken out (menus fading in, the phone screen dimming, the pause blur). Small = "same place, only faded".
float fadeErr(vec2 p) {
  vec2 px = 2.0 / u_videoPx;
  float d0 = luma(texture(u_A, p).rgb) - luma(texture(u_B, p).rgb);
  float d1 = luma(texture(u_A, p + vec2(px.x, 0.0)).rgb) - luma(texture(u_B, p + vec2(px.x, 0.0)).rgb);
  float d2 = luma(texture(u_A, p - vec2(px.x, 0.0)).rgb) - luma(texture(u_B, p - vec2(px.x, 0.0)).rgb);
  float d3 = luma(texture(u_A, p + vec2(0.0, px.y)).rgb) - luma(texture(u_B, p + vec2(0.0, px.y)).rgb);
  float d4 = luma(texture(u_A, p - vec2(0.0, px.y)).rgb) - luma(texture(u_B, p - vec2(0.0, px.y)).rgb);
  float m = (d0 + d1 + d2 + d3 + d4) * 0.2;
  return (abs(d0 - m) + abs(d1 - m) + abs(d2 - m) + abs(d3 - m) + abs(d4 - m)) * 0.2;
}

// 1 = pixel at qa in frame A is visible in B too (A→B then B→A returns home).
float visA(vec2 qa) {
  vec2 f = texture(u_fwd, qa).xy;
  vec2 g = texture(u_bwd, qa + f).xy;
  float d = length((f + g) * u_videoPx);
  float thr = mix(6.0, 2.0, u_occStrict) + 0.06 * length(f * u_videoPx);
  return 1.0 - smoothstep(thr, thr * 2.5, d);
}
float visB(vec2 qb) {
  vec2 g = texture(u_bwd, qb).xy;
  vec2 f = texture(u_fwd, qb + g).xy;
  float d = length((f + g) * u_videoPx);
  float thr = mix(6.0, 2.0, u_occStrict) + 0.06 * length(g * u_videoPx);
  return 1.0 - smoothstep(thr, thr * 2.5, d);
}

const vec2 OFFS[9] = vec2[9](vec2(0.0), vec2(2.0, 0.0), vec2(-2.0, 0.0), vec2(0.0, 2.0), vec2(0.0, -2.0),
                             vec2(6.0, 0.0), vec2(-6.0, 0.0), vec2(0.0, 6.0), vec2(0.0, -6.0));

void main() {
  vec2 uv = v_uv;
  vec2 uvTop = u_uploadFlipY == 1 ? vec2(uv.x, 1.0 - uv.y) : uv;

  // HUD weight: auto mask (dilated a little) + fixed zones.
  float hud = 0.0;
  if (u_hudAuto == 1) {
    vec2 hp = 2.0 / u_videoPx;
    float h = texture(u_hud, uv).r;
    h = max(h, texture(u_hud, uv + vec2(hp.x, 0.0)).r);
    h = max(h, texture(u_hud, uv - vec2(hp.x, 0.0)).r);
    h = max(h, texture(u_hud, uv + vec2(0.0, hp.y)).r);
    h = max(h, texture(u_hud, uv - vec2(0.0, hp.y)).r);
    hud = smoothstep(0.35, 0.8, h);
  }
  for (int i = 0; i < 4; i++) {
    if (i >= u_zoneCount) break;
    vec4 z = u_zones[i];
    vec2 e = smoothstep(z.xy, z.xy + 0.004, uvTop) * (1.0 - smoothstep(z.zw - 0.004, z.zw, uvTop));
    hud = max(hud, e.x * e.y);
  }

  if (u_debug == 4) { o = vec4(mix(catmull(u_A, uv).rgb * 0.5, vec3(1.0, 0.2, 0.8), hud), 1.0); return; }
  // Motion blur follows the anti-smear strength (none on a scene cut, less in hard scenes) and never touches the HUD.
  // (Steady from pair to pair: only a scene cut or a very hard scene turns it down, so it never pulses.)
  float blurAmt = u_blur * smoothstep(0.0, 0.3, u_strength) * (1.0 - hud);
  if (u_debug == 1) {
    vec2 f = texture(u_fwd, uv).xy * u_videoPx / 40.0;
    o = vec4(0.5 + 0.5 * clamp(f.x, -1.0, 1.0), 0.5 + 0.5 * clamp(f.y, -1.0, 1.0),
             0.5 + 0.25 * clamp(length(f), 0.0, 2.0), 1.0);
    return;
  }

  // Real frames take the same resample path as generated ones → no sharpness pulse.
  // (With motion blur on they go through the blur too, so every frame has the same blur.)
  if (blurAmt <= 0.001) {
    if (u_t <= 0.0001) { o = catmull(u_A, uv); return; }
    if (u_t >= 0.9999) { o = catmull(u_B, uv); return; }
  }

  float t = u_t;
  float errs[11];
  vec2 fa[11];
  vec2 fb[11];
  float mot[11];
  float bestE = 1e9;
  vec2 vSum = vec2(0.0), vSq = vec2(0.0);
  float vN = 0.0;
  for (int k = 0; k < 10; k++) {
    // Low-end GPU: skip the far ring of candidates (about 40% less work per pixel).
    if (u_lite == 1 && k >= 5 && k < 9) { errs[k] = 1e9; fa[k] = vec2(0.0); fb[k] = vec2(0.0); mot[k] = 1e9; continue; }
    vec2 f01 = vec2(0.0), f10 = vec2(0.0);
    if (k < 9) {
      vec2 q = uv + OFFS[k] * u_flowTexel;
      f01 = texture(u_fwd, q).xy;
      f10 = texture(u_bwd, q).xy;
      vec2 vp = f01 * u_videoPx; vSum += vp; vSq += vp * vp; vN += 1.0;
    }
    vec2 a = -(1.0 - t) * t * f01 + t * t * f10;           // flow t → A
    vec2 b = (1.0 - t) * (1.0 - t) * f01 - t * (1.0 - t) * f10; // flow t → B
    float e = matchErr(uv, a, b);
    errs[k] = e; fa[k] = a; fb[k] = b;
    mot[k] = length(f01 * u_videoPx);
    bestE = min(bestE, e);
  }
  // 5.2.204: one more candidate while the camera turns: the motion the whole picture shares. A repeating pattern (wall
  // art, blinds, a fence) matches several shifts equally well, and the local search can pick the wrong copy of it; the
  // true motion of such a spot is the camera's. See where it is chosen below.
  errs[10] = 1e9; fa[10] = vec2(0.0); fb[10] = vec2(0.0); mot[10] = 1e9;
  if (u_gtrust > 0.0) {
    vec2 ga = -t * u_gflow, gb = (1.0 - t) * u_gflow;
    errs[10] = matchErr(uv, ga, gb); fa[10] = ga; fb[10] = gb; mot[10] = length(u_gflow * u_videoPx);
  }
  // Among near-best close candidates (centre, 2-texel ring, no motion), least motion wins (keeps the centred
  // character pinned).
  float bestNear = 1e9;
  for (int k = 0; k < 10; k++) { if (k < 5 || k == 9) bestNear = min(bestNear, errs[k]); }
  // 5.2.169: while the camera moves, "least motion" may only break very close ties, and "no motion" has to match
  // as well as the best. Flat road and night scenes were all "ties", so they were cross-faded in place (ghosting).
  float tie = u_tieTol * (1.0 - 0.8 * u_pan);
  int pick = 0;
  float pickMot = 1e9;
  for (int k = 0; k < 10; k++) {
    float lim = bestNear + (k == 9 ? mix(u_tieTol, 0.002, u_pan) : tie);
    if ((k < 5 || k == 9) && errs[k] <= lim && mot[k] < pickMot) { pick = k; pickMot = mot[k]; }
  }
  // Far ring (6 texels, off with Low-end GPU): only when it matches clearly better, never on "least motion".
  // 5.2.156 log: artifacts came back with Low-end GPU off; motion borrowed from 6 texels away (often the still
  // background) won near-ties at the edges of moving cars and people and smeared them.
  float farE = errs[pick] - u_tieTol - 0.01;
  for (int k = 5; k < 9; k++) {
    if (errs[k] < farE) { pick = k; farE = errs[k]; }
  }

  // 5.2.204: where the camera's own motion matches as well as the local search's motion, the camera's motion is used:
  // the spot then moves with the rest of the picture. Where it matches worse (a car or a person moving on their own)
  // or where "no motion" matches just as well (a HUD that stays put) the local choice stays. No occlusion test for it:
  // a spot that matches this well is visible in both pictures.
  if (u_gtrust > 0.0 && errs[10] <= errs[pick] + 0.006 * u_gtrust && errs[9] > errs[10] + 0.02) pick = 10;

  // Menus, the phone and pause-menu fades: when the spot only faded or stayed put, use no motion at all
  // (a clean cross-fade) instead of a guessed motion that makes the picture ripple like water.
  float ez = fadeErr(uv);
  // 5.2.204: not while the picture pans. A repeating high-contrast pattern (wall art, blinds) has many spots where the
  // two pictures look the same by chance; those were taken for "only faded" and cross-faded in place, so a slow pan
  // showed the pattern torn and double-edged. The margin shrinks to nothing as the pan speed goes up.
  if (pick != 9 && ez < 0.02 * (1.0 - u_pan) && ez <= errs[pick] + 0.01 - 0.012 * u_pan) { pick = 9; errs[9] = ez; }
  // Ripple guard: neighbouring motion that disagrees a lot (sliding phone, scrolling menu, flat panels)
  // is not trusted; the spot leans to the nearer real frame instead of being warped.
  vec2 vMean = vSum / vN;
  float vSpread = sqrt(max(vSq.x / vN - vMean.x * vMean.x, 0.0) + max(vSq.y / vN - vMean.y * vMean.y, 0.0));
  float incoherent = pick < 9 ? smoothstep(3.0 + 0.2 * length(vMean), 10.0 + 0.4 * length(vMean), vSpread) : 0.0;

  vec2 a = fa[pick], b = fb[pick];
  float err = errs[pick];
  float vA = 1.0, vB = 1.0;
  if (pick < 9) { vA = visA(uv + a); vB = visB(uv + b); }

  if (u_debug == 2) { o = vec4(vec3(clamp(err * 8.0, 0.0, 1.0)), 1.0); return; }
  if (u_debug == 3) { o = vec4(1.0 - vA, 1.0 - vB, 0.0, 1.0); return; }

  // Occlusion-aware weights. Reliable matches blend both warped frames; uncertain matches favor the nearer frame.
  float conf = (1.0 - smoothstep(0.03, 0.12, err)) * u_strength * (1.0 - 0.8 * incoherent);
  float kexp = ${GHOST_CONFIDENCE_EXPONENT_GLSL};
  float wA = pow((1.0 - t) * vA + 1e-3, kexp);
  float wB = pow(t * vB + 1e-3, kexp);
  vec4 col = (catmull(u_A, uv + a) * wA + catmull(u_B, uv + b) * wB) / (wA + wB);
  // At the exact midpoint the weights are equal regardless of exponent. Fall back to the nearer real frame
  // on uncertain matches so a bad flow cannot show two displaced copies of an edge.
  float interpTrust = ${LOW_CONFIDENCE_INTERP_TRUST_GLSL};
  if (interpTrust < 0.999) {
    vec4 nearer = t < 0.5 ? catmull(u_A, uv) : catmull(u_B, uv);
    col = mix(nearer, col, interpTrust);
  }

  // 5.2.169: where the two moved pictures still disagree, show one of them instead of a double image:
  // the side that can see the spot, otherwise the nearer real frame.
  if (pick < 9 && t > 0.0001 && t < 0.9999) {
    vec3 sa = catmull(u_A, uv + a).rgb, sb = catmull(u_B, uv + b).rgb;
    float dis = smoothstep(0.08, 0.20, abs(luma(sa) - luma(sb)));
    bool useA = abs(vA - vB) > 0.2 ? vA > vB : t < 0.5;
    col = mix(col, vec4(useA ? sa : sb, 1.0), dis);
  }

  // Motion blur (like RSMB): 7 samples in a straight line along this spot's motion, around the made frame,
  // so real and made frames get the same blur (no pulsing). Only where the motion is trusted: a poor match,
  // neighbours that disagree, or a hidden spot gets no blur (blurring a wrong motion is what looked watery).
  if (blurAmt > 0.001 && pick < 9) {
    vec2 m = texture(u_fwd, uv + OFFS[pick] * u_flowTexel).xy;
    float mpx = length(m * u_videoPx);
    float trust = (1.0 - smoothstep(0.03, 0.10, err)) * (1.0 - incoherent) * min(vA, vB) * smoothstep(1.5, 4.0, mpx);
    float amt = blurAmt * trust;
    if (amt > 0.01) {
      vec2 span = m * (0.5 * amt);
      float spx = mpx * 0.5 * amt;
      // 5.2.173: at most 16 px (was 48). 7 samples over 48 px sat 8 px apart, so a fast camera showed stepped copies
      // (leaq: more smearing with motion blur on); over 16 px they are under 3 px apart and blend smoothly.
      float spxCap = mix(16.0, 9.0, u_pan);
      if (spx > spxCap) span *= spxCap / spx;
      // 5.2.174: 12 samples (was 7). leaq (5.2.173): blur looks worst with the stick all the way left/right; there the
      // trail is at its 16 px cap and 7 samples sat 2.7 px apart, which shows as faint stepped edges on a fast pan.
      // 12 samples are 1.5 px apart (a smooth streak). His log: 1.3 ms of graphics work per made frame, so it's cheap.
      vec4 acc = vec4(0.0);
      for (int k = 0; k < 12; k++) {
        vec2 d = span * ((float(k) - 5.5) / 11.0);
        acc += (texture(u_A, uv + a + d) * wA + texture(u_B, uv + b + d) * wB) / (wA + wB);
      }
      col = mix(col, acc / 12.0, clamp(amt * 1.5, 0.0, 1.0));
    }
  }

  // Text / map guard (5.2.160): sharp detail (map labels, roads and icons on the map, menu text) whose match is
  // not clean is shown from the nearer real frame instead of a 50/50 mix of two misplaced copies. Zooming the map
  // scales the whole picture, which a moved-block search cannot follow, and the mix of two copies is the smear.
  // Only on high-contrast spots with a poor match, so the 3D world in motion keeps its frame gen.
  if (pick < 9 && t > 0.0001 && t < 0.9999) {
    vec2 dp = 1.5 / u_videoPx;
    float c0 = luma(texture(u_A, uv).rgb);
    float c1 = luma(texture(u_A, uv + vec2(dp.x, 0.0)).rgb), c2 = luma(texture(u_A, uv - vec2(dp.x, 0.0)).rgb);
    float c3 = luma(texture(u_A, uv + vec2(0.0, dp.y)).rgb), c4 = luma(texture(u_A, uv - vec2(0.0, dp.y)).rgb);
    float contrast = max(max(max(c0, c1), max(c2, max(c3, c4))) - min(min(c0, c1), min(c2, min(c3, c4))), 0.0);
    float detail = smoothstep(0.10, 0.25, contrast);
    float snap = detail * max(smoothstep(mix(0.035, 0.022, u_pan), mix(0.08, 0.055, u_pan), err), incoherent);
    if (snap > 0.01) {
      vec4 nearest = t < 0.5 ? catmull(u_A, uv) : catmull(u_B, uv);
      col = mix(col, nearest, clamp(snap, 0.0, 1.0));
    }
  }

  // 5.2.170: a fade (phone, map, menus, black screens) is a plain blend of the two real frames, whatever
  // the motion before it was.
  float fd = texture(u_fade, uv).r;
  if (fd > 0.0 && t > 0.0001 && t < 0.9999) col = mix(col, mix(catmull(u_A, uv), catmull(u_B, uv), t), fd);

  if (hud > 0.0) {
    vec4 still = mix(catmull(u_A, uv), catmull(u_B, uv), t);
    col = mix(col, still, hud);
  }
  o = col;
}`;

// CAS-style sharpen, applied to EVERY output frame (real and generated).
const FS_CAS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform sampler2D u_fwd;
uniform vec2 u_videoPx;
uniform vec2 u_texel;
uniform float u_sharp;
uniform float u_bright;
uniform float u_look;
uniform int u_flip;
in vec2 v_uv;
out vec4 o;
// Near-black smoothing, only with Brightness on (5.2.200, leaq: "in black spots i am seeing checkers").
// The console's video keeps near-black areas in 16x16 blocks that differ by one step out of 255. Nobody can
// see that until the Brightness curve lifts the darkest tones the most (one step becomes 4 at 25%, 26 at
// 100%). So before the curve, a near-black pixel is evened out with the 8 places one block (16 video pixels)
// away; the 1-2-1 weights each way cancel a checkerboard of blocks exactly. A place only counts when it is
// within about one step of this pixel, so detail, edges and bright things next to a dark area are never
// mixed in, and no pixel moves by more than about one step. Returns the change to add (0 for other pixels).
vec3 evenDark(vec3 e, vec2 uv) {
  float top = (24.0 + 40.0 * u_bright) / 255.0;
  float dark = 1.0 - smoothstep(0.5 * top, top, max(e.r, max(e.g, e.b)));
  if (dark <= 0.0) return vec3(0.0);
  vec2 s = 16.0 / u_videoPx;
  vec3 acc = e * 4.0;
  float wsum = 4.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    if (i == 0 && j == 0) continue;
    vec3 n = textureLod(u_src, uv + vec2(float(i), float(j)) * s, 0.0).rgb;
    vec3 df = abs(n - e);
    float w = float((2 - abs(i)) * (2 - abs(j))) * (1.0 - smoothstep(1.25 / 255.0, 2.25 / 255.0, max(df.r, max(df.g, df.b))));
    acc += n * w; wsum += w;
  }
  return (acc / wsum - e) * dark;
}
void main() {
  vec2 uv = u_flip == 1 ? vec2(v_uv.x, 1.0 - v_uv.y) : v_uv;
  vec3 b = texture(u_src, uv + vec2(0.0, -u_texel.y)).rgb;
  vec3 d = texture(u_src, uv + vec2(-u_texel.x, 0.0)).rgb;
  vec3 e = texture(u_src, uv).rgb;
  vec3 f = texture(u_src, uv + vec2(u_texel.x, 0.0)).rgb;
  vec3 h = texture(u_src, uv + vec2(0.0, u_texel.y)).rgb;
  vec3 mn = min(e, min(min(b, d), min(f, h)));
  vec3 mx = max(e, max(max(b, d), max(f, h)));
  vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
  // Grain guard: flat, low-contrast detail (asphalt, sky, video-compression noise) is sharpened less,
  // and so is fast motion (driving), where sharpening only brings out grain. Edges keep full sharpness.
  float contrast = max(max(mx.r - mn.r, mx.g - mn.g), mx.b - mn.b);
  float motionPx = length(texture(u_fwd, uv).xy * u_videoPx);
  float guard = smoothstep(0.02, 0.09, contrast) * (1.0 - 0.9 * smoothstep(4.0, 22.0, motionPx));
  vec3 w = amp * guard * (-1.0 / mix(8.0, 5.0, clamp(u_sharp, 0.0, 1.0))) * step(0.001, u_sharp);
  vec3 c = clamp((b * w + d * w + f * w + h * w + e) / (1.0 + 4.0 * w), 0.0, 1.0);
  // 5.2.202 fullscreen sharpness (leaq, Sharp 100%: a small window "captures the full sharpness", fullscreen "doesnt
  // look as sharp"). The pass above compares each pixel with the pixels right next to it on screen. In a half-size
  // window those are 2 stream pixels away, which is where the stream's detail is, so it shows. Shown at the stream's
  // own size they are 1 stream pixel away, where a compressed stream has almost nothing left to bring out. This adds
  // the same comparison 2 stream pixels away, with the same strength curve as above, so the big picture gets the
  // boost the window gets. It fades out as the picture gets smaller than the stream (none at 0.6x and below: a small
  // window looks exactly as before) and is off at Sharp 0. Kept in check: next to nothing near black or white (the
  // same rule as above), nothing in flat or noisy areas (the grain guard, measured over the wider area), no pixel
  // moves by more than 7% of full range at Sharp 100% (bounds the bright and dark rims on hard edges), and it only
  // changes brightness, not colour. Checked on two 1080p pictures: Sharp 0 and window sizes give the same pixels as
  // 5.2.201; at stream size and Sharp 100% edges 2 stream pixels apart gain x1.57-1.63 (5.2.201: x1.28-1.29; the
  // half-size window: x1.51-1.60).
  // In fast motion it keeps a tenth, like the pass above, up to Sharp 50%; above that it keeps up to half at 100%
  // (leaq: "cars look blurry while passing"), because it does not touch the single-pixel grain that guard is for.
  float sh = clamp(u_sharp, 0.0, 1.0);
  float wide = step(0.001, u_sharp) * smoothstep(0.6, 0.9, 1.0 / (u_texel.y * u_videoPx.y));
  if (wide > 0.0) {
    vec2 s = 2.0 / u_videoPx;
    vec3 b2 = textureLod(u_src, uv + vec2(0.0, -s.y), 0.0).rgb;
    vec3 d2 = textureLod(u_src, uv + vec2(-s.x, 0.0), 0.0).rgb;
    vec3 f2 = textureLod(u_src, uv + vec2(s.x, 0.0), 0.0).rgb;
    vec3 h2 = textureLod(u_src, uv + vec2(0.0, s.y), 0.0).rgb;
    vec3 mn2 = min(mn, min(min(b2, d2), min(f2, h2)));
    vec3 mx2 = max(mx, max(max(b2, d2), max(f2, h2)));
    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
    float lo = dot(mn2, LUMA), hi = dot(mx2, LUMA);
    float amp2 = sqrt(clamp(min(lo, 1.0 - hi) / max(hi, 1e-4), 0.0, 1.0));
    float con2 = max(max(mx2.r - mn2.r, mx2.g - mn2.g), mx2.b - mn2.b);
    float still = 1.0 - mix(0.9, 0.5, smoothstep(0.5, 1.0, sh)) * smoothstep(4.0, 22.0, motionPx);
    float w2 = amp2 * smoothstep(0.02, 0.09, con2) * still / mix(8.0, 5.0, sh);
    float lim = 0.07 * sh;
    float add = clamp(dot(e - 0.25 * (b2 + d2 + f2 + h2), LUMA) * 4.0 * w2 / (1.0 - 4.0 * w2), -lim, lim);
    c = clamp(c + wide * add, 0.0, 1.0);
  }
  // OGSS 0..1 (Opti Gods Super Shading; hotbar button: 4 layers, 25% each). Opti Gods' own realism filter, in the
  // same family as Sharp. It is NOT NVIDIA DLSS 5 and it is not AI: it cannot understand the scene. It pushes the
  // things DLSS 5 is known for with plain picture maths, all in this pass (no extra pass or texture, 8 more samples
  // per pixel, nothing at 0):
  //  - small shadows: 4 pairs of opposite places 3.5 and 7.5 stream pixels away are compared with the pixel. Where
  //    it is darker than BOTH sides of a pair (a crease, a fold, a gap, where two things touch) it is deepened, by
  //    scaling the colour that is there, so a shadow keeps its colour;
  //  - highlights on shiny things: where it is brighter than BOTH sides of a pair (a glint on paint, wet road,
  //    fabric sheen) light is added, more on bright surfaces, never into white;
  //  - skin tones: warm skin-like colours get half of the two steps above (pores and compression grain are not dug
  //    out) and a faint warm lift inside their creases, the way light passes through skin;
  //  - a gentle contrast curve around mid grey (shadows at most about 4 steps of 255 darker at 100%; measured on the
  //    strongest colour channel, so a saturated red or blue light is not treated as a shadow) and richer colour
  //    where colour is weak (less on skin, none in near-black).
  // Kept in check: the border between two large areas is not darker or brighter than both of its sides, so outlines
  // get no glow or dark rim; differences under about 4 steps of 255 are ignored (compression grain); near-black and
  // near-white are left alone (the stream's blocks stay hidden, nothing clips); it is eased off in fast motion; and
  // the shadow and highlight step moves no colour channel by more than 5% of full range at 100% (the shadow scale
  // is measured on the strongest channel for that reason: measured on brightness it cut a pure red or blue by up to
  // two thirds). At 0 the output is exactly what it was before this setting existed (checked pixel for pixel
  // against the 5.2.214 pass).
  if (u_look > 0.0) {
    const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
    float L = clamp(u_look, 0.0, 1.0);
    vec2 px = u_texel * max(1.0, 1.0 / (u_texel.y * u_videoPx.y));
    float a0 = dot(textureLod(u_src, uv + vec2(-3.5, -3.5) * px, 0.0).rgb, LW), a1 = dot(textureLod(u_src, uv + vec2(3.5, 3.5) * px, 0.0).rgb, LW);
    float c0 = dot(textureLod(u_src, uv + vec2(3.5, -3.5) * px, 0.0).rgb, LW), c1 = dot(textureLod(u_src, uv + vec2(-3.5, 3.5) * px, 0.0).rgb, LW);
    float h0 = dot(textureLod(u_src, uv + vec2(-7.5, 0.0) * px, 0.0).rgb, LW), h1 = dot(textureLod(u_src, uv + vec2(7.5, 0.0) * px, 0.0).rgb, LW);
    float v0 = dot(textureLod(u_src, uv + vec2(0.0, -7.5) * px, 0.0).rgb, LW), v1 = dot(textureLod(u_src, uv + vec2(0.0, 7.5) * px, 0.0).rgb, LW);
    float base = dot(e, LW);
    float valley = max(max(min(a0, a1), min(c0, c1)), max(min(h0, h1), min(v0, v1))) - base;
    float ridge = base - min(min(max(a0, a1), max(c0, c1)), min(max(h0, h1), max(v0, v1)));
    valley = max(valley - 0.016, 0.0);
    valley *= 1.0 - smoothstep(0.25, 0.60, valley);
    ridge = max(ridge - 0.016, 0.0);
    ridge *= 1.0 - smoothstep(0.25, 0.60, ridge);
    float skin = smoothstep(0.03, 0.10, e.r - e.g) * (1.0 - smoothstep(0.22, 0.40, e.r - e.g)) * smoothstep(-0.02, 0.05, e.g - e.b) * smoothstep(0.12, 0.30, base);
    float keep = smoothstep(0.03, 0.14, base) * (1.0 - smoothstep(0.82, 0.98, base)) * (1.0 - 0.7 * smoothstep(6.0, 28.0, motionPx));
    float lim = 0.05 * L;
    float amt = clamp((ridge * (0.8 + 0.7 * smoothstep(0.45, 0.80, base)) - valley * 1.4) * 0.6 * L * keep, -lim, lim) * (1.0 - 0.5 * skin);
    c = clamp(amt < 0.0 ? c * max(0.0, 1.0 + amt / max(max(c.r, max(c.g, c.b)), 0.04)) : c + amt, 0.0, 1.0);
    c = clamp(c + vec3(0.020, 0.005, 0.0) * (L * skin * keep * smoothstep(0.0, 0.05, valley)), 0.0, 1.0);
    float val = max(c.r, max(c.g, c.b));
    c = clamp(c * (1.0 + L * (val < 0.5 ? 0.16 : 0.30) * (2.0 * val - 1.0) * (1.0 - val)), 0.0, 1.0);
    float mxc = max(c.r, max(c.g, c.b));
    float sat = mxc - min(c.r, min(c.g, c.b));
    float vib = 0.30 * L * (1.0 - smoothstep(0.30, 0.75, sat)) * (1.0 - 0.6 * skin) * smoothstep(0.02, 0.10, mxc);
    c = clamp(mix(vec3(dot(c, LW)), c, 1.0 + vib), 0.0, 1.0);
  }
  // Brightness 0..1 (slider 0..100): lifts gamma and a little gain, so dark nights come up the way GTA's own brightness does.
  if (u_bright > 0.0) c = clamp(pow(clamp(c + evenDark(e, uv), 0.0, 1.0), vec3(1.0 / (1.0 + 1.2 * u_bright))) * (1.0 + 0.25 * u_bright), 0.0, 1.0);
  o = vec4(c, 1.0);
}`;

// ───────────────────────────────── settings ─────────────────────────────────

export type HudZone = [x0: number, y0: number, x1: number, y1: number]; // 0..1, origin top-left

export interface FramegenV2Settings {
  /** 0..1 — higher = treats more pixels as occluded (less ghosting, slightly more nearest-frame snapping). */
  occlusionStrictness: number;
  /** 1..8 — how hard poor matches collapse to the nearer frame instead of blending (anti-ghost). */
  ghostSuppression: number;
  /** 0..0.05 — candidate tie tolerance; bigger keeps the character pinned more aggressively. */
  characterLock: number;
  /** 0..1 — CAS sharpen applied to all frames. */
  sharpen: number;
  /** 0..1 — brightness lift (gamma + gain) on every output frame. */
  bright?: number;
  /** 0..1 — OGSS, Opti Gods Super Shading (own realism filter: small shadows, highlights, skin tones, tone, colour; 4 layers of 25%). 0 = off. Not NVIDIA DLSS, not AI. */
  look?: number;
  hudAuto: boolean;
  hudZones: HudZone[];
  /** Coarse exhaustive search radius in coarse texels (6..12). 10 ≈ ±320 px at 1080p. */
  searchRange: number;
  temporalPredictor: boolean;
  flowSmoothing: boolean;
  /** Set true only if you upload frames with UNPACK_FLIP_Y_WEBGL = true. */
  uploadFlipY: boolean;
  /** 0 off, 1 flow, 2 match error, 3 occlusion (red = hidden in A, green = hidden in B), 4 HUD mask. */
  debugView: 0 | 1 | 2 | 3 | 4;
  /** 0..1 — motion blur along the motion (RSMB style); 0 = off. */
  blur: number;
  /** Low-end GPU: fewer motion candidates per pixel (cheaper, slightly less exact). */
  lite?: boolean;
  /** Scene-cut detection + whole-frame anti-smear (reads back a tiny stats texture asynchronously). */
  adaptiveStrength?: boolean;
}

export interface FramegenStats {
  /** Mean block-match error of the pair (0..1). */
  meanError: number;
  /** Share of textured blocks with a poor match (0..1). */
  badFraction: number;
  /** Median camera/scene motion in video pixels per game frame. */
  motionPx: number;
  /** 0..1 interpolation strength used for this pair. */
  strength: number;
  /** True when the pair was a cut/menu/loading switch — shown without interpolation. */
  sceneCut: boolean;
}

/** Starting guesses for a GTA-style HUD (minimap bottom-left, money/wanted top-right). Tune in the UI. */
export const GTA_HUD_ZONES: HudZone[] = [
  [0.0, 0.74, 0.22, 1.0],
  [0.74, 0.0, 1.0, 0.14],
];

export const DEFAULT_FG2: FramegenV2Settings = {
  occlusionStrictness: 0.5,
  ghostSuppression: 5,
  characterLock: 0.015,
  sharpen: 0.35,
  hudAuto: true,
  hudZones: GTA_HUD_ZONES,
  searchRange: 10,
  temporalPredictor: true,
  flowSmoothing: true,
  uploadFlipY: false,
  debugView: 0,
  blur: 0,
  adaptiveStrength: true,
};

// ───────────────────────────────── engine ─────────────────────────────────

type Tex = { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number };
const LEVELS = 4;

// 5.2.170 fade test, one output texel per area (4x3). An area is a fade when one picture is a straight
// brightness remap of the other IN PLACE (B = gain * A + offset, including to or from black) and its brightness
// really changed. Camera or object motion breaks the in-place fit.
const FS_FADE = `#version 300 es
precision highp float;
uniform sampler2D u_A;
uniform sampler2D u_B;
in vec2 v_uv;
out vec4 o;
void main() {
  vec2 cell = floor(v_uv * vec2(4.0, 3.0));
  float sa = 0.0, sb = 0.0, saa = 0.0, sbb = 0.0, sab = 0.0;
  for (int y = 0; y < 16; y++) for (int x = 0; x < 16; x++) {
    vec2 p = (cell + (vec2(float(x), float(y)) + 0.5) / 16.0) / vec2(4.0, 3.0);
    float a = dot(texture(u_A, p).rgb, vec3(0.299, 0.587, 0.114));
    float b = dot(texture(u_B, p).rgb, vec3(0.299, 0.587, 0.114));
    sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
  }
  float n = 256.0;
  float ma = sa / n, mb = sb / n;
  float va = max(saa / n - ma * ma, 0.0), vb = max(sbb / n - mb * mb, 0.0), cov = sab / n - ma * mb;
  // What the best in-place brightness remap leaves unexplained, in either direction.
  float rb = sqrt(max(vb - cov * cov / max(va, 1e-6), 0.0));
  float ra = sqrt(max(va - cov * cov / max(vb, 1e-6), 0.0));
  float fitB = 1.0 - smoothstep(1.0, 1.8, rb / max(0.012, 0.12 * sqrt(vb)));
  float fitA = 1.0 - smoothstep(1.0, 1.8, ra / max(0.012, 0.12 * sqrt(va)));
  // To black the darker picture is flat, so judge each direction only against the picture being explained.
  float fit = va >= vb ? fitB : fitA;
  // One picture flat and the other not is only a fade when the flat one is dark. Otherwise it can be an object
  // moving into plain sky or a plain wall.
  if (min(va, vb) < 0.0004 && max(va, vb) > 0.0016 && (va < vb ? ma : mb) > 0.08) fit = 0.0;
  float changed = smoothstep(0.015, 0.035, abs(ma - mb));
  o = vec4(cov >= -1e-5 ? fit * changed : 0.0);
}`;

export class FramegenV2 {
  private gl: WebGL2RenderingContext;
  private progs: Record<string, WebGLProgram> = {};
  private locs = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private vao: WebGLVertexArrayObject;
  private zero: Tex;
  private pyr: Tex[][] = [];          // [slot][level]  R8 luma
  private flow: Tex[][] = [[], []];   // [dir][level]   RGBA16F, dir 0 = A→B, 1 = B→A
  private refined: Tex[][] = [[], []];// [dir][pingpong]
  private cur = 0;
  private hud: Tex[] = [];
  private hudIdx = 0;
  private mid: Tex | null = null;
  private hasPrevFlow = false;
  private vw = 0; private vh = 0; private ow = 0; private oh = 0;
  private pbo: WebGLBuffer;
  private fence: WebGLSync | null = null;
  private fadeTex!: Tex;
  private fadePbo!: WebGLBuffer;
  private fadeFence: WebGLSync | null = null;
  /** How many of the 12 areas the last checked pair saw as a fade. */
  fadeAreas = 0;

  /** The fade result of the last checked pair, once the graphics card has it (never blocks). */
  pollFade(): number | null {
    const gl = this.gl;
    if (!this.fadeFence) return null;
    const st = gl.clientWaitSync(this.fadeFence, 0, 0);
    if (st === gl.TIMEOUT_EXPIRED) return null;
    gl.deleteSync(this.fadeFence); this.fadeFence = null;
    if (st === gl.WAIT_FAILED) return null;
    const d = new Uint8Array(48);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.fadePbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, d);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    let n = 0;
    for (let i = 0; i < 12; i++) if (d[i * 4] > 127) n++;
    return (this.fadeAreas = n);
  }
  private statsW = 0; private statsH = 0;
  private strength = 1;
  /** Latest pair statistics (null until the first readback completes). */
  lastStats: FramegenStats | null = null;
  /** 0 = calm, 1 = the whole picture is turning fast (eased); turns motion blur down. */
  fastPan = 0;
  /** 5.2.204: the picture's common motion (median of the coarse A to B flow, UV per game frame) and how much of it
   *  agrees (0 = nothing, 1 = most blocks). Used as one more motion candidate while the camera turns. */
  gflow: [number, number] = [0, 0];
  gtrust = 0;
  private gcommon = { gx: 0, gy: 0, agree: 0 };

  constructor(gl: WebGL2RenderingContext, private slotCount = 4) {
    this.gl = gl;
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('FramegenV2: EXT_color_buffer_float missing');
    this.program('luma', FS_LUMA);
    this.program('search', FS_SEARCH);
    this.program('refine', FS_REFINE);
    this.program('hud', FS_HUD);
    this.program('interp', FS_INTERP);
    this.program('cas', FS_CAS);
    this.program('fade', FS_FADE);
    this.fadeTex = this.makeTex(4, 3, gl.RGBA8);
    this.fadePbo = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    this.zero = this.makeTex(1, 1, gl.RGBA16F);
    this.pbo = gl.createBuffer()!;
  }

  /**
   * Call once per animation frame (cheap, never blocks). When the async readback for the current
   * pair is ready, it updates strength / scene-cut state and returns the new stats.
   */
  pollStats(): FramegenStats | null {
    const gl = this.gl;
    if (!this.fence) return null;
    const st = gl.clientWaitSync(this.fence, 0, 0);
    if (st === gl.TIMEOUT_EXPIRED) return null;
    gl.deleteSync(this.fence);
    this.fence = null;
    if (st === gl.WAIT_FAILED) return null;
    const n = this.statsW * this.statsH;
    if (!n) return null;
    const data = new Float32Array(n * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    let sum = 0, bad = 0, textured = 0;
    const mot: number[] = [];
    for (let i = 0; i < n; i++) {
      const fx = data[i * 4] * this.vw, fy = data[i * 4 + 1] * this.vh;
      const sad = data[i * 4 + 2], flat = data[i * 4 + 3];
      sum += sad;
      mot.push(Math.hypot(fx, fy));
      if (flat < 0.5) { textured++; if (sad > 0.08) bad++; }
    }
    // 5.2.204: median motion vector of the textured blocks and the share of them that agree with it.
    const fxs: number[] = [], fys: number[] = [];
    for (let i = 0; i < n; i++) if (data[i * 4 + 3] < 0.5) { fxs.push(data[i * 4]); fys.push(data[i * 4 + 1]); }
    let gx = 0, gy = 0, agree = 0;
    if (fxs.length >= 12) {
      const med = (a: number[]) => { const c = a.slice().sort((x, y) => x - y); return c[c.length >> 1]; };
      gx = med(fxs); gy = med(fys);
      const tol = Math.max(3, 0.25 * Math.hypot(gx * this.vw, gy * this.vh));
      for (let i = 0; i < fxs.length; i++) if (Math.hypot((fxs[i] - gx) * this.vw, (fys[i] - gy) * this.vh) <= tol) agree++;
      agree /= fxs.length;
    }
    this.gcommon = { gx, gy, agree };
    mot.sort((a, b) => a - b);
    const meanError = sum / n;
    const badFraction = textured ? bad / textured : 0;
    const sceneCut = meanError > 0.16 || badFraction > 0.7;
    // 5.2.183: a camera change (leaving a car, starting to sprint) is often a fast move, not a real cut, so the output
    // no longer drops to the plain 30 FPS frames: strength falls to a small floor at once and climbs back over ~4 pairs
    // instead of jumping, and the last motion field is kept (the per-pixel match check already rejects it where wrong).
    const target = sceneCut ? 0.15 : 1 - 0.75 * smooth(0.2, 0.55, badFraction);
    const strength = target < this.strength ? target : this.strength + (target - this.strength) * 0.35;
    this.strength = strength;
    this.lastStats = { meanError, badFraction, motionPx: mot[mot.length >> 1] ?? 0, strength, sceneCut };
    { const g = this.gcommon;
      // Only a real camera turn (6+ px per game frame, most of the picture moving together), never on a scene cut.
      this.gtrust = sceneCut ? 0 : smooth(0.45, 0.7, g.agree) * smooth(6, 14, Math.hypot(g.gx * this.vw, g.gy * this.vh));
      this.gflow = [g.gx, g.gy]; }
    // 5.2.175 fast turns: leaq (5.2.174) saw heavy smear turning in a car or boat with motion blur on, and the least
    // smear with it off. While the whole picture moves fast (median 20-60+ px per game frame), the blur is turned down
    // to a quarter. Eased over ~0.1 s (stats come 30 times a second) so it never pulses; a scene cut keeps the last value.
    if (!sceneCut) this.fastPan += (smooth(20, 60, this.lastStats.motionPx) - this.fastPan) * 0.35;
    return this.lastStats;
  }

  /** Call whenever video or output size changes (cheap no-op otherwise). */
  resize(videoW: number, videoH: number, outW: number, outH: number) {
    if (videoW === this.vw && videoH === this.vh && outW === this.ow && outH === this.oh) return;
    if (videoW === this.vw && videoH === this.vh && this.mid) {
      // Only the window/output size changed: keep the frames' motion data, remake the output texture.
      this.freeTex(this.mid); this.mid = this.makeTex(outW, outH, this.gl.RGBA8); this.ow = outW; this.oh = outH;
      return;
    }
    this.freeSized();
    const gl = this.gl;
    this.vw = videoW; this.vh = videoH; this.ow = outW; this.oh = outH;
    const sizes: [number, number][] = [];
    let w = Math.min(480, videoW), h = Math.max(8, Math.round((w * videoH) / videoW));
    for (let l = 0; l < LEVELS; l++) { sizes.push([w, h]); w = Math.max(8, w >> 1); h = Math.max(8, h >> 1); }
    for (let s = 0; s < this.slotCount; s++) this.pyr.push(sizes.map(([a, b]) => this.makeTex(a, b, gl.R8)));
    for (let d = 0; d < 2; d++) {
      this.flow[d] = sizes.map(([a, b]) => this.makeTex(a, b, gl.RGBA16F));
      this.refined[d] = [0, 1].map(() => this.makeTex(sizes[0][0], sizes[0][1], gl.RGBA16F));
    }
    const hw = Math.ceil(videoW / 2), hh = Math.ceil(videoH / 2);
    this.hud = [this.makeTex(hw, hh, gl.R8), this.makeTex(hw, hh, gl.R8)];
    this.mid = this.makeTex(outW, outH, gl.RGBA8);
    this.hasPrevFlow = false;
  }

  /** A new stream (or engine switch): the next pair starts without last pair's motion. */
  reset() { this.hasPrevFlow = false; this.strength = 1; this.fastPan = 0; this.gtrust = 0; if (this.fence) { this.gl.deleteSync(this.fence); this.fence = null; } }

  /** Call once per NEW real game frame, right after uploading it into frameTex[slot]. */
  buildPyramid(slot: number, frameTex: WebGLTexture) {
    const levels = this.pyr[slot];
    // The stream closed (textures freed) while a last frame was still queued: nothing to build.
    if (!levels || !levels.length) return;
    const gl = this.gl, p = this.use('luma');
    for (let l = 0; l < LEVELS; l++) {
      this.bind(p, 'u_src', 0, l === 0 ? frameTex : levels[l - 1].tex);
      gl.uniform2f(this.u(p, 'u_dstTexel'), 1 / levels[l].w, 1 / levels[l].h);
      gl.uniform1i(this.u(p, 'u_isColor'), l === 0 ? 1 : 0);
      this.draw(levels[l]);
    }
  }

  /** Call once when the displayed pair (A,B) changes. */
  estimate(slotA: number, slotB: number, texA: WebGLTexture, texB: WebGLTexture, s: FramegenV2Settings) {
    if (!this.pyr[slotA]?.length || !this.pyr[slotB]?.length || !this.flow[0].length) return;
    const gl = this.gl;
    const next = 1 - this.cur;
    const useTemporal = s.temporalPredictor && this.hasPrevFlow;
    for (let dir = 0; dir < 2; dir++) {
      const curP = this.pyr[dir === 0 ? slotA : slotB];
      const refP = this.pyr[dir === 0 ? slotB : slotA];
      let p = this.use('search');
      for (let l = LEVELS - 1; l >= 0; l--) {
        const coarsest = l === LEVELS - 1;
        this.bind(p, 'u_cur', 0, curP[l].tex);
        this.bind(p, 'u_ref', 1, refP[l].tex);
        this.bind(p, 'u_coarse', 2, coarsest ? this.zero.tex : this.flow[dir][l + 1].tex);
        this.bind(p, 'u_temporal', 3, useTemporal ? this.refined[dir][this.cur].tex : this.zero.tex);
        gl.uniform2f(this.u(p, 'u_texel'), 1 / curP[l].w, 1 / curP[l].h);
        gl.uniform1i(this.u(p, 'u_coarsest'), coarsest ? 1 : 0);
        gl.uniform1i(this.u(p, 'u_range'), Math.round(s.searchRange));
        gl.uniform1i(this.u(p, 'u_half'), coarsest ? 3 : 2);
        gl.uniform1i(this.u(p, 'u_useTemporal'), useTemporal ? 1 : 0);
        gl.uniform1f(this.u(p, 'u_lambda'), 0.001);
        this.draw(this.flow[dir][l]);
      }
      p = this.use('refine');
      this.bind(p, 'u_flow', 0, this.flow[dir][0].tex);
      this.bind(p, 'u_luma', 1, curP[0].tex);
      gl.uniform2f(this.u(p, 'u_texel'), 1 / curP[0].w, 1 / curP[0].h);
      gl.uniform1i(this.u(p, 'u_enable'), s.flowSmoothing ? 1 : 0);
      this.draw(this.refined[dir][next]);
    }
    this.cur = next;
    this.hasPrevFlow = true;

    // Async stats readback of the coarsest A→B level (≈60×34 texels, no pipeline stall).
    if (s.adaptiveStrength !== false && !this.fence) {
      const c = this.flow[0][LEVELS - 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, c.fbo);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, c.w * c.h * 16, gl.STREAM_READ);
      gl.readPixels(0, 0, c.w, c.h, gl.RGBA, gl.FLOAT, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      this.statsW = c.w; this.statsH = c.h;
    } else if (s.adaptiveStrength === false) {
      this.strength = 1;
    }

    {
      const p = this.use('fade');
      this.bind(p, 'u_A', 0, texA);
      this.bind(p, 'u_B', 1, texB);
      this.draw(this.fadeTex);
      if (!this.fadeFence) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.fadePbo);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, 48, gl.STREAM_READ);
        gl.readPixels(0, 0, 4, 3, gl.RGBA, gl.UNSIGNED_BYTE, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        this.fadeFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
      }
    }

    if (s.hudAuto) {
      const p = this.use('hud');
      const dst = this.hud[1 - this.hudIdx];
      this.bind(p, 'u_prev', 0, this.hud[this.hudIdx].tex);
      this.bind(p, 'u_A', 1, texA);
      this.bind(p, 'u_B', 2, texB);
      this.bind(p, 'u_coarse', 3, this.flow[0][2].tex);
      gl.uniform2f(this.u(p, 'u_videoPx'), this.vw, this.vh);
      gl.uniform1f(this.u(p, 'u_rise'), 0.12);
      gl.uniform1f(this.u(p, 'u_fall'), 0.5);
      this.draw(dst);
      this.hudIdx = 1 - this.hudIdx;
    }
  }

  /** Render one output frame at time t ∈ [0,1] between A and B (t=0 → A, t=1 → B). */
  render(texA: WebGLTexture, texB: WebGLTexture, t: number, s: FramegenV2Settings,
         out: { fbo: WebGLFramebuffer | null; w: number; h: number; flipY: boolean }) {
    if (!this.mid || !this.refined[0].length || !this.hud.length) return;
    const gl = this.gl;
    let p = this.use('interp');
    this.bind(p, 'u_A', 0, texA);
    this.bind(p, 'u_B', 1, texB);
    this.bind(p, 'u_fwd', 2, this.refined[0][this.cur].tex);
    this.bind(p, 'u_bwd', 3, this.refined[1][this.cur].tex);
    this.bind(p, 'u_hud', 4, this.hud[this.hudIdx].tex);
    this.bind(p, 'u_fade', 5, this.fadeTex.tex);
    const f0 = this.refined[0][this.cur];
    gl.uniform2f(this.u(p, 'u_videoPx'), this.vw, this.vh);
    gl.uniform2f(this.u(p, 'u_flowTexel'), 1 / f0.w, 1 / f0.h);
    gl.uniform1f(this.u(p, 'u_t'), this.hasPrevFlow ? t : t < 0.5 ? 0 : 1);
    gl.uniform1f(this.u(p, 'u_occStrict'), s.occlusionStrictness);
    gl.uniform1f(this.u(p, 'u_ghost'), Math.max(1, s.ghostSuppression));
    gl.uniform1f(this.u(p, 'u_tieTol'), s.characterLock);
    gl.uniform1i(this.u(p, 'u_hudAuto'), s.hudAuto ? 1 : 0);
    const zones = new Float32Array(16);
    const zc = Math.min(4, s.hudZones.length);
    s.hudZones.slice(0, 4).forEach((z, i) => zones.set(z, i * 4));
    gl.uniform4fv(this.u(p, 'u_zones'), zones);
    gl.uniform1i(this.u(p, 'u_zoneCount'), zc);
    gl.uniform1i(this.u(p, 'u_uploadFlipY'), s.uploadFlipY ? 1 : 0);
    gl.uniform1i(this.u(p, 'u_debug'), s.debugView);
    gl.uniform1f(this.u(p, 'u_blur'), s.debugView ? 0 : Math.max(0, Math.min(1, s.blur)) * fastTurnBlurScale(this.fastPan));
    gl.uniform1i(this.u(p, 'u_lite'), s.lite ? 1 : 0);
    gl.uniform1f(this.u(p, 'u_pan'), smooth(4, 16, this.lastStats?.motionPx ?? 0));
    gl.uniform2f(this.u(p, 'u_gflow'), this.gflow[0], this.gflow[1]);
    gl.uniform1f(this.u(p, 'u_gtrust'), s.debugView ? 0 : this.gtrust);
    gl.uniform1f(this.u(p, 'u_strength'), s.adaptiveStrength === false ? 1 : this.strength);
    this.draw(this.mid!);

    p = this.use('cas');
    this.bind(p, 'u_src', 0, this.mid!.tex);
    this.bind(p, 'u_fwd', 1, this.refined[0][this.cur].tex);
    gl.uniform2f(this.u(p, 'u_videoPx'), this.vw, this.vh);
    gl.uniform2f(this.u(p, 'u_texel'), 1 / this.mid!.w, 1 / this.mid!.h);
    gl.uniform1f(this.u(p, 'u_sharp'), s.debugView ? 0 : s.sharpen);
    gl.uniform1f(this.u(p, 'u_bright'), s.debugView ? 0 : (s.bright ?? 0));
    gl.uniform1f(this.u(p, 'u_look'), s.debugView ? 0 : (s.look ?? 0));
    gl.uniform1i(this.u(p, 'u_flip'), out.flipY ? 1 : 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.viewport(0, 0, out.w, out.h);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose() {
    this.freeSized();
    const gl = this.gl;
    this.freeTex(this.zero);
    this.freeTex(this.fadeTex);
    if (this.fadeFence) gl.deleteSync(this.fadeFence);
    gl.deleteBuffer(this.fadePbo);
    if (this.fence) gl.deleteSync(this.fence);
    gl.deleteBuffer(this.pbo);
    Object.values(this.progs).forEach((p) => gl.deleteProgram(p));
    gl.deleteVertexArray(this.vao);
  }

  // ── helpers ──
  private program(name: string, fs: string) {
    const gl = this.gl;
    const mk = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`FramegenV2 ${name}: ${gl.getShaderInfoLog(sh)}`);
      return sh;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, mk(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`FramegenV2 ${name}: ${gl.getProgramInfoLog(p)}`);
    this.progs[name] = p;
  }
  private use(name: string) {
    const gl = this.gl, p = this.progs[name];
    gl.useProgram(p);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST);
    return p;
  }
  private u(p: WebGLProgram, n: string) {
    let m = this.locs.get(p);
    if (!m) { m = new Map(); this.locs.set(p, m); }
    if (!m.has(n)) m.set(n, this.gl.getUniformLocation(p, n));
    return m.get(n)!;
  }
  private bind(p: WebGLProgram, name: string, unit: number, tex: WebGLTexture) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.u(p, name), unit);
  }
  private draw(target: Tex) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.w, target.h);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  private makeTex(w: number, h: number, internal: number): Tex {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w, h };
  }
  private freeTex(t: Tex) { this.gl.deleteTexture(t.tex); this.gl.deleteFramebuffer(t.fbo); }
  private freeSized() {
    this.pyr.flat().forEach((t) => this.freeTex(t));
    this.flow.flat().forEach((t) => this.freeTex(t));
    this.refined.flat().forEach((t) => this.freeTex(t));
    this.hud.forEach((t) => this.freeTex(t));
    if (this.mid) this.freeTex(this.mid);
    this.pyr = []; this.flow = [[], []]; this.refined = [[], []]; this.hud = []; this.mid = null;
  }
}

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ───────────────────────────────── auto quality ─────────────────────────────────

export interface TuneLevel { searchRange: number; flowSmoothing: boolean }

/**
 * Keeps output perfectly smooth on any GPU without user tweaking. Watches for missed vsyncs:
 * >3% missed over 2 s → one step cheaper; clean for 15 s → one step better.
 */
export class AutoTuner {
  level = 0;
  /** Lowest level auto quality may use (Low-end GPU preset = 2): the level never goes below this. */
  minLevel = 0;
  private missed = 0;
  private total = 0;
  private windowStart = 0;
  private goodSince = 0;
  /** Average graphics card time per made frame in ms (GPU timer), -1 = unknown. 5.2.163: missed screen refreshes
   *  only lower the quality when the frame gen work is really heavy for the card. An AMD RX 7900 XT log at 240 Hz
   *  dropped to the lowest quality (L3) in the first 10 s and stayed there, while the card used only ~1 ms per frame:
   *  the misses came from the browser, not the card, and the smaller motion search caused smearing and double images. */
  gpuMs = -1;
  constructor(public levels: TuneLevel[] = [
    { searchRange: 10, flowSmoothing: true },
    { searchRange: 8, flowSmoothing: true },
    { searchRange: 7, flowSmoothing: true },
    { searchRange: 6, flowSmoothing: false },
  ]) {}

  /** Call every animation frame. Returns true when the level changed. */
  onFrame(now: number, deltaMs: number, vsyncMs: number): boolean {
    if (!this.windowStart) { this.windowStart = now; this.goodSince = now; }
    const floor = Math.min(this.minLevel, this.levels.length - 1);
    if (this.level < floor) { this.level = floor; this.goodSince = now; return true; }
    if (document.hidden || deltaMs > 250) { this.windowStart = now; this.missed = this.total = 0; return false; }
    this.total++;
    if (deltaMs > vsyncMs * 1.5) this.missed++;
    if (now - this.windowStart < 2000) return false;
    const rate = this.total ? this.missed / this.total : 0;
    this.windowStart = now; this.missed = 0; this.total = 0;
    if (this.gpuMs >= 0) {
      // Card time known: heavy (over 60% of the frame time) = one step cheaper; light (under 35%) for 5 s = one
      // step better, whatever the browser's own missed refreshes are (they don't get better with a cheaper search).
      if (this.gpuMs > vsyncMs * 0.6 && rate > 0.03 && this.level < this.levels.length - 1) { this.level++; this.goodSince = now; return true; }
      if (this.gpuMs > vsyncMs * 0.35) { this.goodSince = now; return false; }
      if (now - this.goodSince > 5000 && this.level > floor) { this.level--; this.goodSince = now; return true; }
      return false;
    }
    if (rate > 0.03 && this.level < this.levels.length - 1) { this.level++; this.goodSince = now; return true; }
    if (rate > 0.005) { this.goodSince = now; return false; }
    if (now - this.goodSince > 15000 && this.level > floor) { this.level--; this.goodSince = now; return true; }
    return false;
  }

  apply(s: FramegenV2Settings): FramegenV2Settings {
    return { ...s, ...this.levels[this.level] };
  }
}

// ───────────────────────────────── pacing ─────────────────────────────────

/** Unwraps the 32-bit 90 kHz RTP clock from requestVideoFrameCallback metadata into seconds. */
export class RtpClock {
  private last = -1;
  private wraps = 0;
  toSeconds(rtp: number) {
    if (this.last >= 0 && rtp < this.last && this.last - rtp > 2 ** 31) this.wraps++;
    this.last = rtp;
    return (rtp + this.wraps * 2 ** 32) / 90000;
  }
}

/**
 * Vsync-locked pacing. Each display refresh gets the frame for its own exact moment in game time,
 * so 30 fps → 165 Hz (5.5x) is perfectly even. Latency = one game frame + jitterBufferMs
 * (interpolation can never be lower than one game frame).
 */
export class DisplayPacer {
  private frames: { slot: number; ms: number; id: number; cut: boolean }[] = [];
  private nextId = 1;
  private offset: number | null = null;
  /** 5.2.169: arrival offsets of the last 3 s, so a lasting delay change is absorbed in seconds, not half a minute. */
  private recent: { at: number; off: number }[] = [];
  private lastTarget = -Infinity;
  private vsync = 1000 / 60;
  private lastRaf = 0;
  private deltas: number[] = [];
  /** Smoothest ≈ 10, Balanced ≈ 6, Lowest delay ≈ 2. */
  jitterBufferMs = 6;
  /** How late each real frame arrived compared with the fastest one (ms, newest 90). */
  private lateness: number[] = [];
  private autoMs = 0;
  /** How far the measured lateness may raise the buffer above jitterBufferMs. 5.2.168: Smoothest covers the
   *  real 90th-percentile lateness (leaq's log: p50 18 ms, p95 ~50 ms) instead of stopping at +12 ms, where the
   *  newest real frame ran out 170-220 times every 10 s. Lowest delay alone keeps +12. */
  autoExtraMs = 12;
  autoPct = 0.95;
  /** 5.2.175: the buffer also covers game frames that come later than usual (a 50 ms gap where 33 is normal), not only
   *  network lateness. leaq's 5.2.174 logs: buffer ~13 ms (= p90 lateness) but the newest real frame still ran out
   *  ~6 times a second ("waited for the Xbox" 60-82x per 10 s); each one holds the picture for a moment, then jumps
   *  (micro stutter). need = lateness + how much longer than usual the gap before this frame was. */
  coverGaps = false;
  private needs: number[] = [];
  private needMs = 0;
  /** Buffer in use, moved toward its goal by at most 10 ms per second, so a change never shows as a jump or a pause. */
  private bufNow = -1;
  private bufAt = 0;
  /** Times a made frame was due but the next real frame had not arrived yet (the picture really waited for the Xbox).
   *  5.2.199: before, this also counted every time the newest real frame was merely reached, even when the next one
   *  arrived before the next made frame was due; leaq's 15 Dec logs read 120-215 per 10 s where about 20 were real.
   *  Uncapped measures it exactly when the late frame becomes usable (push); Capped when a screen refresh asks (sample). */
  starved = 0;
  private starving = false;
  private waitNow = 0;
  private heldMs = 0;
  private heldMax = 0;
  private waitsTaken = 0;
  /** Real waits since the last call: how many, their total length and the longest one (ms). For the log. */
  takeWaits() { const w = { n: this.starved - this.waitsTaken, ms: this.heldMs, max: this.heldMax }; this.waitsTaken = this.starved; this.heldMs = 0; this.heldMax = 0; return w; }
  private held(ms: number) { this.heldMs += ms; if (ms > this.heldMax) this.heldMax = ms; }
  /** 5.2.199, Uncapped: the game's frame time, from the last 32 game frames instead of the 3-5 in the queue. With uneven game frames
   *  (33 and 50 ms mixed: action, driving, under 30 FPS) the old value jumped between 33 and 50 ms several times a
   *  second, and every jump moved the whole picture clock by 17 ms: a hold or a skip each time (replay test at a
   *  25 FPS game, 8x: 170 of 240 frames made, about 10 holds over 12 ms a second). It now changes only when the game's
   *  rate really changes; single late or early game frames are covered by the buffer (coverGaps) instead. */
  steadyFrameTime = false; // set in Uncapped only: Capped (leaq's approved 4x setup) keeps the old frame time, unchanged
  private gapHist: number[] = [];
  private frameNow = 0;
  private frameVotes = 0;
  private noteGap(gap: number) {
    const h = this.gapHist; h.push(gap); if (h.length > 32) h.shift();
    const s = [...h].sort((a, b) => a - b), med = Math.min(100, Math.max(8, s[s.length >> 1]));
    // Start of a stream: follow the frames seen so far.
    if (this.frameNow <= 0 || h.length < 6) { this.frameNow = med; this.frameVotes = 0; return; }
    // Six game frames in a row at one other rate: the game changed its frame rate (30 <-> 60, or a steady 20). Switch at once.
    const l = h.slice(-6), lo = Math.min(...l), hi = Math.max(...l);
    if (hi - lo <= 4 && Math.abs((lo + hi) / 2 - this.frameNow) > 4) { this.frameNow = Math.min(100, Math.max(8, (lo + hi) / 2)); this.frameVotes = 0; return; }
    // Mixed frame times: switch only when most of the last 32 frames, for 8 frames in a row, say so.
    if (Math.abs(med - this.frameNow) <= 4) { this.frameVotes = 0; return; }
    if (++this.frameVotes >= 8) { this.frameNow = med; this.frameVotes = 0; }
  }
  /** Buffer actually used: the chosen one, raised to cover how late frames really arrive (at most 12 ms more).
   *  5.2.156 log: with a 4 ms buffer, 5x capped made ~120 a second instead of 150 and 3x ~84 instead of 90,
   *  because frames arriving a few ms late used up the newest frame and the next steps were skipped. */
  private get bufferGoal() { return Math.max(this.jitterBufferMs, Math.min(this.jitterBufferMs + this.autoExtraMs, this.coverGaps ? Math.max(this.autoMs, this.needMs) : this.autoMs)); }
  get bufferMs() { return this.bufNow >= 0 ? this.bufNow : this.bufferGoal; }
  private stepBuffer(now: number) {
    const goal = this.bufferGoal;
    if (this.bufNow < 0 || !this.bufAt) this.bufNow = goal;
    else { const dt = Math.min(100, Math.max(0, now - this.bufAt)), m = dt * 0.01; this.bufNow += Math.max(-m, Math.min(m, goal - this.bufNow)); }
    this.bufAt = now;
  }
  /** How late real frames arrive compared with the fastest one (for the log). */
  get lateText() {
    const s = [...this.lateness].sort((a, b) => a - b);
    const at = (f: number) => s.length ? s[Math.min(s.length - 1, Math.floor(s.length * f))].toFixed(1) : "-";
    const n = [...this.needs].sort((a, b) => a - b), nAt = (f: number) => n.length ? n[Math.min(n.length - 1, Math.floor(n.length * f))].toFixed(1) : "-";
    return `late p50 ${at(0.5)} p95 ${at(0.95)} max ${at(1)} ms, late + uneven game frames p50 ${nAt(0.5)} p95 ${nAt(0.95)} ms${this.coverGaps ? " (covered)" : ""}`;
  }
  /** 0 = every refresh gets a unique frame; 2..8 = cap generated frames per real frame; 1 = real frames only. */
  multiplierCap = 0;
  /** Uncapped mode (screen sync off): there is no refresh to wait for, so use this frame time instead (0 = measure). */
  fixedVsyncMs = 0;

  reset() { this.frames = []; this.offset = null; this.recent = []; this.lastTarget = -Infinity; }

  constructor(private slotCount = 4) {}

  /** A slot not referenced by any queued frame — upload the next real frame here. */
  freeSlot(): number {
    for (let s = 0; s < this.slotCount; s++) if (!this.frames.some((f) => f.slot === s)) return s;
    return this.frames[0].slot;
  }

  /** readyMs: when the frame is usable (uploaded), if later than its arrival. Only used to measure real waits. */
  push(slot: number, mediaSec: number, arrivalMs: number, cut = false, readyMs = arrivalMs) {
    const ms = mediaSec * 1000;
    const off = arrivalMs - ms;
    // Track the fastest arrival; relax slowly upward so a lasting network delay change is absorbed.
    this.recent.push({ at: arrivalMs, off });
    while (this.recent.length && arrivalMs - this.recent[0].at > 3000) this.recent.shift();
    let floor = off;
    for (const r of this.recent) if (r.off < floor) floor = r.off;
    // Faster path: take it at once. Slower path: follow at 0.7 ms per frame (about 20 ms per second), no jump.
    this.offset = this.offset === null ? off : floor < this.offset ? floor : Math.min(floor, this.offset + 0.7);
    // 5.2.168: frames held up by a freeze (over 150 ms late) are left out, so one freeze doesn't raise the delay for
    // the next few seconds.
    const late = off - this.offset;
    if (late <= 150) { this.lateness.push(late); if (this.lateness.length > 90) this.lateness.shift(); }
    if (this.lateness.length >= 30) { const s = [...this.lateness].sort((a, b) => a - b); this.autoMs = s[Math.min(s.length - 1, Math.floor(s.length * this.autoPct))] + 1; }
    const last = this.frames[this.frames.length - 1];
    if (last && ms - last.ms > 0 && ms - last.ms <= 250) this.noteGap(ms - last.ms);
    if (last && late <= 150 && ms - last.ms > 0 && ms - last.ms <= 250) {
      this.needs.push(Math.max(0, late) + Math.max(0, ms - last.ms - this.frameMs)); if (this.needs.length > 90) this.needs.shift();
      if (this.needs.length >= 30) { const s = [...this.needs].sort((a, b) => a - b); this.needMs = s[Math.min(s.length - 1, Math.floor(s.length * this.autoPct))] + 1; }
    }
    // Uncapped: was the first made frame past the newest real frame already due when this frame became usable?
    if (last && this.fixedVsyncMs && ms - last.ms > 0 && ms - last.ms <= 250) {
      const cap = this.multiplierCap, gap = ms - last.ms;
      const over = readyMs + this.fixedVsyncMs - this.offset - this.frameMs - this.bufferMs - last.ms - (cap >= 2 ? gap / cap : cap === 1 ? gap : this.fixedVsyncMs);
      if (over > 0) { this.starved++; this.held(over); }
    }
    if (last && ms - last.ms > 250) { this.frames = []; this.lastTarget = -Infinity; } // stall/scene jump: restart cleanly
    this.frames.push({ slot, ms, id: this.nextId++, cut });
    while (this.frames.length > this.slotCount - 1) this.frames.shift();
  }

  /** Call at the top of each requestAnimationFrame. */
  onRaf(now: number) {
    if (this.lastRaf) {
      const d = now - this.lastRaf;
      if (d > 3 && d < 40) {
        this.deltas.push(d);
        if (this.deltas.length > 30) this.deltas.shift();
        const sorted = [...this.deltas].sort((a, b) => a - b);
        this.vsync = sorted[sorted.length >> 1];
      }
    }
    this.lastRaf = now;
  }

  get refreshHz() { return 1000 / (this.fixedVsyncMs || this.vsync); }

  private get frameMs() {
    if (this.steadyFrameTime) return this.frameNow > 0 ? this.frameNow : 1000 / 30;
    const f = this.frames;
    if (f.length < 2) return 1000 / 30;
    const d: number[] = [];
    for (let i = 1; i < f.length; i++) d.push(f[i].ms - f[i - 1].ms);
    d.sort((a, b) => a - b);
    return Math.min(100, Math.max(8, d[d.length >> 1]));
  }

  /** Uncapped mode: ms until sample() moves to its next step (with multiplierCap 2..8). The frame loop wakes
   *  exactly then, so it makes every step once, evenly. A loop on its own fixed timer drifts against the
   *  game's frames and doubles or drops steps (5.2.154 log: 2x made 52 a second, 8x made ~170, not 60 / 240). */
  msToNextStep(now: number): number {
    const f = this.frames, M = this.multiplierCap;
    if (f.length < 2 || this.offset === null || M < 2) return 2;
    const vs = this.fixedVsyncMs || this.vsync;
    this.stepBuffer(now);
    const target = now + vs - this.offset - this.frameMs - this.bufferMs;
    for (let i = f.length - 2; i >= 0; i--) {
      if (target >= f[i].ms || i === 0) {
        const A = f[i], B = f[i + 1], span = Math.max(1, B.ms - A.ms);
        const raw = (target - A.ms) / span;
        if (raw >= 1) return 2; // at the newest real frame: wait for the next one to arrive
        const next = (Math.floor(Math.max(0, raw) * M + 1e-6) + 1) / M;
        return Math.max(0, A.ms + next * span - target);
      }
    }
    return 2;
  }

  /** Which pair to show at the next vblank, and t. Same a/b ⇒ just show a. key changes with every new pair
   *  (slots are reused, ids are not); cut = B starts a new scene (show the real frames only). */
  sample(now: number): { a: number; b: number; t: number; key: string; cut: boolean; latencyMs: number; aMs: number; bMs: number } | null {
    const f = this.frames;
    if (!f.length || this.offset === null) return null;
    const vs = this.fixedVsyncMs || this.vsync;
    this.stepBuffer(now);
    // 5.2.200: Uncapped with frame generation off shows each real frame after the buffer alone (its step is one game
    // frame, which cancels the game-frame wait below), but this estimate still added both: it said about 76 ms where
    // a replay test measured 15-20 ms. Only the number shown changes; the pacing is the same.
    const latencyMs = this.multiplierCap === 1 && this.fixedVsyncMs ? Math.max(0, this.frameMs - vs) + this.bufferMs : vs + this.frameMs + this.bufferMs;
    if (f.length === 1) return { a: f[0].slot, b: f[0].slot, t: 0, key: `${f[0].id}`, cut: false, latencyMs, aMs: f[0].ms, bMs: f[0].ms };
    const display = now + vs;
    let target = display - this.offset - this.frameMs - this.bufferMs;
    // Never step back in time by a small amount (a clock correction would replay a step).
    if (target < this.lastTarget && this.lastTarget - target < 50) target = this.lastTarget;
    this.lastTarget = target;
    // Capped: a real wait = this refresh's frame (one step past the newest real frame) is due and that frame is not here yet.
    if (!this.fixedVsyncMs) {
      const cap = this.multiplierCap, overMs = target - f[f.length - 1].ms - (cap >= 2 ? this.frameMs / cap : cap === 1 ? this.frameMs : 0);
      if (overMs > 0) { if (!this.starving) { this.starved++; this.starving = true; } this.waitNow = overMs; }
      else if (this.starving) { this.starving = false; this.held(this.waitNow); this.waitNow = 0; }
    }
    for (let i = f.length - 2; i >= 0; i--) {
      if (target >= f[i].ms || i === 0) {
        const A = f[i], B = f[i + 1];
        let t = Math.min(1, Math.max(0, (target - A.ms) / Math.max(1, B.ms - A.ms)));
        if (this.multiplierCap >= 2) t = Math.floor(t * this.multiplierCap) / this.multiplierCap;
        else if (this.multiplierCap === 1 || B.cut) t = t >= 0.9999 ? 1 : 0;
        return { a: A.slot, b: B.slot, t, key: `${A.id}:${B.id}`, cut: B.cut, latencyMs, aMs: A.ms, bMs: B.ms };
      }
    }
    return null;
  }
}
