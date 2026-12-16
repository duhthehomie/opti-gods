// GTA 6 own player: a controller connected to this PC, passed on to the Xbox (5.2.200).
//
// leaq: "the controller always feel VERY heavy". The bundled player library (xcloud-player.js) read the controller
// on a 16 ms page timer and held every reading until the next video frame was noticed, so a stick or button change
// reached the Xbox up to about 33 ms late, unevenly. It also removed the first 20% of each stick direction before
// the game applied its own dead zone on top (that part is switched off where the controller is attached).
//
// Here every change is sent the moment it is read, and the controller is also read on the player's own page draws
// and frame clock (every few ms). The library's own 60-a-second loop keeps running: an unchanged state is still
// sent by its old rule, so nothing depends on this faster path alone.
//
// A controller plugged into the Xbox itself never passes through this PC; none of this applies to it.

export type PadFrame = Record<string, number>;

/** The parts of the library's controller object used here. */
export interface PadHandler {
  getGamepadState(): PadFrame | undefined;
  getGamepad(index?: number): { timestamp: number; id: string } | undefined;
  hasOverrideButtons(): boolean;
  _physicalGamepadId: number;
}
/** The parts of the library's input channel used here. */
export interface PadInput {
  queueGamepadFrames(frames: PadFrame[], forceSend?: boolean): void;
  _dataChannel?: { bufferedAmount?: number; readyState?: string };
  _inputQueue?: { _gamepadQueue?: unknown[] };
}

const BUTTONS = ["Nexus", "Menu", "View", "A", "B", "X", "Y", "DPadUp", "DPadDown", "DPadLeft", "DPadRight", "LeftShoulder", "RightShoulder", "LeftThumb", "RightThumb"] as const;
const ANALOG = ["LeftThumbXAxis", "LeftThumbYAxis", "RightThumbXAxis", "RightThumbYAxis", "LeftTrigger", "RightTrigger"] as const;
/** A stick or trigger counts as moved past 0.4% of its travel; the small noise of a resting stick does not. */
const MOVED = 0.004;
/** The controller is read at most this often (ms). Chromium itself fetches new controller data every 4 ms at best. */
const READ_MS = 3;
/** More than this waiting to be sent (bytes): the connection is backed up, so no extra packets are added. */
const BACKED_UP = 4096;
/** This many unchanged states already waiting for a video frame (the video stalled): no more copies are added.
 *  The library kept adding one every 16 ms; past 255 the packet's count byte would wrap and the packet would be wrong. */
const HELD_MAX = 24;
/** After an error in the faster path it waits this long before trying again (ms); 1 s once errors keep coming. */
const ERROR_PAUSE_MS = 100;
const ERRORS_MANY = 20;

/** Would the Xbox see a different controller? Buttons: pressed or not. Sticks and triggers: moved. */
export function padChanged(was: PadFrame | undefined, now: PadFrame): boolean {
  if (!was) return true;
  for (const k of BUTTONS) if ((was[k] > 0) !== (now[k] > 0)) return true;
  for (const k of ANALOG) if (Math.abs((was[k] ?? 0) - (now[k] ?? 0)) > MOVED) return true;
  return false;
}

export class PadFast {
  /** Last state handed to the Xbox connection for each controller number (sent, or waiting in the library's queue). */
  private last: Record<number, PadFrame> = {};
  /** The library's own loop has sent a controller state on this connection (it starts after the Xbox's handshake).
   *  The fast path only joins in after that, so it can never be the first thing sent. */
  private started = false;
  private ticking = false;
  private readAt = 0;
  /** Time between reads (ms). Reading runs on the thread that also makes the frames, so if a read is slow on a PC
   *  the gap grows until reading takes no more than about 5% of that thread's time. */
  private gapMs = READ_MS;
  private costAvg = 0;
  private costMs = 0;
  private costMax = 0;
  /** Errors in this faster path, and when the last one happened. */
  private errors = 0;
  private errAt = -Infinity;
  /** A send failed. The library empties its queue while it builds a packet, so the state in that packet is gone:
   *  forget what was handed over, so the current state is sent again on the next read. */
  private failed() { this.errors++; this.errAt = performance.now(); this.last = {}; }
  // Counters for the log, since the last takeLine().
  private reads = 0;
  private fresh = 0;
  private queued = 0;
  private atOnce = 0;
  private stamp = -1;
  private name = "";

  constructor(private pad: PadHandler, private input: PadInput) {
    const queue = input.queueGamepadFrames.bind(input);
    // Every reading passes through here: the library's own loop and tick() below.
    input.queueGamepadFrames = (frames, forceSend = false) => {
      let send = forceSend;
      // The library's own loop stops for good if this call throws, so nothing added here may throw: on any
      // error the reading is handed on exactly as the library would have done it.
      try {
        if (!this.ticking) this.started = true;
        let changed = false;
        for (const f of frames) { const i = f.GamepadIndex ?? 0; if (padChanged(this.last[i], f)) changed = true; this.last[i] = f; }
        if (!changed && !forceSend && (input._inputQueue?._gamepadQueue?.length ?? 0) >= HELD_MAX) return;
        this.queued += frames.length;
        if (changed) { this.atOnce++; send = true; }
      } catch { this.errors++; send = forceSend; }
      // A change goes out now, together with anything still waiting, in order.
      if (send && !forceSend) { try { queue(frames, true); } catch { this.failed(); } return; }
      // A repeat of the same state keeps the library's own rule (sent with the next video frame), exactly as before.
      queue(frames, forceSend);
    };
    const getPad = pad.getGamepad.bind(pad);
    pad.getGamepad = (index) => {
      const g = getPad(index);
      if (g) { this.reads++; if (g.timestamp !== this.stamp) { this.stamp = g.timestamp; this.fresh++; } this.name = g.id; }
      return g;
    };
  }

  /** Call often (every page draw and frame-clock tick). Reads the controller and sends a change at once.
   *  Never throws: it runs inside the loops that draw the picture. */
  tick(now = performance.now()) {
    if (now - this.readAt < this.gapMs || now - this.errAt < (this.errors >= ERRORS_MANY ? 1000 : ERROR_PAUSE_MS)) return;
    this.readAt = now;
    try {
      const pad = this.pad, dc = this.input._dataChannel;
      if (!this.started) return;
      // No controller on this PC and no button to release: nothing to read.
      if (pad._physicalGamepadId < 0 && !pad.hasOverrideButtons()) return;
      if (dc && (dc.readyState !== "open" || (dc.bufferedAmount ?? 0) > BACKED_UP)) return;
      const f = pad.getGamepadState();
      if (f && padChanged(this.last[f.GamepadIndex ?? 0], f)) {
        this.ticking = true;
        try { this.input.queueGamepadFrames([f]); } finally { this.ticking = false; }
      }
      const cost = performance.now() - now;
      this.costMs += cost; if (cost > this.costMax) this.costMax = cost;
      // One slow read (a pause of the whole page) does not count as the usual cost.
      this.costAvg += (Math.min(cost, 2) - this.costAvg) * 0.05;
      this.gapMs = Math.max(READ_MS, Math.min(16, this.costAvg * 20));
    } catch { this.failed(); } // the library's own loop still passes the controller on
  }

  /** One log line for the last `secs` seconds (the counters start again). */
  takeLine(secs: number, on: boolean): string {
    const per = (n: number) => Math.round(n / Math.max(1, secs));
    const reads = this.reads, fresh = this.fresh, queued = this.queued, atOnce = this.atOnce, costMs = this.costMs, costMax = this.costMax;
    this.reads = this.fresh = this.queued = this.atOnce = this.costMs = this.costMax = 0;
    const err = this.errors ? `; faster controller path: ${this.errors} error(s) so far` : "";
    if (!on) return "controller: OFF (the Xbox gets a controller with nothing pressed)" + err;
    if (this.pad._physicalGamepadId < 0) return "controller: none seen on this PC (a PC controller shows up after its first button press; a controller plugged into the Xbox works on its own and this PC adds no delay to it)" + err;
    const name = this.name ? ` (${this.name})` : "";
    if (!reads) return `controller on this PC${name}: not read in the last ${Math.round(secs)} s${err}`;
    return `controller on this PC${name}: read ${per(reads)}/s, new readings from Windows ${per(fresh)}/s, passed on to the Xbox ${per(queued)}/s (${per(atOnce)}/s at once on a change)${queued ? "" : ", nothing passed on: Opti Gods was not the window in front"}; the extra reads took ${(costMs / Math.max(1, secs)).toFixed(1)} ms of each second (longest ${costMax.toFixed(2)} ms); no dead zone added by Opti Gods${err}`;
  }
}
