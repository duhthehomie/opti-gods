/**
 * Rules for the user's own FiveM server names in Game Mode and the Perf
 * Recorder. One rule decides everything here: a name the user gives must
 * never show on a different server.
 *
 * FiveM does not tell the app which server it is on. Its window shows the
 * server's host name, and its log marks each connection without an address.
 * So a name is kept for good only when the window shows a name of the
 * server's own; otherwise it belongs to one connection.
 */

/** Host names FXServer ships with. A window that shows one says nothing about which server it is. */
const DEFAULT_SERVER_TITLES = new Set(["default fxserver", "fxserver, but unconfigured", "my new fxserver!"]);

export function isDefaultFiveMServerTitle(title: string | null | undefined): boolean {
  const value = title?.trim().toLowerCase();
  return !value || DEFAULT_SERVER_TITLES.has(value);
}

/**
 * Storage key for a name that is kept for good. Only a window title that is
 * the server's own name gets one: a default or missing title cannot tell
 * servers apart, so nothing is saved under it.
 */
export function savedFiveMServerNameKey(title: string | null | undefined): string | null {
  const value = title?.trim().toLowerCase();
  return value && !DEFAULT_SERVER_TITLES.has(value) ? `title:${value}` : null;
}

/** A name given on a server whose window shows only a default name. */
export interface ConnectionServerName {
  /** Identity of the one FiveM connection the name was given on. */
  connection: string;
  name: string;
}

export interface FiveMServerNaming {
  /** Name to show. null when neither the user nor FiveM gives one. */
  name: string | null;
  source: "saved" | "connection" | "fivem_window" | null;
  /**
   * How a new name would be kept: for good, for this connection, or not at
   * all because it could not be tied to this server.
   */
  rename: "saved" | "connection" | "unavailable";
  /** Storage key of the saved name, when the window title is the server's own name. */
  savedKey: string | null;
}

export function resolveFiveMServerName(input: {
  onServer: boolean;
  /** Server name in FiveM's window title. */
  title: string | null;
  /** Identity of the current connection from FiveM's log; null when the log does not show one. */
  connectionId: string | null;
  savedNames: Record<string, string>;
  connectionName: ConnectionServerName | null;
}): FiveMServerNaming {
  if (!input.onServer) return { name: null, source: null, rename: "unavailable", savedKey: null };
  const title = input.title?.trim() || null;
  const savedKey = savedFiveMServerNameKey(title);
  if (savedKey) {
    const saved = Object.prototype.hasOwnProperty.call(input.savedNames, savedKey) ? input.savedNames[savedKey] || null : null;
    return { name: saved ?? title, source: saved ? "saved" : "fivem_window", rename: "saved", savedKey };
  }
  const own = input.connectionId && input.connectionName?.connection === input.connectionId
    ? input.connectionName.name || null
    : null;
  return {
    name: own ?? title,
    source: own ? "connection" : title ? "fivem_window" : null,
    rename: input.connectionId ? "connection" : "unavailable",
    savedKey: null,
  };
}

/** Puts a name at the front of the recently used names (newest first, no duplicates). */
export function rememberServerName(recent: readonly string[], name: string, limit = 6): string[] {
  const clean = name.trim();
  if (!clean) return [...recent];
  return [clean, ...recent.filter(item => item.toLowerCase() !== clean.toLowerCase())].slice(0, limit);
}

/**
 * Names saved by earlier versions under keys that could not tell servers
 * apart. They are never applied to a server; they are only offered as picks.
 */
export function sharedKeyServerNames(savedNames: Record<string, string>): string[] {
  return Object.entries(savedNames)
    .filter(([key]) => key === "fivem:unidentified" || (key.startsWith("title:") && isDefaultFiveMServerTitle(key.slice(6))))
    .map(([, name]) => (typeof name === "string" ? name.trim() : ""))
    .filter(Boolean);
}

/** Names offered as one-click picks: recent ones first, without duplicates. */
export function serverNamePicks(recent: readonly string[], savedNames: Record<string, string>, limit = 4): string[] {
  const picks: string[] = [];
  for (const name of [...recent, ...sharedKeyServerNames(savedNames)]) {
    if (!picks.some(other => other.toLowerCase() === name.toLowerCase())) picks.push(name);
  }
  return picks.slice(0, limit);
}
