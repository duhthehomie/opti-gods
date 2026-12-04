/**
 * Small FPS counter drawn into the player's own WebGL picture (top middle).
 *
 * Uncapped fullscreen (5.2.166): Windows only lets the picture tear (and show frames above the screen's
 * refresh rate) when nothing on the page is drawn on top of it. The normal HTML counter sits on top of the
 * picture, so in that mode the counter is drawn into the picture itself instead.
 *
 * Uses its own program, vertex array and texture on the shared WebGL2 context and leaves blending, the vertex
 * array, program and texture unbound afterwards (frame gen v2 sets its own state on every draw).
 */
export type HudPart = { text: string; color: string };

const VS = `#version 300 es
uniform vec4 uRect;
out vec2 vUv;
void main() {
  vec2 p = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vUv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(mix(uRect.xy, uRect.zw, p), 0.0, 1.0);
}`;
const FS = `#version 300 es
precision mediump float;
uniform sampler2D uTex;
in vec2 vUv;
out vec4 o;
void main() { o = texture(uTex, vUv); }`;

export class GlHud {
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private tex: WebGLTexture;
  private uRect: WebGLUniformLocation | null;
  private uTex: WebGLUniformLocation | null;
  private c2 = document.createElement("canvas");
  private key = "";
  private w = 0;
  private h = 0;

  constructor(private gl: WebGL2RenderingContext) {
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`HUD shader: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`HUD program: ${gl.getProgramInfoLog(p)}`);
    this.prog = p;
    this.uRect = gl.getUniformLocation(p, "uRect");
    this.uTex = gl.getUniformLocation(p, "uTex");
    this.vao = gl.createVertexArray()!;
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Redraws the counter's texture only when the text or size changes. scale = picture pixels per CSS pixel. */
  setText(parts: HudPart[], scale: number) {
    const key = parts.map(p => p.color + p.text).join("|") + "@" + scale.toFixed(2);
    if (key === this.key) return;
    this.key = key;
    const ctx = this.c2.getContext("2d");
    if (!ctx) return;
    const px = Math.max(8, Math.round(10 * scale)), pad = Math.round(4 * scale);
    const font = `bold ${px}px Consolas, monospace`;
    ctx.font = font;
    const tw = Math.ceil(parts.reduce((a, p) => a + ctx.measureText(p.text).width, 0));
    this.w = tw + pad * 2; this.h = Math.round(px * 1.35) + Math.round(2 * scale);
    this.c2.width = this.w; this.c2.height = this.h;
    ctx.font = font; ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(29,0,46,0.6)"; ctx.fillRect(0, 0, this.w, this.h);
    ctx.strokeStyle = "rgba(255,80,160,0.4)"; ctx.lineWidth = Math.max(1, Math.round(scale)); ctx.strokeRect(0.5, 0.5, this.w - 1, this.h - 1);
    let x = pad;
    for (const p of parts) { ctx.fillStyle = p.color; ctx.fillText(p.text, x, this.h / 2); x += ctx.measureText(p.text).width; }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.c2);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Draws the counter top middle of the default framebuffer (outW x outH pixels). */
  draw(outW: number, outH: number, topGap: number) {
    if (!this.w || !outW || !outH) return;
    const gl = this.gl;
    const x0 = Math.round((outW - this.w) / 2), y1 = outH - topGap, y0 = y1 - this.h;
    const nx = (x: number) => (x / outW) * 2 - 1, ny = (y: number) => (y / outH) * 2 - 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(this.uTex, 0);
    gl.uniform4f(this.uRect, nx(x0), ny(y0), nx(x0 + this.w), ny(y1));
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
    gl.useProgram(null);
  }
}
