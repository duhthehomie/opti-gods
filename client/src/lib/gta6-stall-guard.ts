// 5.2.202: ends a "stuck stream" freeze early.
// leaq's 16 Dec Xbox logs (5.2.201, 165 Hz, Uncapped 8x) have four freezes of 3.07 s each. The gap check of 5.2.201
// showed what happened inside them: video packets kept arriving at full speed (about 2000 a second) and sound kept
// playing, nothing was lost and no resend was asked, but WebRTC completed and decoded 0 frames. Each freeze ended
// only when Chromium's own fixed 3 s wait ran out: it then asked the Xbox for a key frame (pli +1) and the picture
// was back about 70 ms later. Why WebRTC stops building frames is not proven (the four freezes were whole multiples
// of 65536 packets apart, the size of the RTP packet counter; the same 3.07 s freeze is in logs back to 4 Dec).
//
// What this does: once no frame has reached the page for 200 ms, WebRTC's counters are read every 60 ms (Chromium
// reuses one reading for 50 ms). When video data is flowing at stream speed and no frame was completed or decoded
// between two readings, the Xbox is asked for a fresh full picture over the control channel right away.
//
// The request has two forms (the protocol's ifrRequested flag) and no log so far shows which one makes the Xbox
// send a key frame (logs before 5.2.201 did not count key frames). So the forms take turns: true first, false
// 200 ms later if the picture is still missing, then once more each. Every request and the moment the picture
// came back are logged, so the next log shows which form works. If none does, Chromium's own request at 3 s still
// ends the freeze as before.
//
// Limits (requests every 1-2 s once came right before the Xbox dropped from 1080p to 720p): at most 4 requests per
// freeze, a new freeze is only answered after the spacing the caller gives (5 s, 15 s on a busy network), and at
// most 8 requests a minute in total.
import type { RtcRead } from "./gta6-gap-probe";

export type StallIo = {
  stats: () => Promise<RtcRead | null>;
  now: () => number;
  later: (f: () => void, ms: number) => void;
  log: (s: string) => void;
  alive: () => boolean;
  /** Sends one request for a fresh full picture (ifr = the protocol's ifrRequested flag). False: it could not be sent. */
  ask: (ifr: boolean) => boolean;
};

/** No frame for this long before the counters are read. The steady 10 s hole of the 16 Dec logs lasts 120-160 ms. */
export const STALL_START_MS = 200;
const READ_MS = 60;
/** How long to wait for the picture after request 1, 2 and 3 before the next one (a key frame came ~70 ms after Chromium asked). */
const WAITS = [200, 600, 200];
const MAX_ASKS = 4;
const MAX_PER_MINUTE = 8;
/** Chromium asks by itself at 3000 ms. */
const GIVE_UP_MS = 2700;

const d = (a: number, b: number) => (Number.isFinite(b - a) ? `${b - a >= 0 ? "+" : ""}${Math.round(b - a)}` : "?");

export class StallGuard {
  private busy = false;
  private start = 0;
  private back = 0;
  private stuck = false;
  private prev: RtcRead | null = null;
  private first: RtcRead | null = null;
  private asks: { at: number; ifr: boolean }[] = [];
  private nextAskAt = 0;
  private spacing = 5000;
  private held = false;
  private handled = -1;
  private lastSeqAt = -1e9;
  private recent: number[] = [];
  constructor(private io: StallIo) {}

  /** Called on every frame-clock tick and page draw. spacingMs: shortest time between two answered freezes. */
  poll(now: number, lastArrive: number, spacingMs: number) {
    if (this.busy || lastArrive <= 0 || lastArrive === this.handled) return;
    const gap = now - lastArrive;
    if (gap < STALL_START_MS || gap > GIVE_UP_MS) return;
    try {
      if (!this.io.alive()) return;
      this.busy = true; this.start = lastArrive; this.back = 0; this.stuck = false; this.prev = null; this.first = null;
      this.asks = []; this.nextAskAt = 0; this.held = false; this.spacing = spacingMs;
      this.step();
    } catch { this.busy = false; }
  }

  /** A video frame reached the page. */
  arrived(now: number) { if (this.busy && !this.back) this.back = now; }

  /** True when the gap that began at this time had video data flowing while no frame was completed. */
  wasStuck(gapStart: number) { return this.stuck && this.start === gapStart; }

  private step() {
    const at = this.io.now();
    if (this.back || at - this.start > GIVE_UP_MS || !this.io.alive()) { this.finish(); return; }
    this.io.stats().then((r) => {
      if (this.back) { this.finish(); return; }
      if (r) this.judge(r);
      this.io.later(() => this.step(), READ_MS);
    }).catch(() => this.finish());
  }

  private judge(r: RtcRead) {
    const p = this.prev;
    if (p && p.ts === r.ts) return; // the same reading again
    this.prev = r;
    if (!this.first) this.first = r;
    if (!p) return;
    const dt = r.ts - p.ts;
    if (!(dt >= 30)) return;
    const pk = r.vPk - p.vPk, kb = r.vKb - p.vKb, made = r.got - p.got, dec = r.dec - p.dec;
    // Flowing at stream speed: 300 packets and 150 kB a second or more (leaq's stream runs at about 2000 of each).
    const flowing = (pk * 1000) / dt >= 300 && (kb * 1000) / dt >= 150;
    // "Frames complete" is missing in some browsers; "decoded" must be there.
    const none = Number.isFinite(dec) && dec <= 0 && (!Number.isFinite(made) || made <= 0);
    if (!flowing || !none) return;
    this.stuck = true;
    const now = this.io.now(), n = this.asks.length + 1;
    if (n > MAX_ASKS) return;
    const why = n === 1 && now - this.lastSeqAt < this.spacing ? `the last freeze was answered ${((now - this.lastSeqAt) / 1000).toFixed(1)} s ago` : "";
    this.recent = this.recent.filter((t) => now - t < 60000);
    const full = this.recent.length >= MAX_PER_MINUTE ? `${MAX_PER_MINUTE} requests were already sent in the last minute` : "";
    const seen = `video data kept arriving (${d(p.vPk, r.vPk)} packets, ${d(p.vKb, r.vKb)} kB in ${Math.round(dt)} ms) but no frame was completed or decoded`;
    if (why || full) {
      if (!this.held) { this.held = true; this.io.log(`stuck stream: no picture for ${Math.round(now - this.start)} ms, ${seen}. No request sent: ${why || full}`); }
      return;
    }
    if (n > 1 && now < this.nextAskAt) return;
    const ifr = n % 2 === 1;
    let sent = false;
    try { sent = this.io.ask(ifr); } catch { sent = false; }
    if (!sent) {
      if (!this.held) { this.held = true; this.io.log(`stuck stream: no picture for ${Math.round(now - this.start)} ms, ${seen}. The request for a fresh picture could not be sent (control channel not ready)`); }
      return;
    }
    this.asks.push({ at: now, ifr }); this.recent.push(now); this.nextAskAt = now + (WAITS[n - 1] ?? 200);
    this.io.log(n === 1
      ? `stuck stream: no picture for ${Math.round(now - this.start)} ms, ${seen}. Asked the Xbox for a fresh picture now instead of waiting for the browser's own request at 3 s (request 1, ifrRequested ${ifr})`
      : `stuck stream: still no picture after ${Math.round(now - this.start)} ms, request ${n} sent (ifrRequested ${ifr})`);
  }

  private finish() {
    if (!this.busy) return;
    const { start, back, stuck, first } = this, asks = this.asks.slice();
    this.busy = false; this.handled = start;
    if (asks.length) this.lastSeqAt = this.io.now();
    if (!stuck) return;
    if (!back) {
      if (asks.length) this.io.log(`stuck stream: ${asks.length} request${asks.length > 1 ? "s" : ""} sent and still no picture after ${GIVE_UP_MS} ms; the browser's own request at 3 s comes next`);
      return;
    }
    const len = back - start, last = asks[asks.length - 1];
    const say = (r: RtcRead | null) => {
      try {
        const count = r && first ? `; key frames ${d(first.key, r.key)}, the browser's own requests ${d(first.pli, r.pli)}` : "";
        const list = asks.map((a, i) => `request ${i + 1} (ifrRequested ${a.ifr}) at ${Math.round(a.at - start)} ms`).join(", ");
        this.io.log(last
          ? `stuck stream ended: picture back after ${Math.round(len)} ms, ${Math.round(back - last.at)} ms after the last request; ${list}${count}${len >= 2900 ? ". This is the browser's own 3 s wait: the requests did not shorten it" : ""}`
          : `stuck stream ended after ${Math.round(len)} ms without a request from Opti Gods${count}`);
      } catch { /* log only */ }
    };
    this.io.later(() => { this.io.stats().then(say).catch(() => say(null)); }, READ_MS);
  }
}
