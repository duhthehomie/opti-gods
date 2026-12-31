/**
 * Processor facts shared by the scan screen, the recommendation rules, the
 * script layer and their tests. Nothing in this file changes Windows.
 */

export interface DetectedCpuCounts {
  /** Physical cores Windows reports for the processor. */
  cores?: number | null;
  /** Logical processors (hardware threads). */
  threads?: number | null;
  performanceCores?: number | null;
  performanceThreads?: number | null;
  efficiencyCores?: number | null;
  efficiencyThreads?: number | null;
}

export interface CpuLayout {
  cores: number;
  threads: number;
  performanceCores: number;
  performanceThreads: number;
  efficiencyCores: number;
  efficiencyThreads: number;
  /** True when the processor mixes fast cores and efficiency cores. */
  hybrid: boolean;
}

function wholeCount(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * The layout Windows reported, or null when it is missing or does not add up
 * with the plain core and thread counts. It is never derived from the model
 * name and never guessed from a thread count: an i7-14700F is 8 fast cores
 * (16 threads) plus 12 efficiency cores, which no "threads / 2" rule finds.
 */
export function resolveCpuLayout(detected: DetectedCpuCounts): CpuLayout | null {
  const performanceCores = wholeCount(detected.performanceCores);
  const performanceThreads = wholeCount(detected.performanceThreads);
  const efficiencyCores = wholeCount(detected.efficiencyCores);
  const efficiencyThreads = wholeCount(detected.efficiencyThreads);
  if (performanceCores === null || performanceThreads === null || efficiencyCores === null || efficiencyThreads === null) return null;
  if (performanceCores < 1 || performanceThreads < performanceCores) return null;
  if (efficiencyThreads < efficiencyCores || (efficiencyCores === 0) !== (efficiencyThreads === 0)) return null;
  const cores = performanceCores + efficiencyCores;
  const threads = performanceThreads + efficiencyThreads;
  const reportedCores = wholeCount(detected.cores);
  const reportedThreads = wholeCount(detected.threads);
  if (reportedCores !== null && reportedCores !== 0 && reportedCores !== cores) return null;
  if (reportedThreads !== null && reportedThreads !== 0 && reportedThreads !== threads) return null;
  return { cores, threads, performanceCores, performanceThreads, efficiencyCores, efficiencyThreads, hybrid: efficiencyCores > 0 };
}

/** "8 fast + 12 efficiency cores, 28 threads" or "6 cores, 12 threads". */
export function describeCpuLayout(layout: CpuLayout): string {
  const threads = `${layout.threads} thread${layout.threads === 1 ? "" : "s"}`;
  if (!layout.hybrid) return `${layout.cores} core${layout.cores === 1 ? "" : "s"}, ${threads}`;
  return `${layout.performanceCores} fast + ${layout.efficiencyCores} efficiency cores, ${threads}`;
}

/**
 * Ryzen 9 processors with two core groups where AMD's setup has Windows park
 * one group while a game runs (chipset driver, Game Mode, Game Bar and the
 * Balanced power plan). A plan that keeps every core unparked works against
 * that setup. Source for the 9950X / 9900X: reviewers quoting AMD's launch
 * guidance; this was not measured on such a PC here.
 */
export function usesWindowsCoreParkingForGames(cpuName: string | null | undefined): boolean {
  return /\bryzen\s+9\s+(?:79[05]0x3d|99[05]0x3d|99[05]0x)\b/i.test(cpuName ?? "");
}

/**
 * Intel Core generation from the model number in the processor name
 * (i7-14700F -> 14, i5-12400 -> 12, i7-9700K -> 9). Undefined when the name
 * has no i3/i5/i7/i9 model number, which includes Core Ultra.
 */
export function intelCoreGenerationFromName(cpuName: string | null | undefined): number | undefined {
  const model = /\bi[3579]-?(\d{4,5})[a-z]{0,2}\b/i.exec(cpuName ?? "")?.[1];
  if (!model) return undefined;
  return Number(model.length === 5 ? model.slice(0, 2) : model.slice(0, 1));
}

/** Tweaks that switch the power plan away from Balanced or keep every core unparked. */
export const CORE_PARKING_SENSITIVE_TWEAK_IDS: ReadonlySet<string> = new Set([
  "SetHighPerformancePlan", "DisableCoreParking", "Win11ParkingCoreOverride",
]);

export const CORE_PARKING_SETUP_REASON =
  "Not for this PC — this Ryzen 9 relies on Windows parking one core group while a game runs. AMD's setup for it uses the Balanced power plan with Game Mode and Game Bar on; this tweak would work against that.";

/**
 * CPU tweaks retired by the December 2026 audit. Their Windows script always
 * skips and changes nothing; the reason is what the user is shown.
 */
export const RETIRED_CPU_TWEAK_REASONS: Readonly<Record<string, string>> = {
  ProcAffinityFPS:
    "Retired — it pinned games to every second processor thread. That is wrong on processors with one thread per core (it leaves a Ryzen 5 3500 half its cores) and on Intel processors with fast and efficiency cores.",
  FortniteAffinityPhysical:
    "Retired — it pinned the running game to the first half of the processor threads. That is not the set of physical cores: it leaves a Ryzen 5 3500 three of its six cores and leaves out every efficiency core on Intel.",
  FiveM5600CoreAffinity:
    "Retired — a fixed core mask. It reached the FiveM launcher and GTA5.exe but not the FiveM game process, it was lost when the game closed, and no measurement backs it.",
  FiveM3500CoreAffinity:
    "Retired — its core mask covered every core of a Ryzen 5 3500, so the pin changed nothing. It was also lost when the game closed.",
  FiveMi5CoreAffinity:
    "Retired — it pinned the game to the first four processor threads. That only fits an old four-core i5; on anything larger it takes cores away from the game.",
  ProcNUMAAware:
    "Retired — it wrote a 'NUMAAware' value that is not a documented Windows setting. No measured effect.",
  AmdCpuSchedulerHint:
    "Retired — it wrote scheduler values that are not documented Windows settings. No measured effect.",
  AmdCpuCoalescingOff:
    "Retired — it wrote a timer value that is not a documented Windows setting. No measured effect.",
  Zen5SMTSchedulerHint:
    "Retired — it wrote a power value that is not a documented Windows setting. No measured effect.",
  Zen5X3DCachePin:
    "Retired — it wrote a Game Bar value that is not a documented setting. On Ryzen X3D processors the AMD chipset driver and Game Bar choose the cores for games.",
  Zen5CurveOptimizer:
    "Retired — it only printed advice to change voltage offsets in the BIOS. Opti Gods does not recommend voltage or overclocking changes.",
  Zen5PBOScalarLock:
    "Retired — it only printed advice to change boost settings in the BIOS. Opti Gods does not recommend voltage or overclocking changes.",
  Zen5AGESACStatePolicy:
    "Retired — it set the Windows 'processor idle disable' setting to the value it already has by default, so it changed nothing.",
  ArrowAPOOptIn:
    "Retired — it wrote an Intel registry value that is not a documented way to turn on Intel Application Optimization. No measured effect.",
  ArrowThreadDirectorHint:
    "Retired — it wrote a power value that is not a documented Windows setting. No measured effect.",
  ArrowITDTelemetryOff:
    "Retired — it wrote an Intel registry value that is not a documented setting. No measured effect.",
  ArrowEcoreParkPolicy:
    "Retired — it only repeated the core parking tweak for every core, not just efficiency cores, and never checked the result. Disable CPU Core Parking does the same thing and checks it.",
  ArrowLunarLakePowerPlan:
    "Retired — it switched to the standard Windows High performance plan. That is not an Intel Lunar Lake plan, and it replaced the Opti Gods Power Plan.",
};

export const RETIRED_CPU_TWEAK_IDS: ReadonlySet<string> = new Set(Object.keys(RETIRED_CPU_TWEAK_REASONS));

/**
 * CPU power settings that stay available as manual options but are never
 * recommended or added to a preset automatically: none has a measured FPS
 * gain, and a 100% minimum processor state does not raise boost clocks.
 * Each one saves the earlier value so Undo can put it back.
 */
export const MANUAL_ONLY_CPU_TWEAK_IDS: ReadonlySet<string> = new Set([
  "CpuIdleMin100", "CpuBoostModeAggressive", "AmdCpuPowerPinMax", "AmdCpuCStatePolicy",
  // Both set minimum and maximum processor state to 100% in the active plan.
  "IntelOldGenPowerOpt", "Cod3500PowerPlan",
]);
