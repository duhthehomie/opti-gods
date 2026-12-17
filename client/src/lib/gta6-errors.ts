import { gta6SaveLog, isNative, playNativeErrorSound } from "@/lib/tauri-bridge";
import { playOptimizationActionSound } from "@/lib/action-sound";
import { APP_VERSION } from "@/generated/version";
import { summarizeGta6Log } from "@/lib/gta6-log-summary";

// GTA 6 tab error recorder: every button goes through guard(), so a failure
// becomes a red Opti Gods popup and an entry in a downloadable log.

export interface Gta6LogEntry { time: string; kind: "action" | "error"; action: string; message?: string; stack?: string }

const MAX = 600;
const entries: Gta6LogEntry[] = [];
// Restarts for Uncapped / Capped mode: the log is kept across the restart, so one downloaded log shows what
// happened before and after it.
const CARRY_KEY = "og-gta6-log-carry";
try {
  const raw = localStorage.getItem(CARRY_KEY);
  if (raw) {
    localStorage.removeItem(CARRY_KEY);
    const c = JSON.parse(raw) as { at: number; reason: string; entries: Gta6LogEntry[] };
    if (Date.now() - c.at < 30 * 60 * 1000 && Array.isArray(c.entries)) {
      entries.push(...c.entries.slice(-MAX));
      entries.push({ time: new Date().toISOString(), kind: "action", action: `---- Opti Gods restarted (${c.reason}), ${((Date.now() - c.at) / 1000).toFixed(1)} s after the restart was asked; everything above is from before the restart ----` });
    }
  }
} catch { /* nothing carried over */ }

/** Call right before Opti Gods restarts itself: the next start adds this log in front of its own. */
export function carryGta6LogOverRestart(reason: string) {
  try { localStorage.setItem(CARRY_KEY, JSON.stringify({ at: Date.now(), reason, entries: entries.slice(-MAX) })); } catch { /* storage full */ }
}
let lastError: Gta6LogEntry | null = null;
const subs = new Set<() => void>();
const notify = () => subs.forEach(f => f());

export function subscribeGta6Errors(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; }
export function getGta6LastError(): Gta6LogEntry | null { return lastError; }
export function clearGta6LastError() { lastError = null; notify(); }

function push(e: Gta6LogEntry) { entries.push(e); if (entries.length > MAX) entries.shift(); }

// Stream timer: while streaming, every action line starts with the minutes:seconds since Start streaming.
let streamStartAt: number | null = null;
export function setGta6StreamStart(at: number | null) { streamStartAt = at; }
export const fmtStreamTime = (ms: number) => { const t = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
/** The stream timer as shown in the log lines ("47:12"), or "" while not streaming. */
export function gta6StreamTimer(): string { return streamStartAt ? fmtStreamTime(Date.now() - streamStartAt) : ""; }
export function logGta6Action(action: string) { push({ time: new Date().toISOString(), kind: "action", action: streamStartAt ? `[+${fmtStreamTime(Date.now() - streamStartAt)}] ${action}` : action }); }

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
  const entry: Gta6LogEntry = { time: new Date().toISOString(), kind: "error", action, message: e ? e.message : String(err), stack: e?.stack };
  push(entry); lastError = entry; notify(); playErrorTone();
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

/** about = lines for the top of the log that describe the setup in words (mode, settings, preset code). 5.2.204:
 *  the log starts with the app version, that description and a session summary, all worked out here at download
 *  time (nothing extra runs while streaming). */
export function buildGta6Log(extra: Record<string, unknown>, about: string[] = []): string {
  // The summary must never stop the log from being saved: if it fails, the log says so and still holds every line.
  let summary: string[];
  try { summary = summarizeGta6Log(entries.map(e => e.action), entries.filter(e => e.kind === "error").length); }
  catch (e) { summary = [`Session summary: could not be worked out (${String((e as Error)?.message ?? e)})`]; }
  const head = ["Opti Gods GTA 6 tab error log", `App version: ${APP_VERSION}`, `Created: ${new Date().toISOString()}`, `UserAgent: ${navigator.userAgent}`, ...about, `Extra: ${JSON.stringify(extra)}`, "", ...summary, ""];
  const body = entries.map(e => `[${e.time}] ${e.kind.toUpperCase()} ${e.action}${e.message ? ` — ${e.message}` : ""}${e.stack ? `\n${e.stack}` : ""}`);
  return head.concat(body).join("\n");
}

export function downloadGta6Log(extra: Record<string, unknown>, about: string[] = []) {
  const text = buildGta6Log(extra, about), filename = `optigods-gta6-log-${Date.now()}.txt`;
  if (isNative()) {
    // The Windows app saves into Downloads and opens that folder with the file selected.
    gta6SaveLog(filename, text).then(() => { logGta6Action("error log saved to Downloads"); playOptimizationActionSound(); })
      .catch(err => reportGta6Error("save error log", err));
    return;
  }
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  playOptimizationActionSound();
}
