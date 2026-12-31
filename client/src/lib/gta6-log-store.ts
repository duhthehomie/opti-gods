// GTA 6 tab log store (5.2.204). Pure: no browser, storage or Tauri calls, so scripts/test-gta6-presets.ts runs it.
//
// Before 5.2.204 the log was only its last 600 lines: about 7 minutes of streaming. A 22-minute session lost its
// start-up facts (graphics card, screen, settings at start) and every button pressed before that, and nothing said
// which settings were in use at what time. The downloaded log now holds:
//  - the detailed lines: everything that was logged, for the most recent DETAIL_MAX lines (as before);
//  - one short table row per 10-second report for the whole session (the last 90 minutes of it);
//  - every line that is not a repeating report (buttons, setup changes, start-up facts, freezes, errors, marks),
//    kept after it rolls off the detailed lines, and the full 10-second lines around the most recent marks;
//  - the setups used, numbered, so each table row names the setup it was made with.
// Nothing here runs per frame: push() runs once per log line (about 15 lines every 10 seconds while streaming).

import { summarizeGta6Log } from "./gta6-log-summary";

export interface Gta6LogEntry { time: string; kind: "action" | "error"; action: string; message?: string; stack?: string; pin?: boolean }

export interface Gta6LogDump {
  v: 1; entries: Gta6LogEntry[]; kept: Gta6LogEntry[]; keptDropped: number; pinned: Gta6LogEntry[]; rows: string[]; rowsDropped: number;
  setups: string[]; setupsDropped: number; setupN: number; markN: number; errorsTotal: number; reports: number;
}

/** Detailed lines kept, and printed in the downloaded file (unchanged from before 5.2.204). */
export const DETAIL_MAX = 600;
// PIN_MAX: the lines around a mark are about 30 to 40, so about the 10 most recent marks keep theirs. When that makes the
// file too large, the oldest detailed lines give way (see build): a marked moment is worth more than an unmarked one.
const KEEP_FIRST = 100, KEEP_LAST = 200, PIN_MAX = 330, SHAPE_MAX = 40, ROWS_MAX = 540, SETUPS_MAX = 40;
// The file stays near the size of the logs before 5.2.204 (about 200 kB), so it can be sent wherever those could.
const FILE_BUDGET = 330_000, DETAIL_MIN = 300, ROWS_MIN = 180;
// A mark keeps the lines from 15 s before it (a report logged between the moment and the key press) to 12 s after it
// (the next report, which covers the marked moment, and its WebRTC lines).
const MARK_BEFORE_MS = 15_000, MARK_AFTER_MS = 12_000;

const TIMER = /^\[\+(\d+:\d\d)\] /;
const ROUTINE = ["fades last ", "frames last ", "pacing check:", "noticing delay saved", "direct frame reading:", "motion evenness", "longest gaps last", "rtc:", "delay parts:",
  "timing last ", "uncapped check:", "gap check:", "controller: ", "long tasks "];
// The controller's 10-second line when one is connected ("controller on this PC: no dead zone added" is a start-up line and is kept).
const ROUTINE_PAD = /^controller on this PC[^:]*: (read |not read in the last )/;
/** The text of a log line without the stream timer and the player's prefix. */
export const lineCore = (action: string) => action.replace(TIMER, "").replace(/^own player: /, "");
/** True for the repeating reports (their numbers are in the whole-session table). Every other line is kept. */
export const isRoutineLine = (action: string) => { const c = lineCore(action); return ROUTINE.some(p => c.startsWith(p)) || ROUTINE_PAD.test(c); };
const shapeOf = (core: string) => core.replace(/\d+(\.\d+)?/g, "N").slice(0, 40);
export const formatGta6Entry = (e: Gta6LogEntry) => `[${e.time}] ${String(e.kind).toUpperCase()} ${e.action}${e.message ? ` — ${e.message}` : ""}${e.stack ? `\n${e.stack}` : ""}`;

// ---- Whole-session table ----
const COLS: [string, number][] = [["clock", 8], ["time", 6], ["setup", 5], ["made", 4], ["shown", 5], ["sent", 4], ["delay", 5], ["buf", 5], ["waits", 5], ["wait-ms", 7], ["longest", 7], ["away", 4],
  ["q", 3], ["cuts", 4], ["bad%", 4], ["mot", 4], ["late95", 6], ["arr-gap", 7], ["made-gap", 8], ["slow", 4], ["draw-gap", 8], ["work", 5], ["gpu", 4], ["gaps", 4], ["drop", 5], ["lost", 5], ["nack", 5],
  ["jit", 4], ["held", 5], ["rtt", 4], ["even", 9], ["off%", 4]];
const I = Object.fromEntries(COLS.map(([n], i) => [n, i])) as Record<string, number>;
const fmtRow = (c: string[], notes: string[]) => (c.map((v, i) => v.padEnd(COLS[i][1])).join(" ") + (notes.length ? `  ${notes.join("; ")}` : "")).trimEnd();
export const GTA6_TABLE_HEAD = fmtRow(COLS.map(([n]) => n), ["notes"]);
export const GTA6_TABLE_LEGEND = [
  "clock = time of the report (UTC, the same clock as the detailed lines); time = stream time; setup = see \"Setups used\"; made = frames Opti Gods made per second (the console's frames plus generated ones);",
  "shown = the FPS counter: in Capped, new pictures per second at page draws (they follow the screen); in Uncapped, frames sent straight to Windows per second, or page draws when that is off (the \"uncapped check\" line says which); the screen shows at most its refresh rate, and \"screen check\" lines hold what really reached it;",
  "sent = video frames from the Xbox in the 10 s, repeats included (about 600 is a full 60 a second stream; the game's own frame rate is the \"new\" count in the frames line); delay = delay added by frame generation (ms); buf = pacing buffer in use (ms); waits / wait-ms / longest = times the picture waited for the Xbox, the total and the longest wait (ms);",
  "away = seconds of the 10 s with Opti Gods out of focus; q = frame generation quality (man = set by hand, L0-L4 = auto level, v1 = legacy engine); cuts = scene cuts; bad% = bad motion match; mot = motion (px), as in the frames line;",
  "late95 = frame arrival late p95 (ms); arr-gap = longest gap between video frames arriving (ms); made-gap = longest gap between frames made (ms) and slow = how many of those gaps were longer than 2.5 frame steps (Uncapped only);",
  "draw-gap = longest gap between page draws (ms); work = longest frame work on the page (ms); gpu = graphics card time per made frame (ms);",
  "gaps = \"gap check\" lines in the 10 s; drop / lost / nack = change in WebRTC's dropped frames, lost packets and resend requests (without a plus sign: the total so far);",
  "jit = network jitter (ms); held = time a frame was held in WebRTC in these 10 s (ms); rtt = network round trip to the console (ms);",
  "even = speed of the picture p5-p95 (1.00 = even); off% = page draws off by more than half; \"-\" = not in the log lines of that report;",
  "notes = what was logged in those 10 s: MARK, no video N ms and PC paused N ms (the two \"freeze:\" lines), stuck stream, dropout, black screen, busy network, long tasks, changed to S (a new setup), ERROR.",
  "PlayStation sessions: the picture is a capture of the separate chiaki-ng player's window, so \"Xbox\" in these lines means that captured window, measured on this PC and not on the console.",
];
const pick = (m: RegExpExecArray | null, i = 1) => (m ? m[i] : "-");

export class Gta6History {
  rows: string[] = [];
  dropped = 0;
  /** Number of the setup in use (0 = none logged yet). */
  setup = 0;
  private open: { c: string[]; notes: string[] } | null = null;
  // What happened since the last report: it belongs to the next report's 10 seconds.
  private gaps = 0;
  private notes: string[] = [];
  private rtc: number[] | null = null;

  /** Every log line, in the order it was logged. Returns true for a 10-second frames report. */
  note(action: string, time: string): boolean {
    const c = lineCore(action);
    if (c.startsWith("frames last ")) { this.close(); this.open = this.fromFrames(action, c, time); return true; }
    if (c.startsWith("gap check:")) { this.gaps++; return false; }
    if (c.startsWith("freeze:")) { this.notes.push(`${c.includes("this PC paused") ? "PC paused" : "no video"} ${pick(/for (\d+) ms/.exec(c))} ms`); return false; }
    if (c.startsWith("stuck stream:")) { this.notes.push("stuck stream"); return false; }
    if (c.startsWith("connection dropout:")) { this.notes.push(`dropout ${pick(/([\d.]+) s without video/.exec(c))} s`); return false; }
    if (c.startsWith("black screen:")) { this.notes.push("black screen"); return false; }
    if (c.startsWith("busy network:")) { this.notes.push("busy network"); return false; }
    if (c.startsWith("session failed:")) { this.notes.push("session failed"); return false; }
    if (c.startsWith("MARK ")) { this.notes.push(c.split(" (marked")[0]); return false; }
    if (c.startsWith("setup S")) { this.notes.push(`changed to ${pick(/^setup (S\d+)/.exec(c))}`); return false; }
    if (c.startsWith("unfreeze:")) { this.notes.push("unfreeze"); return false; }
    if (c.startsWith("---- ")) { this.line(c); return false; }
    const o = this.open;
    if (!o) return false;
    // The other lines of the same report follow the frames line and fill in its row.
    if (c.startsWith("pacing check:")) {
      o.c[I.late95] = pick(/frame arrival late p50 [\d.]+ p95 ([\d.]+)/.exec(c));
      const m = /made-frame gaps p50 [\d.]+ p95 [\d.]+ max ([\d.]+) ms, (\d+) longer than/.exec(c);
      if (m) { o.c[I["made-gap"]] = m[1]; o.c[I.slow] = m[2]; }
    } else if (c.startsWith("longest gaps last")) { o.c[I["arr-gap"]] = pick(/video frames arriving ([\d.]+) ms/.exec(c)); o.c[I["draw-gap"]] = pick(/page draws ([\d.]+) ms at/.exec(c)); }
    else if (c.startsWith("timing last ")) { o.c[I.work] = pick(/frame work avg \S+ ms max ([\d.]+)/.exec(c)); o.c[I.gpu] = pick(/graphics card per made frame ([\d.]+) ms/.exec(c)); }
    else if (c.startsWith("rtc:")) {
      const m = /dropped (\d+) lost (\d+) nack (\d+)/.exec(c);
      if (m) {
        const now = [Number(m[1]), Number(m[2]), Number(m[3])], was = this.rtc;
        this.rtc = now;
        ["drop", "lost", "nack"].forEach((k, i) => { o.c[I[k]] = was && now[i] >= was[i] ? `+${now[i] - was[i]}` : String(now[i]); });
      }
      o.c[I.jit] = pick(/jitter ([\d.]+) ms/.exec(c));
      o.c[I.held] = pick(/held in WebRTC ([\d.]+) ms per frame in the last/.exec(c));
    } else if (c.startsWith("delay parts:")) o.c[I.rtt] = pick(/round trip ([\d.]+) ms/.exec(c));
    else if (c.startsWith("motion evenness")) {
      const m = /p5 (-?[\d.]+) p50 -?[\d.]+ p95 (-?[\d.]+), (\d+)% of draws off/.exec(c);
      if (m) { o.c[I.even] = `${m[1]}-${m[2]}`; o.c[I["off%"]] = m[3]; }
    } else if (c.startsWith("long tasks ")) {
      const m = /: (\d+) \(.*?longest (\d+) ms/.exec(c);
      o.notes.push(m ? `long tasks ${m[1]}, longest ${m[2]} ms` : "long tasks");
    }
    return false;
  }

  error(action: string) { this.notes.push(`ERROR ${String(action).slice(0, 50)}`); }
  /** A line across the table (a new stream, an app restart): the stream time starts again after it. */
  line(text: string) { this.close(); this.add(text.startsWith("---- ") ? text : `---- ${text} ----`); this.rtc = null; }
  /** Every row so far, the report in progress included. */
  all(): string[] { return this.open ? [...this.rows, fmtRow(this.open.c, this.open.notes)] : this.rows.slice(); }
  /** What happened since the last report (it has no row yet). */
  pending(): string[] { return this.gaps ? [...this.notes, `${this.gaps} gap check line${this.gaps === 1 ? "" : "s"}`] : this.notes.slice(); }

  private add(row: string) { this.rows.push(row); if (this.rows.length > ROWS_MAX) { this.rows.shift(); this.dropped++; } }
  private close() { if (this.open) { this.add(fmtRow(this.open.c, this.open.notes)); this.open = null; } }
  private fromFrames(action: string, c: string, time: string): { c: string[]; notes: string[] } {
    const col = COLS.map(() => "-");
    col[I.clock] = /T(\d\d:\d\d:\d\d)/.exec(time)?.[1] ?? "-";
    col[I.time] = TIMER.exec(action)?.[1] ?? "-";
    col[I.setup] = `S${this.setup}`;
    const r = /Xbox sent (\d+), shown (\d+) FPS \(made (\d+)\/s\)/.exec(c);
    if (r) { col[I.sent] = r[1]; col[I.shown] = r[2]; col[I.made] = r[3]; }
    col[I.away] = /tabbed out ([\d.]+) s of these 10 s/.exec(c)?.[1] ?? "0";
    if (c.includes("engine v2")) {
      col[I.delay] = pick(/delay about (\d+) ms/.exec(c));
      col[I.buf] = pick(/\(using ([\d.]+)\)/.exec(c));
      const w = /waited for the Xbox (\d+)x \((\d+) ms in total, longest ([\d.]+) ms\)/.exec(c);
      if (w) { col[I.waits] = w[1]; col[I["wait-ms"]] = w[2]; col[I.longest] = w[3]; }
      const q = /quality (manual|L\d+)/.exec(c);
      col[I.q] = q ? (q[1] === "manual" ? "man" : q[1]) : "-";
      col[I.cuts] = pick(/scene cuts (\d+)/.exec(c));
      col[I["bad%"]] = pick(/bad match (\d+)%/.exec(c));
      col[I.mot] = pick(/motion ([\d.]+) px/.exec(c));
    } else col[I.q] = "v1";
    col[I.gaps] = String(this.gaps);
    const notes = this.notes;
    this.notes = []; this.gaps = 0;
    if (c.includes("WebGL context LOST")) notes.push("WebGL context lost");
    return { c: col, notes };
  }
}

const middle = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

/** The numbers for each setup, from the table rows (reports with Opti Gods in focus for the whole 10 s). */
export function summarizeGta6History(rows: string[]): string[] {
  interface Group { n: number; clock: [string, string]; time: [string, string]; made: number[]; shown: number[]; waits: number[]; longest: number; buf: number[]; delay: number[] }
  const by = new Map<string, Group>();
  let away = 0, v1 = 0, unread = 0, marks = 0, noVideo = 0, paused = 0, stuck = 0, dropouts = 0, long = 0, errors = 0;
  for (const row of rows) {
    if (row.startsWith("---- ")) continue;
    const t = row.trim().split(/\s+/);
    if (t.length < COLS.length) { unread++; continue; }
    const notes = t.slice(COLS.length).join(" ");
    marks += count(notes, /MARK \d+/g); noVideo += count(notes, /no video \S+ ms/g); paused += count(notes, /PC paused \S+ ms/g); stuck += count(notes, /stuck stream/g);
    dropouts += count(notes, /dropout \S+ s/g); errors += count(notes, /ERROR /g);
    if (notes.includes("long tasks")) long++;
    if (t[I.q] === "v1") { v1++; continue; }
    if (t[I.away] !== "0") { away++; continue; }
    const made = Number(t[I.made]), waits = Number(t[I.waits]);
    if (!Number.isFinite(made) || !Number.isFinite(waits)) { unread++; continue; }
    let g = by.get(t[I.setup]);
    if (!g) { g = { n: 0, clock: [t[I.clock], ""], time: [t[I.time], ""], made: [], shown: [], waits: [], longest: 0, buf: [], delay: [] }; by.set(t[I.setup], g); }
    g.n++; g.clock[1] = t[I.clock]; g.time[1] = t[I.time];
    g.made.push(made); g.waits.push(waits);
    const add = (list: number[], v: string) => { const x = Number(v); if (Number.isFinite(x)) list.push(x); };
    add(g.shown, t[I.shown]); add(g.buf, t[I.buf]); add(g.delay, t[I.delay]);
    const lw = Number(t[I.longest]);
    if (Number.isFinite(lw) && lw > g.longest) g.longest = lw;
  }
  const out = ["Whole session by setup (from the table below; only reports with Opti Gods in focus for the whole 10 s; middle = the median):"];
  if (!by.size) out.push("  no frame generation v2 reports with Opti Gods in focus yet");
  by.forEach((g, name) => {
    const range = (v: number[], unit = "") => `middle ${middle(v)}${unit} (lowest ${Math.min(...v)}${unit}, highest ${Math.max(...v)}${unit})`;
    out.push(`  ${name}: ${g.n} report${g.n === 1 ? "" : "s"}, clock ${g.clock[0]} to ${g.clock[1]} UTC (stream time ${g.time[0]} to ${g.time[1]}): frames made per second ${range(g.made)}`
      + `${g.shown.length ? `; FPS counter middle ${middle(g.shown)}` : ""}; waits for the Xbox per 10 s ${range(g.waits)}; longest single wait ${g.longest.toFixed(1)} ms`
      + `${g.buf.length ? `; pacing buffer in use middle ${middle(g.buf).toFixed(1)} ms` : ""}${g.delay.length ? `; delay middle ${middle(g.delay)} ms` : ""}`);
  });
  if (away || v1 || unread) out.push(`  not in these numbers: ${away} report${away === 1 ? "" : "s"} with Opti Gods tabbed out, ${v1} from legacy frame gen v1${unread ? `, ${unread} that could not be read` : ""}`);
  out.push(`  in the table's notes: marks ${marks}, freezes with no video ${noVideo}, freezes where this PC paused the picture ${paused}, stuck streams ${stuck}, connection dropouts ${dropouts}, 10-second reports with a long task ${long}, errors ${errors}`);
  return out;
}

const LAYOUT = [
  "How this log is laid out (since 5.2.204):",
  "  1. Whole session by setup: the numbers for each setup that was used, from every 10-second report of the session.",
  "  2. Setups used: every change of a setting, the mode, fullscreen or the saved preset starts a new numbered setup.",
  "  3. Whole-session table: one row per 10-second report (the last 90 minutes).",
  "  4. Lines kept from before the detailed lines: buttons, setup changes, start-up facts, freezes, errors and marks from earlier in the session, and the full 10-second lines around the most recent marks (about 10).",
  "  5. Session summary and the detailed lines: everything that was logged, for the most recent lines (about 7 minutes while streaming).",
  "  6. Previous session (at the end, only when there is one): what was saved of a session that ended with lines that were never downloaded.",
  "Where to look. A gap or stutter: \"gap check\" (what the network and the decoder did during each gap in the video), \"longest gaps last 10 s\", \"freeze:\", \"stuck stream:\" and the waits in \"frames last 10 s\"."
    + " Where a stall was: \"page draws\" and \"frame clock on the page\" in \"longest gaps\", and \"long tasks\". Uneven motion: \"motion evenness\" and \"pacing check\"."
    + " Smearing: \"bad match\", \"motion\", \"strength\" and \"scene cuts\" in \"frames last 10 s\". A moment the user marked: \"MARK\" (F8 = stutter or gap, F9 = smear or ghosting).",
  "Not in this version of the log: automatic verdicts for gaps, per-second values (the reports are every 10 seconds; a \"gap check\" line is written at each gap), which motion candidates frame generation picked,"
    + " frame snapshots, a zip or JSON file.",
];

/** skip = oldest rows left out of the listing to keep the file small enough to send (the numbers by setup still come from every row). */
function wholeSession(rows: string[], dropped: number, setups: string[], setupsDropped: number, pending: string[], skip = 0): string[] {
  const table: string[] = [];
  let n = 0;
  for (const row of rows.slice(skip)) { if (!row.startsWith("---- ") && n++ % 30 === 0) table.push(GTA6_TABLE_HEAD); table.push(row); }
  const out = dropped + skip;
  const leftOut = !out ? "" : skip ? ` (${out} older rows left out, ${skip} of them to keep this file small enough to send; the numbers by setup above still include those)` : ` (${out} older rows left out)`;
  return [
    "==== Whole session by setup ====", ...summarizeGta6History(rows), "",
    "==== Setups used (the \"setup\" column of the table) ====",
    ...(setups.length ? setups : ["none logged (S0 in the table = before the first setup line)"]),
    ...(setupsDropped ? [`(${setupsDropped} setups between the first and these were left out)`] : []), "",
    `==== Whole-session table: one row per 10-second report, oldest first${leftOut} ====`,
    ...GTA6_TABLE_LEGEND, ...(table.length ? table : ["no 10-second reports yet"]),
    ...(pending.length ? [`(since the last report, not in a row yet: ${pending.join("; ")})`] : []),
  ];
}

function previousSection(label: string, d: Gta6LogDump): string[] {
  const rows = d.rows.slice(-30);
  return [
    `==== Previous session (${label}). It ended with lines that were never downloaded, so what was saved of it is added here (this once) ====`,
    ...(d.rowsDropped ? [`(the copy holds the last ${d.rows.length} table rows of that session; ${d.rowsDropped} older ones are not in it)`] : []),
    ...summarizeGta6History(d.rows),
    "Setups used (the last ones):", ...d.setups.slice(-6),
    `Table, the last ${rows.length} rows:`, GTA6_TABLE_HEAD, ...rows,
    "Lines kept from earlier (the last ones):", ...d.kept.slice(-40).map(formatGta6Entry),
    "Detailed lines (the last ones saved):", ...d.entries.map(formatGta6Entry),
    "==== End of the previous session ====",
  ];
}

export class Gta6LogStore {
  entries: Gta6LogEntry[] = [];
  /** Lines that are not repeating reports, kept after they rolled off the detailed lines: the first KEEP_FIRST and the newest KEEP_LAST. */
  kept: Gta6LogEntry[] = [];
  keptDropped = 0;
  /** The 10-second lines around a mark, kept after they rolled off. */
  pinned: Gta6LogEntry[] = [];
  history = new Gta6History();
  setups: string[] = [];
  setupsDropped = 0;
  setupN = 0;
  markN = 0;
  errorsTotal = 0;
  reports = 0;
  /** Reports, errors and marks since the log was last downloaded (0 = the downloaded file has all of them). */
  fresh = 0;
  private keptShape: string[] = [];
  private lastSize = "";
  private pinUntil = 0;
  private lastReportAt = 0;
  private setupParts: string[] = [];
  private setupRaw: Record<string, string> = {};
  private restored = false;

  /** Adds one line. Returns true when it is a 10-second frames report (the caller's cue for its once-per-report work). */
  push(e: Gta6LogEntry, now = Date.now()): boolean {
    if (now <= this.pinUntil) e.pin = true;
    this.entries.push(e);
    // Keeping lines and the table must never stop a line from being logged.
    try { if (this.entries.length > DETAIL_MAX) this.roll(this.entries.shift()!); } catch { /* that line is only in the table */ }
    try {
      if (e.kind === "error") { this.errorsTotal++; this.fresh++; this.history.error(e.action); return false; }
      if (this.history.note(e.action, e.time)) { this.reports++; this.fresh++; this.lastReportAt = now; return true; }
    } catch { /* the line itself is logged */ }
    return false;
  }

  /** The log line for a mark. The full 10-second lines from 15 s before it to 12 s after it are kept for the download. */
  markText(kind: string, how: string, now = Date.now()): string {
    this.markN++; this.fresh++;
    for (let i = this.entries.length - 1; i >= 0 && now - Date.parse(this.entries[i].time) <= MARK_BEFORE_MS; i--) this.entries[i].pin = true;
    this.pinUntil = now + MARK_AFTER_MS;
    return `MARK ${this.markN}: ${kind} (marked with ${how})${this.lastReportAt ? `, ${((now - this.lastReportAt) / 1000).toFixed(1)} s after the last 10 s lines` : ""}`;
  }

  /** The log line for a new setup, or null when nothing changed. parts = the setup in words, the same items in the same order every time. */
  setupText(parts: string[], raw: Record<string, unknown>, since: string): string | null {
    const rawNow: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) if (v !== undefined) rawNow[k] = JSON.stringify(v);
    const first = !this.setupParts.length;
    const changed = first ? [] : parts.map((p, i) => (p === this.setupParts[i] ? "" : `${p} (was: ${this.setupParts[i] ?? "not set"})`)).filter(Boolean);
    const rawChanged = Array.from(new Set(Object.keys(rawNow).concat(Object.keys(this.setupRaw)))).filter(k => rawNow[k] !== this.setupRaw[k]).map(k => `"${k}":${rawNow[k] ?? "null"}`);
    if (!first && !changed.length && !rawChanged.length) return null;
    this.setupParts = parts.slice(); this.setupRaw = rawNow;
    this.setupN++; this.history.setup = this.setupN;
    const values = rawChanged.length ? ` | saved values${first ? "" : ` changed from S${this.setupN - 1}`}: {${rawChanged.join(",")}}` : "";
    this.setups.push(`S${this.setupN} from ${since}: ${parts.join("; ")}${values}`);
    if (this.setups.length > SETUPS_MAX) { this.setups.splice(1, 1); this.setupsDropped++; }
    if (first) return `setup S${this.setupN}: ${this.restored ? "first setup after the restart" : "first setup of this session"} (in full under "Setups used" in the downloaded log)`;
    return `setup S${this.setupN}: changed: ${changed.join("; ") || "only saved values that are not shown in words"}${values}`;
  }

  /** What is carried over an app restart, or saved as the copy of the last session. */
  dump(detail = DETAIL_MAX, keptMax = KEEP_FIRST + KEEP_LAST, pins = true, setupsMax = SETUPS_MAX, rowsMax = ROWS_MAX): Gta6LogDump {
    const rows = this.history.all();
    return { v: 1, entries: this.entries.slice(-detail), kept: this.kept.slice(-keptMax), keptDropped: this.keptDropped + Math.max(0, this.kept.length - keptMax), pinned: pins ? this.pinned.slice() : [],
      rows: rows.slice(-rowsMax), rowsDropped: this.history.dropped + Math.max(0, rows.length - rowsMax), setups: this.setups.slice(-setupsMax), setupsDropped: this.setupsDropped + Math.max(0, this.setups.length - setupsMax),
      setupN: this.setupN, markN: this.markN, errorsTotal: this.errorsTotal, reports: this.reports };
  }

  load(d: Partial<Gta6LogDump>) {
    const list = <T>(v: T[] | undefined, ok: (x: T) => boolean): T[] => (Array.isArray(v) ? v.filter(ok) : []);
    const entry = (e: Gta6LogEntry) => !!e && typeof e.time === "string" && typeof e.action === "string" && (e.kind === "action" || e.kind === "error");
    const text = (r: string) => typeof r === "string";
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
    this.entries = list(d.entries, entry).slice(-DETAIL_MAX);
    this.kept = list(d.kept, entry).slice(-(KEEP_FIRST + KEEP_LAST));
    this.keptShape = this.kept.map(e => shapeOf(lineCore(e.action)));
    this.pinned = list(d.pinned, entry).slice(-PIN_MAX);
    this.history = new Gta6History();
    this.history.rows = list(d.rows, text).slice(-ROWS_MAX);
    this.history.dropped = n(d.rowsDropped);
    this.setups = list(d.setups, text).slice(-SETUPS_MAX);
    this.keptDropped = n(d.keptDropped); this.setupsDropped = n(d.setupsDropped);
    this.setupN = n(d.setupN); this.history.setup = this.setupN;
    this.markN = n(d.markN); this.errorsTotal = n(d.errorsTotal); this.reports = n(d.reports);
    this.setupParts = []; this.setupRaw = {}; this.restored = true; this.pinUntil = 0; this.lastReportAt = 0;
  }

  /**
   * The downloaded file. head = the lines above the sections (version, PC, settings in words). previous = what was
   * saved of a session that ended with lines that were never downloaded. A section that cannot be worked out says so
   * in the file: nothing here may stop the detailed lines from being saved.
   */
  build(head: string[], previous?: { label: string; dump: Gta6LogDump } | null): string {
    const safe = (name: string, make: () => string[]): string[] => { try { return make(); } catch (e) { return [`${name}: could not be worked out (${String((e as Error)?.message ?? e)})`]; } };
    const top = [...head, "", ...LAYOUT, ""];
    const rows = this.history.all();
    const wholeWith = (skip: number) => safe("Whole session", () => wholeSession(rows, this.history.dropped, this.setups, this.setupsDropped, this.history.pending(), skip));
    let whole = wholeWith(0);
    const earlier = safe("Lines kept from before the detailed lines", () => this.earlier());
    const prev = previous ? safe("Previous session", () => previousSection(previous.label, previous.dump)) : [];
    const size = (lines: string[]) => lines.reduce((sum, l) => sum + l.length + 1, 0);
    const lines = this.entries.map(e => { try { return formatGta6Entry(e); } catch { return "[a line that could not be written out]"; } });
    // What gives way when the file would be too large to send: first the oldest detailed lines (never below DETAIL_MIN).
    let cut = 0, left = FILE_BUDGET - size(top) - size(whole) - size(earlier) - size(prev) - 2000 - size(lines);
    while (left < 0 && lines.length - cut > DETAIL_MIN) { left += lines[cut].length + 1; cut++; }
    // Still too large (a very long session with many marks, or very long lines): the oldest table rows give way too,
    // never fewer than ROWS_MIN (30 minutes). The numbers by setup still come from every row.
    let skip = 0;
    while (left < 0 && rows.length - skip > ROWS_MIN) { left += rows[skip].length + 1; skip++; }
    if (skip) whole = wholeWith(skip);
    const shown = this.entries.slice(cut);
    const summary = safe("Session summary", () => summarizeGta6Log(shown.map(e => e.action), shown.filter(e => e.kind === "error").length));
    const detailHead = `==== Detailed lines: everything that was logged, the most recent ${lines.length - cut} lines${cut ? ` (${cut} older ones left out to keep this file small enough to send; their numbers are in the table above)` : ""} ====`;
    return [...top, ...whole, "", ...earlier, "", ...summary, "", detailHead, ...lines.slice(cut), ...(prev.length ? ["", ...prev] : [])].join("\n");
  }

  private earlier(): string[] {
    const all = [...this.kept, ...this.pinned].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    if (!all.length) return ["==== Lines kept from before the detailed lines: none (the detailed lines below go back to the start of this log) ===="];
    return [`==== Lines kept from before the detailed lines (${all.length}): buttons, setup changes, start-up facts, freezes, errors, marks and the 10-second lines around the most recent marks`
      + `${this.keptDropped ? `; ${this.keptDropped} older or repeated ones were left out` : ""} ====`, ...all.map(formatGta6Entry)];
  }

  private roll(e: Gta6LogEntry) {
    if (e.kind === "error" || !isRoutineLine(e.action)) this.keep(e);
    else if (e.pin) { this.pinned.push(e); if (this.pinned.length > PIN_MAX) this.pinned.shift(); }
  }

  private keep(e: Gta6LogEntry) {
    const c = lineCore(e.action);
    // "picture size" is written again every 2 minutes: only a change is kept.
    if (e.kind !== "error" && c.startsWith("picture size:")) { if (c === this.lastSize) return; this.lastSize = c; }
    const shape = e.kind === "error" ? "error" : shapeOf(c);
    this.kept.push(e); this.keptShape.push(shape);
    // A repeating line this list does not know must not push everything else out: at most SHAPE_MAX of one shape, oldest dropped first.
    let same = 0, oldest = -1;
    for (let i = 0; i < this.keptShape.length; i++) if (this.keptShape[i] === shape) { same++; if (oldest < 0) oldest = i; }
    if (same > SHAPE_MAX) this.dropKept(oldest);
    else if (this.kept.length > KEEP_FIRST + KEEP_LAST) this.dropKept(KEEP_FIRST);
  }

  private dropKept(i: number) { this.kept.splice(i, 1); this.keptShape.splice(i, 1); this.keptDropped++; }
}
