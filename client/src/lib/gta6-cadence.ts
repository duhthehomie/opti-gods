/** Which of the Xbox's 60 stream frames are new game frames.
 *  Locked: a 30 FPS game puts new pictures on every other slot, so the slot decides.
 *  Free: when the game runs at some other rate (heavy driving on Series S), new pictures stop lining up with one
 *  slot parity; the picture itself decides until things have been regular for 3 seconds. */
export class Cadence {
  par = -1;
  resyncs = 0;
  freeEntries = 0;
  chg = [0, 0];
  private cnt = [0, 0];
  private flips = 0;
  private lastSlot = -1;
  private lastNewSlot = -1;
  private freeUntil = 0;
  private hits: number[] = [];
  private newChange = 0;
  private movedAt = 0;

  isFree(now: number) { return now < this.freeUntil; }
  /** Stream slots since the last frame counted as new (99 before any). */
  sinceNew(slot: number) { return this.lastNewSlot >= 0 ? slot - this.lastNewSlot : 99; }
  get locked() { return this.par >= 0; }

  /** 5.2.199: a picture check that came back later (it ran off the page's thread). Updates what the lock knows
   *  (how much each slot changes, whether the game's frames left the every-other-slot rhythm, a slipped lock) without
   *  deciding anything: the frame was already counted by its slot when it arrived. Same rules as isDuplicate below. */
  note(now: number, slot: number, change: number, cut: boolean, whole?: number) {
    const p = slot & 1;
    if (cut || (whole ?? change) >= 2.5) this.movedAt = now;
    this.chg[p] = this.cnt[p] < 1 ? change : this.chg[p] * 0.85 + change * 0.15;
    this.cnt[p]++;
    if (this.par < 0) return;
    const usual = Math.max(this.newChange, this.chg[this.par]);
    if (p !== this.par && !cut && change > Math.max(3, 0.4 * usual)) {
      this.hits = this.hits.filter((t) => now - t < 2000);
      this.hits.push(now);
      if (this.hits.length >= 3) {
        if (!this.isFree(now)) this.freeEntries++;
        this.freeUntil = now + 3000;
      }
    }
    if (this.isFree(now)) {
      // 5.2.203: uneven frame rate, and this picture came back after its frame was decided by its slot: it clearly is
      // a new picture, so new pictures are on this slot now. Frames that are decided by their slot follow it.
      if (!cut && change > Math.min(3, Math.max(1.5, 0.2 * usual))) this.par = p;
      return;
    }
    const o = 1 - this.par;
    if (this.chg[o] > 1.5 && this.chg[o] > this.chg[this.par] * 1.6 + 0.3) {
      if (++this.flips > 5) { this.par = o; this.flips = 0; this.resyncs++; }
    } else this.flips = 0;
    if (p === this.par && change > 1.2) this.newChange = this.newChange ? this.newChange * 0.9 + change * 0.1 : change;
  }

  /** change = how much the picture changed since the frame just before it, or null when it wasn't checked.
   *  whole = the change of the whole picture (median of its areas), when known. */
  isDuplicate(now: number, slot: number, change: number | null, cut: boolean, whole?: number): boolean {
    if (slot === this.lastSlot) return true;
    const gap = this.lastSlot >= 0 ? slot - this.lastSlot : 1;
    this.lastSlot = slot;
    const p = slot & 1;
    // 5.2.173: "moved" = the whole picture moved (camera, scene change). A menu cursor or text changing in one area
    // doesn't count, so scrolling quickly through the pause menu stays on the even rhythm below.
    if (change !== null && (cut || (whole ?? change) >= 2.5)) this.movedAt = now;
    if (change !== null) {
      this.chg[p] = this.cnt[p] < 1 ? change : this.chg[p] * 0.85 + change * 0.15;
      this.cnt[p]++;
    }
    if (this.par < 0) {
      if (this.cnt[0] > 10 && this.cnt[1] > 10) this.par = this.chg[0] >= this.chg[1] ? 0 : 1;
      const dup = change !== null && change < 1.2;
      if (!dup) this.lastNewSlot = slot;
      return dup;
    }
    // A clear change on the "repeat" slot: the game's frames are not on every other slot right now.
    const usual = Math.max(this.newChange, this.chg[this.par]);
    if (change !== null && p !== this.par && !cut && change > Math.max(3, 0.4 * usual)) {
      this.hits = this.hits.filter((t) => now - t < 2000);
      this.hits.push(now);
      if (this.hits.length >= 3) {
        if (!this.isFree(now)) this.freeEntries++;
        this.freeUntil = now + 3000;
      }
    }
    let dup: boolean;
    // 5.2.176: irregular game frame rate with limited picture checks: the frame right after a new one isn't checked
    // and counts as a repeat (the next checked frame is compared with the last checked picture, so a real frame
    // skipped here still arrives one slot later). It used to fall to the fixed odd/even guess below, which is
    // wrong about half the time when the game's frames are uneven (leaq's club scene, ~28 FPS uneven).
    if (this.isFree(now) && change === null && slot - this.lastNewSlot === 1) dup = true;
    else if (this.isFree(now) && change !== null) {
      // The picture decides. A long run without a "new" one (very slow movement) still lets one through.
      const since = slot - this.lastNewSlot;
      // 5.2.173: a still picture (pause menu, map): nothing moves, so there is nothing to follow. Keep the 30 FPS
      // rhythm (every 2nd slot) once the whole picture hasn't moved for 0.3 s instead of waiting 6 slots, and don't stay irregular because of it. leaq's 5.2.171 log:
      // in the pause menu only 10-15 frames a second counted as new (8x made 80-100, not 240), delay rose to ~120 ms,
      // and the irregular mode never ended because each 6-slot gap extended it.
      const still = !cut && now - this.movedAt > 300;
      // In a still scene a visible change (menu cursor) counts at once, and otherwise every 2nd slot does.
      dup = !(cut || change > Math.min(3, Math.max(1.5, 0.2 * usual)) || since > 5 || (still && (since >= 2 || change > 1.5)));
      if (!dup) {
        // Stay irregular until new pictures are two slots apart again, and follow the slot they are on.
        if (since !== 2 && !still) this.freeUntil = now + 3000;
        this.par = p;
      }
    } else {
      // Move the lock only on real movement: in a still picture the encoder's touch-ups on repeats used to flip it.
      const o = 1 - this.par;
      if (change !== null) {
        if (this.chg[o] > 1.5 && this.chg[o] > this.chg[this.par] * 1.6 + 0.3) {
          if (++this.flips > 5) { this.par = o; this.flips = 0; this.resyncs++; }
        } else this.flips = 0;
      }
      const missed = p !== this.par && gap > 1; // a lost new frame: its repeat is the new picture
      dup = !(p === this.par || cut || missed);
    }
    if (!dup) {
      this.lastNewSlot = slot;
      if (change !== null && change > 1.2) this.newChange = this.newChange ? this.newChange * 0.9 + change * 0.1 : change;
    }
    return dup;
  }
}
