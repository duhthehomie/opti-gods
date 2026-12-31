// Process Reducer: what a cleanup measurably did.
//
// Two readings are kept apart on purpose:
//  - Windows' system-wide process total (the number Task Manager shows), read before and after;
//  - the selected process IDs, looked up again in a process list read after the cleanup.
// The total also moves when other apps or Windows start or stop processes, so a drop in the
// total is never credited to the selection. Only a selected process ID that is gone counts.

export function processCountDelta(beforeCount: number | null, afterCount: number | null): number | null {
  if (
    beforeCount === null ||
    afterCount === null ||
    !Number.isFinite(beforeCount) ||
    !Number.isFinite(afterCount)
  ) {
    return null;
  }

  return afterCount - beforeCount;
}

export interface ReducerProcessRef {
  pid: number;
  name: string;
  image_path?: string | null;
}

export interface ReducerCloseResult {
  pid: number;
  name: string;
  ok: boolean;
  message: string;
}

export type ReductionTargetStatus =
  /** Gone after cleanup, and the close request said so. */
  | "closed"
  /** Gone after cleanup, although the close request had reported it still open. */
  | "closed_late"
  /** Still in the process list read after cleanup. */
  | "still_running"
  /** Was no longer running when cleanup started, so this cleanup did not close it. */
  | "already_gone"
  /** No process list came back after cleanup; `exited` repeats the close request's own check. */
  | "unverified";

export interface ReductionTargetOutcome extends ReducerCloseResult {
  status: ReductionTargetStatus;
  /** Best knowledge of whether this selected process is gone. */
  exited: boolean;
}

export interface ProcessReductionSummary {
  /** Windows' system-wide process total before and after; null when Windows did not return it. */
  beforeCount: number | null;
  afterCount: number | null;
  netChange: number | null;
  requested: number;
  /** Selected processes that were running when cleanup started and are gone after it. */
  confirmedClosed: number;
  /** Selected processes that are not confirmed gone. */
  stillRunning: number;
  alreadyGone: number;
  /** New processes of a closed selected app that were not running before cleanup. */
  restarted: ReducerProcessRef[];
  /** The part of the net change the selection does not explain; null without both totals. */
  otherChange: number | null;
  /** True when exits were checked against a process list read after cleanup. */
  verified: boolean;
  outcomes: ReductionTargetOutcome[];
}

const normalizePath = (path: string | null | undefined) => (path ?? "").trim().replace(/\//g, "\\").toLowerCase();

/** Same program: same file name, and the same file path when both paths are known. */
function sameProgram(a: ReducerProcessRef, b: ReducerProcessRef): boolean {
  if (a.name.trim().toLowerCase() !== b.name.trim().toLowerCase()) return false;
  const pathA = normalizePath(a.image_path);
  const pathB = normalizePath(b.image_path);
  return !pathA || !pathB || pathA === pathB;
}

/** A process ID alone is not enough: Windows hands the IDs of ended processes to new ones. */
const isListed = (list: ReducerProcessRef[], target: ReducerProcessRef) =>
  list.some((process) => process.pid === target.pid && sameProgram(process, target));

export function summarizeProcessReduction(input: {
  /** The selected processes, as reviewed before cleanup. */
  targets: ReducerProcessRef[];
  /** One close result per target, matched by process ID. */
  results: ReducerCloseResult[];
  beforeCount: number | null;
  afterCount: number | null;
  /** Process lists read right before and right after cleanup; null when a read failed. */
  beforeProcesses: ReducerProcessRef[] | null;
  afterProcesses: ReducerProcessRef[] | null;
}): ProcessReductionSummary {
  const { targets, results, beforeProcesses, afterProcesses } = input;

  const outcomes = targets.map((target): ReductionTargetOutcome => {
    const result = results.find((entry) => entry.pid === target.pid);
    const base = {
      pid: target.pid,
      name: target.name,
      ok: result?.ok === true,
      message: result?.message ?? "Windows returned no result for this close request.",
    };
    if (!afterProcesses) return { ...base, status: "unverified", exited: base.ok };
    if (isListed(afterProcesses, target)) return { ...base, status: "still_running", exited: false };
    if (beforeProcesses && !isListed(beforeProcesses, target)) return { ...base, status: "already_gone", exited: true };
    return { ...base, status: base.ok ? "closed" : "closed_late", exited: true };
  });

  const closedTargets = targets.filter((_, index) => outcomes[index].exited && outcomes[index].status !== "already_gone");
  const restarted: ReducerProcessRef[] = [];
  if (beforeProcesses && afterProcesses) {
    const knownPids = new Set([...beforeProcesses.map((process) => process.pid), ...targets.map((target) => target.pid)]);
    for (const process of afterProcesses) {
      if (knownPids.has(process.pid)) continue;
      if (closedTargets.some((target) => sameProgram(process, target))) {
        restarted.push({ pid: process.pid, name: process.name, image_path: process.image_path ?? null });
      }
    }
  }

  const netChange = processCountDelta(input.beforeCount, input.afterCount);
  const confirmedClosed = closedTargets.length;
  return {
    beforeCount: input.beforeCount,
    afterCount: input.afterCount,
    netChange,
    requested: targets.length,
    confirmedClosed,
    stillRunning: outcomes.filter((outcome) => !outcome.exited).length,
    alreadyGone: outcomes.filter((outcome) => outcome.status === "already_gone").length,
    restarted,
    otherChange: netChange === null ? null : netChange + confirmedClosed - restarted.length,
    verified: afterProcesses !== null,
    outcomes,
  };
}

/** How long apps that are still shutting down get before one more look. Each entry is one extra look. */
export const CLEANUP_RECHECK_DELAYS_MS = [2000];

/**
 * Reads the process list after a cleanup. While a selected process is still listed, or the read
 * failed, it waits and looks again, once per delay, so an app that needs a moment to shut down is
 * not reported as still running. A failed later read keeps the last list that was read.
 */
export async function readSnapshotAfterCleanup<T extends { processes: ReducerProcessRef[] }>(input: {
  targets: ReducerProcessRef[];
  scan: () => Promise<T | null>;
  wait: (milliseconds: number) => Promise<void>;
  recheckDelaysMs?: number[];
}): Promise<{ snapshot: T | null; looks: number }> {
  const delays = input.recheckDelaysMs ?? CLEANUP_RECHECK_DELAYS_MS;
  let snapshot = await input.scan();
  let looks = 1;
  for (let index = 0; index < delays.length; index += 1) {
    const current = snapshot;
    if (current !== null && !input.targets.some((target) => isListed(current.processes, target))) break;
    await input.wait(delays[index]);
    const next = await input.scan();
    looks += 1;
    if (next !== null) snapshot = next;
  }
  return { snapshot, looks };
}

/** "+3", "−20", "0", or "Unavailable" when the number could not be measured. */
export function formatSignedCount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "Unavailable";
  if (value > 0) return `+${value}`;
  if (value < 0) return `−${Math.abs(value)}`;
  return "0";
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Plain sentences for whatever the four numbers alone do not say. */
export function describeProcessReduction(summary: ProcessReductionSummary): string[] {
  const notes: string[] = [];
  if (summary.stillRunning > 0) {
    notes.push(
      summary.verified
        ? `${summary.stillRunning} selected ${plural(summary.stillRunning, "process is", "processes are")} still running. The reason for each is listed below.`
        : `${summary.stillRunning} selected ${plural(summary.stillRunning, "process was", "processes were")} not confirmed closed. The reason for each is listed below.`,
    );
  }
  if (summary.restarted.length > 0) {
    const names = Array.from(new Set(summary.restarted.map((process) => process.name)));
    const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? " and more" : "");
    notes.push(
      `${summary.restarted.length} new ${plural(summary.restarted.length, "process", "processes")} of a closed app started during cleanup (${shown}). The Windows total counts ${plural(summary.restarted.length, "it", "them")}.`,
    );
  }
  if (summary.alreadyGone > 0) {
    notes.push(
      `${summary.alreadyGone} selected ${plural(summary.alreadyGone, "process", "processes")} had already exited before cleanup started and ${plural(summary.alreadyGone, "is", "are")} not counted as closed by it.`,
    );
  }
  if (summary.otherChange !== null && summary.otherChange !== 0) {
    notes.push(
      `Other apps or Windows processes moved the total by ${formatSignedCount(summary.otherChange)} during cleanup. That part is not from your selection.`,
    );
  }
  if (!summary.verified) {
    notes.push("Windows did not return a process list after cleanup, so exits come from each close request's own check.");
  }
  if (summary.netChange === null) {
    notes.push("Windows did not return its process total, so only the selected apps were checked.");
  }
  return notes;
}

/** What the second look after cleanup adds to a target's close message. Empty when it adds nothing. */
export function describeTargetCheck(outcome: ReductionTargetOutcome): string {
  if (outcome.status === "closed_late") return "Checked again after cleanup: it has exited.";
  if (outcome.status === "already_gone") return "It had already exited before cleanup started.";
  if (outcome.status === "still_running" && outcome.ok) return "Checked again after cleanup: it is still running.";
  return "";
}
