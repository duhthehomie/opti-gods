// 5.2.201 (log only): finds where a short pause in the picture comes from. Nothing here changes what is shown.
// leaq's 15 Dec Xbox logs (5.2.199, Uncapped 8x): in every 10 s one game frame became usable about 100 ms late, and
// the lines the log had could not tell whether packets stopped coming, a frame was held inside WebRTC, the decoder
// paused or the page paused. When no video frame has come for 45 ms (they normally come every 17 ms), WebRTC's
// counters are read while the gap is still open and again once video is back. Chromium reuses one reading for
// 50 ms, so the readings are 55 ms apart.

/** WebRTC's counters at one moment. NaN = this browser does not report the value. */
export type RtcRead = {
  ts: number;
  vPk: number; vKb: number; vAge: number;
  aPk: number; aAge: number;
  got: number; out: number; dec: number; drop: number; key: number; nack: number; rtx: number; asm: number;
  /** Key frame requests the browser sent by itself (5.2.202, used by gta6-stall-guard.ts). */
  pli: number;
};
/** into: ms after the gap began (negative: before it). over: video was back when the reading was asked for. */
export type GapRead = { into: number; over: boolean; r: RtcRead };
export type GapIo = { stats: () => Promise<RtcRead | null>; now: () => number; later: (f: () => void, ms: number) => void; log: (s: string) => void; alive: () => boolean };

const num = (y: unknown) => (typeof y === "number" && Number.isFinite(y) ? y : NaN);

/** Picks the counters out of one getStats() report; null when it has no video stream. */
export function readRtc(report: { forEach(f: (x: any) => void): void }): RtcRead | null {
  let v: any = null, a: any = null;
  report.forEach((x: any) => { if (x && x.type === "inbound-rtp") { if (x.kind === "video") v = x; else if (x.kind === "audio") a = x; } });
  if (!v) return null;
  // Age of the newest packet when the reading was taken.
  const age = (x: any) => (x ? num(x.timestamp) - num(x.lastPacketReceivedTimestamp) : NaN);
  return {
    ts: num(v.timestamp), vPk: num(v.packetsReceived), vKb: num(v.bytesReceived) / 1000, vAge: age(v),
    aPk: num(a?.packetsReceived), aAge: age(a),
    got: num(v.framesReceived), out: num(v.jitterBufferEmittedCount), dec: num(v.framesDecoded), drop: num(v.framesDropped),
    key: num(v.keyFramesDecoded), nack: num(v.nackCount), rtx: num(v.retransmittedPacketsReceived), asm: num(v.totalAssemblyTime) * 1000,
    pli: num(v.pliCount),
  };
}

const plus = (a: number, b: number, digits = 0) => { const d = b - a; return Number.isFinite(d) ? `${d >= 0 ? "+" : ""}${d.toFixed(digits)}` : "?"; };

/** One log line for a gap. sinceLogMs: how long after the last 10 s lines it began; lenMs: its length (0 = not over yet). */
export function gapLine(sinceLogMs: number, lenMs: number, reads: GapRead[]): string {
  // Packet ages are shown as reported when they look right (the newest packet is at most a few ms old in one of the
  // readings); if the two stats clocks disagree, they are shown against the freshest reading of this gap.
  const ref = (k: "vAge" | "aAge") => { let m = Infinity; for (const x of reads) if (Number.isFinite(x.r[k]) && x.r[k] < m) m = x.r[k]; return m >= 0 && m < 100 ? 0 : m; };
  const vRef = ref("vAge"), aRef = ref("aAge");
  const old = (v: number, b: number) => (Number.isFinite(v) && Number.isFinite(b) ? `${Math.round(v - b)} ms old` : "age not reported");
  const parts: string[] = [];
  reads.forEach((c, i) => {
    if (c.into < 0) return; // the reading from before the gap is only compared against
    const p = i > 0 ? reads[i - 1] : null;
    let s = `[${Math.round(c.into)} ms in${c.over ? ", video back" : ""}] newest video packet ${old(c.r.vAge, vRef)}, newest sound packet ${old(c.r.aAge, aRef)}`;
    if (p) s += `; since ${p.into < 0 ? `${Math.round(-p.into)} ms before the gap` : "the reading before"}: video packets ${plus(p.r.vPk, c.r.vPk)} (${plus(p.r.vKb, c.r.vKb)} kB), sound packets ${plus(p.r.aPk, c.r.aPk)}, frames complete ${plus(p.r.got, c.r.got)}, to the decoder ${plus(p.r.out, c.r.out)}, decoded ${plus(p.r.dec, c.r.dec)}, dropped ${plus(p.r.drop, c.r.drop)}, key frames ${plus(p.r.key, c.r.key)}, resends asked ${plus(p.r.nack, c.r.nack)}, resent packets ${plus(p.r.rtx, c.r.rtx)}, frame assembly ${plus(p.r.asm, c.r.asm, 1)} ms`;
    parts.push(s);
  });
  const last = reads[reads.length - 1];
  const len = lenMs > 0 ? `${Math.round(lenMs)} ms` : `over ${Math.round(last ? Math.max(0, last.into) : 0)} ms (still none)`;
  const when = Number.isFinite(sinceLogMs) ? `starting ${(sinceLogMs / 1000).toFixed(1)} s after the last 10 s lines` : "before the first 10 s lines";
  return `gap check: no video frame for ${len}, ${when}. ${parts.join(". ")}`;
}

export class GapProbe {
  private baseR: RtcRead | null = null;
  private baseAt = 0;
  private busy = false;
  private lastAt = -1e9;
  private start = 0;
  private len = 0;
  private since = 0;
  private reads: GapRead[] = [];
  constructor(private io: GapIo) {}

  /** The once-a-second reading the player already takes: what the counters were before the next gap. */
  setBase(r: RtcRead | null, at: number) {
    if (!r) return;
    this.baseR = r; this.baseAt = at;
    if (this.busy) this.add(r, at, this.len > 0);
  }

  /** Called on every frame-clock tick and page draw. Starts a check when no video frame has come for 45 ms;
   *  at most one check every 2.5 s, so a bad stretch cannot fill the log. */
  poll(now: number, lastArrive: number, lastLogAt: number) {
    if (this.busy || lastArrive <= 0 || now - lastArrive < 45 || now - lastArrive > 2000 || now - this.lastAt < 2500) return;
    try {
      if (!this.io.alive()) return;
      this.busy = true; this.lastAt = now; this.start = lastArrive; this.len = 0;
      this.since = lastLogAt > 0 ? lastArrive - lastLogAt : NaN;
      this.reads = this.baseR && lastArrive - this.baseAt < 3000 ? [{ into: this.baseAt - lastArrive, over: false, r: this.baseR }] : [];
      this.step();
    } catch { this.busy = false; }
  }

  /** A video frame arrived. */
  arrived(now: number) { if (this.busy && !this.len) this.len = now - this.start; }

  private add(r: RtcRead, at: number, over: boolean) {
    const last = this.reads[this.reads.length - 1];
    if (last && last.r.ts === r.ts) return; // the same reading again (Chromium reuses one for 50 ms)
    this.reads.push({ into: at - this.start, over, r });
  }

  private step() {
    const over = this.len > 0, at = this.io.now();
    this.io.stats().then((r) => {
      if (r) this.add(r, at, over);
      if (over || at - this.start > 400 || !this.io.alive()) this.finish();
      else this.io.later(() => this.step(), 55);
    }).catch(() => this.finish());
  }

  private finish() {
    if (!this.busy) return;
    this.busy = false;
    try { if (this.reads.some((x) => x.into >= 0)) this.io.log(gapLine(this.since, this.len, this.reads)); } catch { /* log only */ }
  }
}
