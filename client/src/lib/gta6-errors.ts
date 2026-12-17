import { gta6SaveLog, isNative, playNativeErrorSound } from "@/lib/tauri-bridge";
import { playOptimizationActionSound } from "@/lib/action-sound";
import { APP_VERSION } from "@/generated/version";
import { formatGta6Entry, Gta6LogStore, type Gta6LogDump, type Gta6LogEntry } from "@/lib/gta6-log-store";

// GTA 6 tab error recorder: every button goes through guard(), so a failure
// becomes a red Opti Gods popup and an entry in a downloadable log.
// 5.2.204: what the log keeps and what the downloaded file holds is in gta6-log-store.ts.

export type { Gta6LogEntry } from "@/lib/gta6-log-store";

const store = new Gta6LogStore();
const stamp = () => new Date().toISOString();
// Restarts for Uncapped / Capped mode: the log is kept across the restart, so one downloaded log shows what
// happened before and after it.
const CARRY_KEY = "og-gta6-log-carry";
// 5.2.204: a small copy of the session (the table, the kept lines and the last detailed lines), so a session that
// was closed or crashed before its log was downloaded is added to the next download.
const LAST_KEY = "og-gta6-log-last";
const SNAP_DETAIL = 45, SNAP_KEPT = 40, SNAP_SETUPS = 6, SNAP_ROWS = 180;
interface Snapshot { v: 1; at: number; version: string; started: string | null; streaming: boolean; done: boolean; dump: Gta6LogDump }
let previous: { label: string; dump: Gta6LogDump } | null = null;
try {
  const raw = localStorage.getItem(CARRY_KEY);
  if (raw) {
    localStorage.removeItem(CARRY_KEY);
    const c = JSON.parse(raw) as { at: number; reason: string; entries?: Gta6LogEntry[]; dump?: Gta6LogDump; part?: boolean; lost?: boolean };
    if (Date.now() - c.at < 30 * 60 * 1000) {
      if (c.dump) store.load(c.dump); else if (Array.isArray(c.entries)) store.load({ entries: c.entries });
      const before = c.lost ? "the log from before the restart could not be carried over (app storage was full)"
        : c.part ? "everything above is from before the restart (app storage was nearly full: only part of it could be carried over)" : "everything above is from before the restart";
      store.push({ time: stamp(), kind: "action", action: `---- Opti Gods restarted (${c.reason}), ${((Date.now() - c.at) / 1000).toFixed(1)} s after the restart was asked; ${before} ----` });
    }
  } else {
    const last = localStorage.getItem(LAST_KEY);
    const p = last ? JSON.parse(last) as Snapshot : null;
    if (p && p.dump && !p.done && Date.now() - p.at < 7 * 24 * 3600 * 1000) {
      previous = { label: `app ${p.version}, last saved ${new Date(p.at).toISOString()}, ${p.streaming ? "still streaming then" : "streaming had stopped"}${p.started ? `, stream started ${p.started}` : ""}`, dump: p.dump };
    }
  }
} catch { /* nothing carried over */ }

/** Call right before Opti Gods restarts itself: the next start adds this log in front of its own. */
export function carryGta6LogOverRestart(reason: string) {
  const at = Date.now();
  try { localStorage.removeItem(LAST_KEY); } catch { /* not there */ }
  // From complete to small: a full app storage must not lose the whole log (before 5.2.204 it was dropped silently).
  const tries: (() => Record<string, unknown>)[] = [() => ({ dump: store.dump() }), () => ({ part: true, dump: store.dump(200, 150, false) }),
    () => ({ part: true, dump: store.dump(SNAP_DETAIL, SNAP_KEPT, false, SNAP_SETUPS) }), () => ({ lost: true })];
  for (const make of tries) { try { localStorage.setItem(CARRY_KEY, JSON.stringify({ at, reason, ...make() })); return; } catch { /* storage full: the next, smaller one */ } }
}
let lastError: Gta6LogEntry | null = null;
const subs = new Set<() => void>();
const notify = () => subs.forEach(f => f());

export function subscribeGta6Errors(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; }
export function getGta6LastError(): Gta6LogEntry | null { return lastError; }
export function clearGta6LastError() { lastError = null; notify(); }

// Stream timer: while streaming, every action line starts with the minutes:seconds since Start streaming.
let streamStartAt: number | null = null, streamStarted: string | null = null, streamStopped: string | null = null;
export const fmtStreamTime = (ms: number) => { const t = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };

// Long tasks (5.2.204, log only): the browser reports every time the page was blocked for more than 50 ms. They are
// counted here and written as one line after the 10-second report they fell in (only when there was one).
let longN = 0, longMax = 0, longAt = 0, longOk = false, reportAt = 0;
try {
  if (typeof PerformanceObserver !== "undefined" && (PerformanceObserver.supportedEntryTypes ?? []).includes("longtask")) {
    new PerformanceObserver(list => { for (const t of list.getEntries()) { longN++; if (t.duration > longMax) { longMax = t.duration; longAt = t.startTime; } } }).observe({ entryTypes: ["longtask"] });
    longOk = true;
  }
} catch { /* not measurable in this browser */ }

// Copy of the session in app storage. Written while the page is idle, at most once per 30 seconds of streaming, and
// timed: the downloaded log says how long the slowest save took.
let snapN = 0, snapMax = 0, snapFail = "", snapQueued = false;
function saveSnapshot(downloaded = false) {
  snapQueued = false;
  // A start without streaming keeps the copy of the session before it.
  if (!store.reports && !store.errorsTotal && !store.markN) return;
  const t0 = performance.now();
  try {
    const snap: Snapshot = { v: 1, at: Date.now(), version: APP_VERSION, started: streamStarted, streaming: streamStartAt !== null, done: downloaded || store.fresh === 0, dump: store.dump(SNAP_DETAIL, SNAP_KEPT, false, SNAP_SETUPS, SNAP_ROWS) };
    localStorage.setItem(LAST_KEY, JSON.stringify(snap));
    snapFail = "";
  } catch (e) { snapFail = String((e as Error)?.message ?? e); }
  const ms = performance.now() - t0;
  snapN++; if (ms > snapMax) snapMax = ms;
}
function queueSnapshot() {
  if (snapQueued) return;
  snapQueued = true;
  const idle = (window as unknown as { requestIdleCallback?: (f: () => void, o: { timeout: number }) => number }).requestIdleCallback;
  if (typeof idle === "function") idle(() => saveSnapshot(), { timeout: 4000 }); else window.setTimeout(() => saveSnapshot(), 200);
}
try { window.addEventListener("pagehide", () => saveSnapshot()); } catch { /* no window */ }

function push(e: Gta6LogEntry) {
  if (!store.push(e)) return;
  // A 10-second report was just logged. The work below runs once per report, never per frame, and a failure in it
  // must never reach the player that logged the line.
  try {
    const first = !reportAt;
    if (longN) {
      const n = longN, max = longMax, at = first ? "" : `, ${Math.max(0, (longAt - reportAt) / 1000).toFixed(1)} s after the previous 10 s lines`;
      longN = 0; longMax = 0;
      logGta6Action(`long tasks ${first ? "since the stream started" : "last 10 s"}: ${n} (the page was blocked for more than 50 ms; longest ${Math.round(max)} ms${at})`);
    }
    reportAt = performance.now();
    if (store.reports % 3 === 0) queueSnapshot();
  } catch { /* the report itself is logged */ }
}

export function setGta6StreamStart(at: number | null) {
  if (at !== null) {
    streamStarted = new Date(at).toISOString(); streamStopped = null;
    longN = 0; longMax = 0; reportAt = 0;
    try { store.history.line(`stream started ${streamStarted}`); } catch { /* the table has no line for this start */ }
  } else if (streamStartAt !== null) { streamStopped = stamp(); try { queueSnapshot(); } catch { /* saved at the next report */ } }
  streamStartAt = at;
}
/** The stream timer as shown in the log lines ("47:12"), or "" while not streaming. */
export function gta6StreamTimer(): string { return streamStartAt ? fmtStreamTime(Date.now() - streamStartAt) : ""; }
export function logGta6Action(action: string) { push({ time: stamp(), kind: "action", action: streamStartAt ? `[+${fmtStreamTime(Date.now() - streamStartAt)}] ${action}` : action }); }

/**
 * 5.2.204 (log only): a numbered "setup" line when the setup changed. parts = the setup in words, the same items in
 * the same order every time; raw = the saved settings. Each 10-second report in the downloaded log names its setup.
 */
export function logGta6Setup(parts: string[], raw: Record<string, unknown>) {
  // Called from a page effect: a failure here is written to the log and never reaches the page.
  try {
    const text = store.setupText(parts, raw, `${stamp()}${streamStartAt ? ` (stream time ${fmtStreamTime(Date.now() - streamStartAt)})` : " (not streaming)"}`);
    if (text) logGta6Action(text);
  } catch (e) { try { logGta6Action(`setup line could not be written: ${String((e as Error)?.message ?? e)}`); } catch { /* nothing more to do */ } }
}

/**
 * 5.2.204 (log only): the user marks a moment (F8 = stutter or gap, F9 = smear or ghosting). A chime confirms it;
 * nothing is drawn over the picture. The full 10-second lines around the mark are kept for the download.
 */
export function markGta6Moment(kind: string, how: string) {
  try { logGta6Action(store.markText(kind, how)); } catch (e) { reportGta6Error("mark a moment in the log", e); return; }
  try { playOptimizationActionSound(); queueSnapshot(); } catch { /* the mark is in the log */ }
}

function playErrorTone() {
  if (isNative()) { void playNativeErrorSound().catch(() => webTone()); return; }
  webTone();
}
function webTone() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const c = new Ctx(), o = c.createOscillator(), g = c.createGain();
    o.type = "triangle"; o.frequency.setValueAtTime(330, c.currentTime); o.frequency.exponentialRampToValueAtTime(196, c.currentTime + 0.25);
    g.gain.setValueAtTime(0.0001, c.currentTime); g.gain.exponentialRampToValueAtTime(0.18, c.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.3);
    o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + 0.32);
    setTimeout(() => { void c.close(); }, 600);
  } catch { /* sound is optional */ }
}

export function reportGta6Error(action: string, err: unknown) {
  const e = err instanceof Error ? err : null;
  const entry: Gta6LogEntry = { time: stamp(), kind: "error", action, message: e ? e.message : String(err), stack: e?.stack };
  push(entry); lastError = entry; notify(); playErrorTone();
  try { queueSnapshot(); } catch { /* saved at the next report */ }
}

/** Wrap a click handler: logs the action, reports any thrown or rejected error. */
export function guard<A extends unknown[]>(action: string, fn: (...a: A) => unknown | Promise<unknown>) {
  return (...a: A) => {
    logGta6Action(action);
    try {
      const r = fn(...a);
      if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).catch(err => reportGta6Error(action, err));
    } catch (err) { reportGta6Error(action, err); }
  };
}

/** about = lines for the top of the log that describe the setup in words (PC, mode, settings, preset code). 5.2.204:
 *  the log starts with the app version, that description, the whole session by setup and a table with one row per
 *  10-second report, all put together here at download time (see gta6-log-store.ts). */
export function buildGta6Log(extra: Record<string, unknown>, about: string[] = []): string {
  const now = Date.now();
  const stream = streamStartAt !== null ? `Stream: started ${streamStarted}, running for ${fmtStreamTime(now - streamStartAt)} when this log was saved`
    : streamStarted ? `Stream: not running when this log was saved; the last one started ${streamStarted}${streamStopped ? ` and stopped ${streamStopped}` : ""}` : "Stream: none started since Opti Gods was opened";
  const head = ["Opti Gods GTA 6 tab error log", `App version: ${APP_VERSION}`, `Created: ${new Date(now).toISOString()}`, `UserAgent: ${navigator.userAgent}`, stream, ...about,
    `Long tasks (the page blocked for more than 50 ms): ${longOk ? "measured; a \"long tasks\" line follows every 10-second report that had one" : "not measurable in this browser"}`,
    `Copy of the session in app storage (added to the next download when a session ends with lines that were never downloaded): ${snapN ? `saved ${snapN} time${snapN === 1 ? "" : "s"}, while the page was idle; the slowest save took ${snapMax.toFixed(1)} ms` : "not saved yet"}${snapFail ? `; the last save failed (${snapFail})` : ""}`,
    `Previous session: ${previous ? "a session ended with lines that were never downloaded; what was saved of it is at the end of this file (this once)" : "nothing to add"}`,
    `Extra: ${(() => { try { return JSON.stringify(extra); } catch (e) { return `could not be written out (${String((e as Error)?.message ?? e)})`; } })()}`];
  try { return store.build(head, previous); }
  catch (e) {
    // Last resort: the lines as they were logged. A failure in the sections must never cost the log itself.
    const plain = (x: Gta6LogEntry) => { try { return formatGta6Entry(x); } catch { return "[a line that could not be written out]"; } };
    return [...head, "", `The sections of this log could not be put together (${String((e as Error)?.message ?? e)}). The lines below are everything that is still held, as it was logged.`, ...store.entries.map(plain)].join("\n");
  }
}

/** The downloaded file now holds every report, error and mark so far: the copy in app storage is marked as downloaded. */
function downloaded() {
  store.fresh = 0;
  saveSnapshot(true);
  // No streaming in this run yet: the stored copy is still the previous session's, and it was just delivered.
  if (previous && !snapN) { try { localStorage.removeItem(LAST_KEY); } catch { /* not there */ } }
  previous = null;
}

export function downloadGta6Log(extra: Record<string, unknown>, about: string[] = []) {
  const text = buildGta6Log(extra, about), filename = `optigods-gta6-log-${Date.now()}.txt`;
  if (isNative()) {
    // The Windows app saves into Downloads and opens that folder with the file selected.
    gta6SaveLog(filename, text).then(() => { downloaded(); logGta6Action("error log saved to Downloads"); playOptimizationActionSound(); })
      .catch(err => reportGta6Error("save error log", err));
    return;
  }
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  downloaded();
  playOptimizationActionSound();
}
