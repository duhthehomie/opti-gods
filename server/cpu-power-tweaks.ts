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
  $q = (powercfg /q SCHEME_CURRENT $sub $set | Out-String)
  $m = [regex]::Match($q, 'Current AC Power Setting Index:\s*0x([0-9a-fA-F]+)')
  if ($m.Success) { return [Convert]::ToInt32($m.Groups[1].Value, 16) }
  return $null
}
$__ogUndoKey = 'HKCU:\Software\OptiGods\PowerUndo'
`;

export function buildCpuPowerCommand(id: string): string | undefined {
  const tweak = CPU_POWER_TWEAKS[id];
  if (!tweak) return undefined;
  const list = tweak.settings.map(s => `@('${s.subgroup}','${s.setting}',${s.value},'${s.label}')`).join(",");
  return String.raw`${HELPER}
$items = @(${list})
foreach ($item in $items) {
  if ($null -eq (Get-OgAcIndex $item[0] $item[1])) {
    Write-Host ('[SKIP] ' + $item[3] + ' is not exposed by Windows on this PC; nothing was changed.')
    return
  }
}
if (-not (Test-Path $__ogUndoKey)) { New-Item -Path $__ogUndoKey -Force | Out-Null }
foreach ($item in $items) {
  $name = '${id}_' + $item[1]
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
  const list = tweak.settings.map(s => `@('${s.subgroup}','${s.setting}')`).join(",");
  return {
    label: `${tweak.label} -> previous value`,
    commands: [
      String.raw`$__ogUndoKey = 'HKCU:\Software\OptiGods\PowerUndo'`,
      String.raw`foreach ($item in @(${list})) { $prev = Get-ItemPropertyValue -Path $__ogUndoKey -Name ('${id}_' + $item[1]) -ErrorAction Ignore; if ($null -ne $prev) { powercfg -setacvalueindex SCHEME_CURRENT $item[0] $item[1] $prev; Remove-ItemProperty -Path $__ogUndoKey -Name ('${id}_' + $item[1]) -ErrorAction Ignore } }`,
      `powercfg -setactive SCHEME_CURRENT`,
      `Write-Host "[OK] ${tweak.label} restored to the value this PC had before" -ForegroundColor Green`,
    ],
  };
}
