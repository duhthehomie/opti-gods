// GTA 6 tab error recorder: every button goes through guard(), so a failure
// becomes a red Opti Gods popup and an entry in a downloadable log.

export interface Gta6LogEntry { time: string; kind: "action" | "error"; action: string; message?: string; stack?: string }

const MAX = 200;
const entries: Gta6LogEntry[] = [];
let lastError: Gta6LogEntry | null = null;
const subs = new Set<() => void>();
const notify = () => subs.forEach(f => f());

export function subscribeGta6Errors(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; }
export function getGta6LastError(): Gta6LogEntry | null { return lastError; }
export function clearGta6LastError() { lastError = null; notify(); }

function push(e: Gta6LogEntry) { entries.push(e); if (entries.length > MAX) entries.shift(); }

export function logGta6Action(action: string) { push({ time: new Date().toISOString(), kind: "action", action }); }

export function reportGta6Error(action: string, err: unknown) {
  const e = err instanceof Error ? err : null;
  const entry: Gta6LogEntry = { time: new Date().toISOString(), kind: "error", action, message: e ? e.message : String(err), stack: e?.stack };
  push(entry); lastError = entry; notify();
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

export function buildGta6Log(extra: Record<string, unknown>): string {
  const head = ["Opti Gods GTA 6 tab error log", `Created: ${new Date().toISOString()}`, `UserAgent: ${navigator.userAgent}`, `Extra: ${JSON.stringify(extra)}`, ""];
  const body = entries.map(e => `[${e.time}] ${e.kind.toUpperCase()} ${e.action}${e.message ? ` — ${e.message}` : ""}${e.stack ? `\n${e.stack}` : ""}`);
  return head.concat(body).join("\n");
}

export function downloadGta6Log(extra: Record<string, unknown>) {
  const blob = new Blob([buildGta6Log(extra)], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `optigods-gta6-log-${Date.now()}.txt`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
