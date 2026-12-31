// CPU power-setting tweaks. Each one records the previous AC value in
// HKCU\Software\OptiGods\PowerUndo so Undo restores what this PC had, and each
// one verifies the new value by reading it back from powercfg.
const PROCESSOR_SUBGROUP = "54533251-82be-4824-96c1-47b60b740d00";

interface PowerSetting { subgroup: string; setting: string; value: number; label: string }
interface CpuPowerTweak { label: string; settings: PowerSetting[] }

export const CPU_POWER_TWEAKS: Record<string, CpuPowerTweak> = {
  // Energy Performance Preference 0 = favour performance over efficiency.
  CpuEppPerformance: {
    label: "Energy Performance Preference = Performance",
    settings: [{ subgroup: PROCESSOR_SUBGROUP, setting: "36687f9e-e3a5-4dbf-b1dc-15eb381c6863", value: 0, label: "Energy Performance Preference" }],
  },
  // Ramp up after a 10% load instead of the default threshold, in one interval.
  CpuFastRampUp: {
    label: "CPU ramps to full speed on the first busy interval",
    settings: [
      { subgroup: PROCESSOR_SUBGROUP, setting: "06cadf0e-64ed-448a-8927-ce7bf90eb35d", value: 10, label: "Performance increase threshold" },
      { subgroup: PROCESSOR_SUBGROUP, setting: "984cf492-3bed-4488-a8f9-4286c97bf5aa", value: 1, label: "Performance increase time" },
    ],
  },
  // 1 = Active cooling: fan speeds up before the CPU slows down.
  CpuActiveCooling: {
    label: "System cooling policy = Active",
    settings: [{ subgroup: PROCESSOR_SUBGROUP, setting: "94d3a615-a899-4ac5-ae2b-e4d8f634367f", value: 1, label: "System cooling policy" }],
  },
  // The four below are documented Windows power settings kept as manual
  // options. No FPS gain has been measured for any of them, so nothing
  // recommends them or adds them to a preset.
  // 2 = Aggressive boost mode.
  CpuBoostModeAggressive: {
    label: "Processor performance boost mode = Aggressive",
    settings: [{ subgroup: PROCESSOR_SUBGROUP, setting: "be337238-0d82-4146-a960-4f3749d470c7", value: 2, label: "Processor performance boost mode" }],
  },
  // Stops Windows asking for a lower clock on light load. It does not switch
  // idle states off and does not raise the boost clocks the processor reaches.
  CpuIdleMin100: {
    label: "Minimum processor state = 100%",
    settings: [{ subgroup: PROCESSOR_SUBGROUP, setting: "893dee8e-2bef-41e0-89c6-b55d0929964c", value: 100, label: "Minimum processor state" }],
  },
  AmdCpuPowerPinMax: {
    label: "Minimum and maximum processor state = 100%",
    settings: [
      { subgroup: PROCESSOR_SUBGROUP, setting: "bc5038f7-23e0-4960-96da-33abaf5935ec", value: 100, label: "Maximum processor state" },
      { subgroup: PROCESSOR_SUBGROUP, setting: "893dee8e-2bef-41e0-89c6-b55d0929964c", value: 100, label: "Minimum processor state" },
    ],
  },
  // 1 = Single: after load drops, Windows lowers the requested speed one step
  // at a time. The Opti Gods Power Plan already uses this value.
  AmdCpuCStatePolicy: {
    label: "Processor performance decrease policy = Single",
    settings: [{ subgroup: PROCESSOR_SUBGROUP, setting: "40fbefc7-2e9d-4d25-a185-0cfd8574bac6", value: 1, label: "Processor performance decrease policy" }],
  },
};
const HELPER = String.raw`
function Get-OgAcIndex($sub, $set) {
  # /qh also lists settings Windows hides by default (Energy Performance Preference, cooling policy, ramp-up).
  $q = (powercfg /qh SCHEME_CURRENT $sub $set 2>$null | Out-String)
  $global:LASTEXITCODE = 0
  # The last two 0x values are the current AC and DC index on every Windows language (the labels are translated).
  $m = [regex]::Matches($q, '0x[0-9a-fA-F]{8}')
  if ($m.Count -ge 2) { return [Convert]::ToInt32($m[$m.Count - 2].Value, 16) }
  return $null
}
$__ogUndoKey = 'HKCU:\Software\OptiGods\PowerUndo'
# Each power plan keeps its own values, so the saved previous value is tied to the plan it came from.
$__ogPlan = [regex]::Match((powercfg /getactivescheme | Out-String), '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}').Value
$global:LASTEXITCODE = 0
`;

export function buildCpuPowerCommand(id: string): string | undefined {
  const tweak = CPU_POWER_TWEAKS[id];
  if (!tweak) return undefined;
  // One ",@(...)" per setting: a plain @(@(...)) with a single setting is flattened by PowerShell, so the loop
  // walked the characters of the GUID (5.2.157 log: "[SKIP] 3 is not exposed", then powercfg "Invalid Parameters").
  const list = tweak.settings.map(s => `$items += ,@('${s.subgroup}','${s.setting}',${s.value},'${s.label}')`).join("\n");
  return String.raw`${HELPER}
$items = @()
${list}
foreach ($item in $items) {
  if ($null -eq (Get-OgAcIndex $item[0] $item[1])) {
    Write-Host ('[SKIP] ' + $item[3] + ' is not exposed by Windows on this PC; nothing was changed.')
    return
  }
}
if (-not (Test-Path $__ogUndoKey)) { New-Item -Path $__ogUndoKey -Force | Out-Null }
foreach ($item in $items) {
  $name = '${id}_' + $__ogPlan + '_' + $item[1]
  if (-not (Get-ItemProperty -Path $__ogUndoKey -Name $name -ErrorAction Ignore)) {
    Set-ItemProperty -Path $__ogUndoKey -Name $name -Value (Get-OgAcIndex $item[0] $item[1]) -Type DWord
  }
  powercfg -setacvalueindex SCHEME_CURRENT $item[0] $item[1] $item[2]
  if ($LASTEXITCODE -ne 0) { throw ('Windows rejected ' + $item[3]) }
}
powercfg -setactive SCHEME_CURRENT
if ($LASTEXITCODE -ne 0) { throw 'Windows could not reactivate the power plan.' }
foreach ($item in $items) {
  $now = Get-OgAcIndex $item[0] $item[1]
  if ($now -ne $item[2]) { throw ($item[3] + ' read back as ' + $now + ', expected ' + $item[2]) }
}
Write-Host "[OK] ${tweak.label} - applied and verified in the active power plan" -ForegroundColor Green`;
}

export function buildCpuPowerUndo(id: string): { label: string; commands: string[] } | undefined {
  const tweak = CPU_POWER_TWEAKS[id];
  if (!tweak) return undefined;
  const list = tweak.settings.map(s => `,@('${s.subgroup}','${s.setting}')`).join(" + ");
  return {
    label: `${tweak.label} -> previous value`,
    commands: [
      String.raw`$__ogUndoKey = 'HKCU:\Software\OptiGods\PowerUndo'`,
      String.raw`$__ogPlan = [regex]::Match((powercfg /getactivescheme | Out-String), '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}').Value; $global:LASTEXITCODE = 0`,
      // Only the active plan's saved value is restored (older builds saved without the plan, so that name is the fallback).
      // Get-ItemPropertyValue still errors on Windows PowerShell 5.1 when the value is missing, so Get-ItemProperty is used.
      String.raw`$__ogRestored = 0; foreach ($item in (@() + ${list})) { foreach ($name in @(('${id}_' + $__ogPlan + '_' + $item[1]), ('${id}_' + $item[1]))) { $prev = (Get-ItemProperty -Path $__ogUndoKey -Name $name -ErrorAction Ignore).$name; if ($null -ne $prev) { powercfg -setacvalueindex SCHEME_CURRENT $item[0] $item[1] $prev; Remove-ItemProperty -Path $__ogUndoKey -Name $name -ErrorAction Ignore; $__ogRestored++; break } } }`,
      // A build before 5.2.214 applied some of these without saving the earlier value. Then nothing is
      // restored: the script says so and stops with an error, so it never prints "Undo complete".
      `if ($__ogRestored -gt 0) { powercfg -setactive SCHEME_CURRENT; Write-Host "[OK] ${tweak.label} restored to the value this PC had before ($__ogRestored of ${tweak.settings.length} saved)" -ForegroundColor Green } else { Write-Host "[NOT UNDONE] No saved earlier value was found for this power plan, so nothing was changed. The tweak was applied by an older Opti Gods version or while another power plan was active. Use Tools and Fixes, Restore Last Working State, to go back." -ForegroundColor Red; if ("$PSCommandPath" -like '*OptiGods-Undo.ps1') { Read-Host ' Press Enter to close' }; throw 'Nothing was undone: no saved earlier value was found for this power plan.' }`,
    ],
  };
}
