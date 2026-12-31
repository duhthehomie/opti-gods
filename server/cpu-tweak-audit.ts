// CPU tweaks retired by the December 2026 audit. Their Windows script is one
// constant skip line, so nothing can change Windows through them any more.
// Undo entries stay for the values older builds wrote.
import { RETIRED_CPU_TWEAK_IDS } from "../shared/cpu-topology";

export const RETIRED_CPU_TWEAK_SKIP_LINE =
  "[SKIP] Retired by Opti Gods: this CPU action is not a verified performance setting on any PC. No affinity, priority, registry or power setting was changed.";

/** The whole Windows script of a retired CPU tweak; undefined for any other ID. */
export function buildRetiredCpuTweakCommand(id: string): string | undefined {
  if (!RETIRED_CPU_TWEAK_IDS.has(id)) return undefined;
  return `Write-Output '${RETIRED_CPU_TWEAK_SKIP_LINE}'; return`;
}

interface RetiredUndo { label: string; commands: string[] }

const IFEO = "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options";
const list = (items: readonly (string | number)[]) => items.map(item => `'${item}'`).join(",");

/** Removes one PerfOptions value from each game exe; other priority tweaks' values stay. */
const removeIfeoValue = (exes: readonly string[], name: string) =>
  `foreach ($__exe in @(${list(exes)})) { $__k = "${IFEO}\\$__exe\\PerfOptions"; if ((Test-Path -LiteralPath $__k) -and $null -ne (Get-ItemProperty -LiteralPath $__k -Name '${name}' -ErrorAction Ignore)) { Remove-ItemProperty -LiteralPath $__k -Name '${name}' -ErrorAction Stop; $__removed++ } }`;

/** Removes a value only while it still holds exactly what the retired tweak wrote. */
const removeIfWritten = (path: string, name: string, written: readonly number[]) =>
  `$__v = (Get-ItemProperty -LiteralPath '${path}' -Name '${name}' -ErrorAction Ignore).'${name}'; if ($null -ne $__v -and @(${list(written)}) -contains [string]$__v) { Remove-ItemProperty -LiteralPath '${path}' -Name '${name}' -ErrorAction Stop; $__removed++ }`;

const report = (what: string) =>
  `if ($__removed -gt 0) { Write-Host "[OK] ${what} removed ($__removed)." -ForegroundColor Green } else { Write-Host "[INFO] ${what}: nothing this tweak wrote is still present, so nothing was removed." -ForegroundColor DarkYellow }`;

const undo = (label: string, what: string, ...steps: string[]): RetiredUndo => ({
  label,
  commands: ["$__removed = 0", ...steps, report(what)],
});

const KERNEL = "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\kernel";

/**
 * Exact undo for retired tweaks that left a value behind. Shared game priority
 * values are left alone: other priority tweaks write the same ones. Retired
 * tweaks that only pinned a running game or printed advice left nothing.
 */
export const RETIRED_CPU_TWEAK_UNDO: Readonly<Record<string, RetiredUndo>> = {
  ProcAffinityFPS: undo("Game core pinning values removed", "Core pinning values",
    removeIfeoValue(["GTA5.exe", "FiveM.exe", "valorant.exe", "cs2.exe"], "CpuAffinityMask")),
  ProcNUMAAware: undo("NUMAAware values removed", "NUMAAware values",
    removeIfeoValue(["GTA5.exe", "FiveM.exe", "valorant.exe", "cs2.exe", "FortniteClient-Win64-Shipping.exe"], "NUMAAware")),
  AmdCpuSchedulerHint: undo("Scheduler values removed", "Scheduler values",
    removeIfWritten(KERNEL, "SchedulerAssist", [1]),
    removeIfWritten(KERNEL, "HeteroCpuPolicy", [1, 4])),
  AmdCpuCoalescingOff: undo("Timer value removed", "Timer value",
    removeIfWritten("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power", "CoalescingTimerInterval", [0])),
  Zen5SMTSchedulerHint: undo("Power value removed", "Power value",
    removeIfWritten("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power", "HeteroPolicyInEffect", [4])),
  ArrowThreadDirectorHint: undo("Power value removed", "Power value",
    removeIfWritten("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power", "HeteroPolicyInEffect", [5])),
  Zen5X3DCachePin: undo("Game Bar value removed", "Game Bar value",
    removeIfWritten("HKLM:\\SOFTWARE\\Microsoft\\Windows\\GameBar", "PreferredCcd", [0])),
  ArrowAPOOptIn: undo("Intel registry value removed", "Intel registry value",
    removeIfWritten("HKLM:\\SOFTWARE\\Intel\\APO", "Enabled", [1])),
  ArrowITDTelemetryOff: undo("Intel registry value removed", "Intel registry value",
    removeIfWritten("HKLM:\\SOFTWARE\\Intel\\TelemetryService", "Enabled", [0])),
};
