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
      String.raw`foreach ($item in (@() + ${list})) { foreach ($name in @(('${id}_' + $__ogPlan + '_' + $item[1]), ('${id}_' + $item[1]))) { $prev = (Get-ItemProperty -Path $__ogUndoKey -Name $name -ErrorAction Ignore).$name; if ($null -ne $prev) { powercfg -setacvalueindex SCHEME_CURRENT $item[0] $item[1] $prev; Remove-ItemProperty -Path $__ogUndoKey -Name $name -ErrorAction Ignore; break } } }`,
      `powercfg -setactive SCHEME_CURRENT`,
      `Write-Host "[OK] ${tweak.label} restored to the value this PC had before" -ForegroundColor Green`,
    ],
  };
}
