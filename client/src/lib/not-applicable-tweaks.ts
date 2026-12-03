/**
 * Tweaks that Windows reported can never apply on this PC: the app or service
 * is not installed, the hardware does not have the setting, or Windows
 * protects it. They are removed from this PC's score instead of staying
 * "missing" forever. A later run that applies the tweak brings it back.
 */
import { backupTweakState } from "./tweak-state-backup";

const NOT_APPLICABLE_KEY = "optigods-not-applicable-tweaks";
// When each skip was first stored. Skips that can change (an app or adapter added later) are retried after a week.
const SEEN_KEY = "optigods-not-applicable-seen";
const RECHECK = /not installed|not on startup|not detected|does not have this setting|is not present|no discord cache|no connected wi-fi adapter|no active network adapter/i;
const RECHECK_MS = 7 * 24 * 3600 * 1000;
// 5.2.159: the CPU power tweaks were wrongly skipped by builds before the power-plan fix; clear them once.
const CPU_FIX_KEY = "optigods-na-fix-5.2.159";
const CPU_POWER_IDS = ["CpuEppPerformance", "CpuFastRampUp", "CpuActiveCooling"];
// A CPU power skip from those builds ("3 is not exposed", or the hidden ramp-up setting) is not a real one.
const OLD_CPU_SKIP = /\b\d+ is not exposed|Performance increase/i;
// Must match NATIVE_RUN_STATE_KEY in native-tweak-runner (kept separate to avoid an import cycle).
const RUN_STATE_KEY = "optigods-native-run-state";

const TRANSIENT_SKIP = /\b(close|launch|re-?run)\b|open \S+ once|could not|is (open|running)/i;
const PERMANENT_SKIP = new RegExp([
  "already debloated", "not installed", "already absent", "not on startup",
  "per-user services", "does not apply to this (cpu|gpu)", "windows (did|does) not expose",
  "not exposed by windows", "is not present", "does not have this setting", "windows protects",
  "is not enabled on", "no connected wi-fi adapter", "no active network adapter",
  "is not registered for this windows user", "not detected", "not supported by the active",
  "requires 16gb\\+ ram", "windows 11 setting", "does not apply to this gpu", "driver key not found", "no discord cache folders",
].join("|"), "i");

interface RunItemLike { id: string; status: string; message?: string }

export function isPermanentSkipMessage(message: string | undefined): boolean {
  if (!message || !/\[SKIP/i.test(message)) return false;
  return PERMANENT_SKIP.test(message) && !TRANSIENT_SKIP.test(message);
}

function readSeen(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, number> : {};
  } catch {
    return {};
  }
}

function readStored(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(NOT_APPLICABLE_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out = { ...(parsed as Record<string, string>) };
    if (!localStorage.getItem(CPU_FIX_KEY)) {
      for (const id of CPU_POWER_IDS) delete out[id];
      const json = JSON.stringify(out);
      localStorage.setItem(NOT_APPLICABLE_KEY, json); backupTweakState(NOT_APPLICABLE_KEY, json);
      localStorage.setItem(CPU_FIX_KEY, "1");
    }
    const seen = readSeen(), now = Date.now();
    for (const [id, msg] of Object.entries(out)) if (RECHECK.test(msg) && seen[id] && now - seen[id] > RECHECK_MS) delete out[id];
    return out;
  } catch {
    return {};
  }
}

function merge(stored: Record<string, string>, items: readonly RunItemLike[]): Record<string, string> {
  const next = { ...stored };
  for (const item of items) {
    if (item.status === "applied") delete next[item.id];
    else if (item.status === "skipped" && isPermanentSkipMessage(item.message) && !(CPU_POWER_IDS.includes(item.id) && OLD_CPU_SKIP.test(item.message!))) next[item.id] = item.message!;
  }
  return next;
}

function readRunItems(): RunItemLike[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RUN_STATE_KEY) || "null") as { items?: RunItemLike[] } | null;
    return Array.isArray(parsed?.items) ? parsed!.items : [];
  } catch {
    return [];
  }
}

/** Save permanent skips (and clear re-applied ones) from a run's results. */
export function rememberNotApplicableTweaks(items: readonly RunItemLike[]): void {
  if (typeof window === "undefined") return;
  try {
    const json = JSON.stringify(merge(readStored(), items));
    localStorage.setItem(NOT_APPLICABLE_KEY, json); backupTweakState(NOT_APPLICABLE_KEY, json);
    // First time each skip was seen (for the weekly recheck); an applied tweak starts over.
    const seen = readSeen(), now = Date.now();
    let changed = false;
    for (const i of items) {
      if (i.status === "applied" && i.id in seen) { delete seen[i.id]; changed = true; }
      else if (i.status === "skipped" && isPermanentSkipMessage(i.message) && !(i.id in seen)) { seen[i.id] = now; changed = true; }
    }
    // A recheck that is due starts a new week, so the tweak is queued once and then remembered again.
    for (const [id, at] of Object.entries(seen)) if (now - at > RECHECK_MS && items.some(i => i.id === id && i.status === "skipped")) { seen[id] = now; changed = true; }
    if (changed) { const sj = JSON.stringify(seen); localStorage.setItem(SEEN_KEY, sj); backupTweakState(SEEN_KEY, sj); }
  } catch { /* best effort */ }
}

/** Tweaks this PC cannot apply, including results of the latest saved run. */
export function readNotApplicableTweakIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  const all = merge(readStored(), readRunItems());
  // The latest saved run still lists a skip whose weekly recheck is due: leave it out so it is queued once more.
  const seen = readSeen(), now = Date.now();
  for (const [id, msg] of Object.entries(all)) if (RECHECK.test(msg) && seen[id] && now - seen[id] > RECHECK_MS) delete all[id];
  return new Set(Object.keys(all));
}
