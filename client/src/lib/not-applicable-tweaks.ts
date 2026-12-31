/**
 * Tweaks that Windows reported can never apply on this PC: the app or service
 * is not installed, the hardware does not have the setting, or Windows
 * protects it. They are removed from this PC's score instead of staying
 * "missing" forever. A later run that applies the tweak brings it back.
 */
import { backupTweakState } from "./tweak-state-backup";
import { getScannedInfo } from "@/hooks/use-hardware-info";

const NOT_APPLICABLE_KEY = "optigods-not-applicable-tweaks";
// Which PC each skip was stored on (5.2.170: a PC fingerprint; older builds stored a time).
// Skips that can change (an app or adapter added later) are retried only when the PC changes
// (CPU, GPU, motherboard, network adapter or Windows build), never on a timer. leaq: no weekly re-queue.
const SEEN_KEY = "optigods-not-applicable-seen";
// 5.2.188 (leaq: skipped tweaks kept coming back): apps that are not installed, items not on startup and anything
// "already debloated" are NEVER retried by themselves (run them by hand from their tab after installing the app).
// Only skips caused by this PC's own hardware (adapter lacking a setting, no network adapter) can be retried, and only
// when the CPU, GPU or motherboard changes.
const RECHECK = /does not have this setting|no connected wi-fi adapter|no active network adapter/i;

/** This PC's fingerprint from the saved native hardware scan; "" when any part is missing (a partial or browser
 *  scan, Wi-Fi briefly off), so an incomplete scan never looks like a changed PC and nothing is retried. */
function pcFingerprint(): string {
  const h = getScannedInfo();
  if (!h) return "";
  const parts = [h.CPU, h.GPU, h.Motherboard].map(v => String(v ?? "").trim().toLowerCase());
  return parts.every(Boolean) ? parts.join("|") : "";
}
/** A changeable skip is due again only when it was stored on a different PC fingerprint. Old time stamps never are. */
function recheckDue(msg: string, seenAt: number | string | undefined, fp: string): boolean {
  return RECHECK.test(msg) && typeof seenAt === "string" && !!fp && seenAt !== fp && !seenAt.startsWith(`${fp}|`); // older 5-part fingerprints begin with the same CPU|GPU|board
}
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
  "not exposed by windows", "is not present", "does not have this setting", "does not expose (large send offload|lso)",
  "windows protects",
  "is not enabled on", "no connected wi-fi adapter", "no active network adapter",
  "is not registered for this windows user", "not detected", "not supported by the active",
  "call of duty installation folder was not found", "appx deployment service is disabled or unavailable",
  "requires \\d+ ?gb\\+ ram", "unavailable or removed", "defender is unavailable", "not installed for this windows user", "windows 11 setting", "does not apply to this gpu", "driver key not found", "no discord cache folders",
  // 5.2.211: a script that says "Not for this system" has checked this PC's hardware or Windows and ruled itself out.
  "not for this system", "power(-plan)? settings (are )?unavailable", "service configuration is unavailable",
  // 5.2.214: a retired tweak changes nothing on any PC, so it never stays "missing".
  "retired by opti gods",
].join("|"), "i");

interface RunItemLike { id: string; status: string; message?: string }

export function isPermanentSkipMessage(message: string | undefined): boolean {
  if (!message || !/\[SKIP/i.test(message)) return false;
  return PERMANENT_SKIP.test(message) && !TRANSIENT_SKIP.test(message);
}

function readSeen(): Record<string, number | string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, number | string> : {};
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
    const seen = readSeen(), fp = pcFingerprint();
    for (const [id, msg] of Object.entries(out)) if (recheckDue(msg, seen[id], fp)) delete out[id];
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
    // The PC each skip was seen on; an applied tweak starts over. A skip seen again (or stored by an older
    // build with a time stamp) is tied to the current PC, so it only comes back if the PC changes later.
    const seen = readSeen(), fp = pcFingerprint();
    let changed = false;
    for (const i of items) {
      if (i.status === "applied" && i.id in seen) { delete seen[i.id]; changed = true; }
      else if (i.status === "skipped" && isPermanentSkipMessage(i.message) && fp && seen[i.id] !== fp) { seen[i.id] = fp; changed = true; }
      else if (i.status === "skipped" && isPermanentSkipMessage(i.message) && !(i.id in seen)) { seen[i.id] = Date.now(); changed = true; }
    }
    if (fp) for (const [id, at] of Object.entries(seen)) if (typeof at === "number") { seen[id] = fp; changed = true; }
    if (changed) { const sj = JSON.stringify(seen); localStorage.setItem(SEEN_KEY, sj); backupTweakState(SEEN_KEY, sj); }
  } catch { /* best effort */ }
}

/** Tweaks this PC cannot apply, including results of the latest saved run. */
export function readNotApplicableTweakIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  const all = merge(readStored(), readRunItems());
  // A changeable skip stored on a different PC (new GPU, adapter, motherboard, Windows build): queue it once more.
  const seen = readSeen(), fp = pcFingerprint();
  for (const [id, msg] of Object.entries(all)) if (recheckDue(msg, seen[id], fp)) delete all[id];
  return new Set(Object.keys(all));
}
