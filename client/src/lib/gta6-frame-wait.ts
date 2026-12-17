import type { Cadence } from "./gta6-cadence";

/** How much one 96x54 picture differs from another (see picDiff in the player). */
export type PicDiff = { mx: number; md: number; motion: number; m: number };

export type Waiting<F, P = Uint8ClampedArray> = {
  slot: number;
  /** When the frame arrived (ms). */
  at: number;
  frame: F;
  /** A copy went to the picture-check worker. */
  sent: boolean;
  /** The worker's small picture of this frame, once it is back. */
  d: P | null;
  failed: boolean;
  /** Decided: the frame has left the queue. */
  done: boolean;
  /** The picture decided it (not the stream's slot rhythm). */
  byPicture: boolean;
};

/** Uncapped, uneven game frame rate (5.2.203).
 *
 *  While the game's frames leave the every-other-slot rhythm, the picture itself has to say which stream frames are
 *  new game frames. Reading a picture back waits for the graphics card: about 2 ms (up to 20) per frame on leaq's
 *  RTX 5060 and 6-20 ms (up to 95) on a tester's RTX 4060, in their 16 Dec Xbox logs. Until 5.2.202 the page's
 *  thread did that wait for the frames it checked, and no frame can be made while it waits.
 *
 *  Now each frame waits here while the worker reads its picture, and the page's thread keeps making frames. Frames
 *  are decided strictly in the order they arrived: by the picture when the answer is back within `deadlineMs`,
 *  otherwise by the stream's slot rhythm, the way frames without a check were always decided.
 *
 *  The picture a frame is compared with (`ref`) is the last frame that was either decided by its own picture or
 *  counted as new. A frame counted as a repeat by the slot rhythm alone is never used: if that guess was wrong, its
 *  picture is still new, and the next frame is then compared with the older picture and brings it one slot late
 *  (the same rule the page's thread uses since 5.2.176 when it skips the frame right after a new one). */
export class FrameWait<F, P = Uint8ClampedArray> {
  /** Frames not decided yet, oldest first. */
  private list: Waiting<F, P>[] = [];
  private ref: { slot: number; d: P } | null = null;
  /** How long a frame waits for its picture before the slot rhythm decides (ms). */
  deadlineMs = 20;
  /** More frames than this waiting: the oldest is decided at once (held video frames keep the decoder's buffers busy). */
  maxWaiting = 4;
  /** For the log: frames decided here, their wait, and how each was decided. */
  stats = { n: 0, waitMs: 0, waitMax: 0, byPicture: 0, late: 0, notSent: 0, noRef: 0 };

  constructor(
    private cadence: Cadence,
    private diff: (d: P, p: P) => PicDiff,
    /** Called once per frame, in arrival order. st = the comparison when the picture decided. Release the frame here. */
    private decided: (w: Waiting<F, P>, isNew: boolean, cut: boolean, st: PicDiff | null, now: number) => void,
    /** A frame that is dropped without a decision (stream reset, pause). Release it here. */
    private dropped: (w: Waiting<F, P>) => void,
  ) {}

  get waiting() { return this.list.length; }

  /** Queues a frame. Call flush() after its copy has been sent (or not) so a frame that needs no answer is decided at once. */
  add(slot: number, at: number, frame: F): Waiting<F, P> {
    const w: Waiting<F, P> = { slot, at, frame, sent: false, d: null, failed: false, done: false, byPicture: false };
    this.list.push(w);
    return w;
  }

  /** The worker's picture of w. true = w was still waiting and is decided now; false = it was decided before. */
  answer(w: Waiting<F, P>, d: P, now: number): boolean {
    if (w.done) return false;
    w.d = d;
    this.flush(now);
    return true;
  }

  /** The worker could not read w's picture. */
  fail(w: Waiting<F, P>, now: number) {
    if (w.done) return;
    w.failed = true;
    this.flush(now);
  }

  /** A picture that came back outside the queue (a sample while the frame rate was regular, or an answer that came
   *  after its frame was decided). If that frame is still the newest one counted as new, the next frames are compared with it. */
  seen(slot: number, d: P) {
    if (this.cadence.sinceNew(slot) === 0 && (!this.ref || this.ref.slot < slot)) this.ref = { slot, d };
  }

  /** Decides every frame that is ready, oldest first. all = wait for no answer (the worker is gone, or frames go back to the page's thread). */
  flush(now: number, all = false) {
    while (this.list.length) {
      const w = this.list[0];
      if (!all && w.sent && !w.d && !w.failed && now - w.at < this.deadlineMs && this.list.length <= this.maxWaiting) break;
      this.list.shift();
      this.decide(w, now);
    }
  }

  private decide(w: Waiting<F, P>, now: number) {
    const c = this.cadence, ref = this.ref;
    let st: PicDiff | null = null;
    // The comparison only tells something when no frame was counted as new (by its slot) after the reference picture:
    // otherwise a difference could be that frame's, and this one would be counted a second time.
    if (w.d && ref && ref.slot < w.slot && w.slot - ref.slot <= 6 && c.sinceNew(ref.slot) >= 0) st = this.diff(w.d, ref.d);
    const cut = !!st && st.m > 40;
    const dup = st ? c.isDuplicate(now, w.slot, Math.max(st.motion, st.md), cut, st.md) : c.isDuplicate(now, w.slot, null, false);
    w.done = true; w.byPicture = !!st;
    if (w.d && (st || !dup)) this.ref = { slot: w.slot, d: w.d };
    const s = this.stats, waited = now - w.at;
    s.n++; s.waitMs += waited; if (waited > s.waitMax) s.waitMax = waited;
    if (st) s.byPicture++; else if (!w.sent) s.notSent++; else if (!w.d) s.late++; else s.noRef++;
    this.decided(w, !dup, cut, st, now);
  }

  /** Stream reset, pause or a new video element: forget what waits and the reference picture. */
  clear() {
    const q = this.list;
    this.list = [];
    this.ref = null;
    for (const w of q) { w.done = true; this.dropped(w); }
  }
}
