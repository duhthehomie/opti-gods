/** 5.2.204 (log only): how evenly the pictures the page draws move in game time.
 *
 *  Every page draw leaves one picture on the canvas, made for one moment of game time. If the game runs at its own speed,
 *  that moment should move forward as fast as the clock does: speed 1.00. A picture shown twice reads 0, one that jumps
 *  ahead reads 2 or more. This measures what the app itself puts on the canvas, before Windows, the graphics driver or a
 *  screen recorder touch it, so a bounce seen in a recording can be sorted into "the app's pictures move unevenly" or
 *  "they move evenly here and something after the app makes them uneven". It changes nothing on screen. */
export class MotionEvenness {
  private t = 0;
  private p = 0;
  private has = false;
  private speed: number[] = [];
  private gap: number[] = [];
  private same = 0;
  private back = 0;

  /** One page draw: wallMs = its time, gameMs = the game time of the picture now on the canvas. */
  note(wallMs: number, gameMs: number) {
    if (this.has) {
      const dt = wallMs - this.t, dp = gameMs - this.p;
      // Pauses, resets and stream restarts are not "uneven": only draws close together, with a sane step.
      if (dt > 1 && dt < 60 && dp > -80 && dp < 160) {
        if (this.speed.length < 4000) { this.speed.push(dp / dt); this.gap.push(dt); }
        if (dp === 0) this.same++; else if (dp < 0) this.back++;
      }
    }
    this.t = wallMs; this.p = gameMs; this.has = true;
  }

  /** The text for the 10 s log line; starts a new window. */
  take(): string {
    const n = this.speed.length;
    if (n < 20) { this.clear(); return "-"; }
    const s = this.speed.slice().sort((a, b) => a - b), g = this.gap.slice().sort((a, b) => a - b);
    const q = (a: number[], f: number) => a[Math.min(a.length - 1, Math.floor(a.length * f))];
    let off = 0; for (const v of s) if (v < 0.5 || v > 1.5) off++;
    const txt = `${n} page draws (${(1000 / q(g, 0.5)).toFixed(0)}/s, gap p50 ${q(g, 0.5).toFixed(1)} p95 ${q(g, 0.95).toFixed(1)} ms), same picture again ${Math.round(100 * this.same / n)}%, `
      + `speed of the picture (1.00 = even) p5 ${q(s, 0.05).toFixed(2)} p50 ${q(s, 0.5).toFixed(2)} p95 ${q(s, 0.95).toFixed(2)}, `
      + `${Math.round(100 * off / n)}% of draws off by more than half, ${this.back} stepped back`;
    this.clear();
    return txt;
  }

  private clear() { this.speed.length = 0; this.gap.length = 0; this.same = 0; this.back = 0; }
}
