function buildDefenderExclusionCommand(): string {
  return String.raw`$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules'
# An expected, handled error must not stay in the error list: the runner treats leftovers as a failed write.
$errorBaseline = $global:Error.Count
function Clear-ExpectedError { while ($global:Error.Count -gt $errorBaseline) { $global:Error.RemoveAt(0) } }
function Join-Folder([string]$parent, [string]$child) {
  try { return [System.IO.Path]::Combine($parent, $child) } catch { Clear-ExpectedError; return $null }
}
# Only a folder that holds a Call of Duty program file is ever excluded.
$codPrograms = @('cod.exe','Call of Duty Launcher.exe','ModernWarfare.exe','BlackOpsColdWar.exe','Vanguard.exe','BlackOps4.exe','BlackOps3.exe')
function Test-CodFolder([string]$folder) {
  foreach ($sub in @('', '_retail_', 'Content')) {
    $dir = if ($sub) { Join-Folder $folder $sub } else { $folder }
    if (-not $dir) { continue }
    foreach ($program in $codPrograms) {
      $file = Join-Folder $dir $program
      if ($file -and [System.IO.File]::Exists($file)) { return $true }
    }
  }
  return $false
}
$candidates = @()
# 1. Windows uninstall records (Battle.net, Steam and standalone installs).
$gameNames = '(?i)call of duty|modern warfare|black ops|warzone'
foreach ($root in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall')) {
  foreach ($key in @(Get-ChildItem -LiteralPath $root -ErrorAction Ignore)) {
    try {
      if ([string]$key.GetValue('DisplayName') -notmatch $gameNames) { continue }
      $candidates += [string]$key.GetValue('InstallLocation')
      $icon = ([string]$key.GetValue('DisplayIcon')).Trim('"').Split(',')[0]
      if ($icon) {
        $iconFolder = [System.IO.Path]::GetDirectoryName($icon)
        $candidates += $iconFolder
        # Battle.net keeps the game program in a "_retail_" folder inside the game folder.
        if ($iconFolder -and [System.IO.Path]::GetFileName($iconFolder) -ieq '_retail_') { $candidates += [System.IO.Path]::GetDirectoryName($iconFolder) }
      }
    } catch { Clear-ExpectedError }
  }
}
# 2. Every Steam library, read from Steam's own library list.
$steamRoots = @()
foreach ($steamKey in @('HKCU:\Software\Valve\Steam','HKLM:\SOFTWARE\WOW6432Node\Valve\Steam','HKLM:\SOFTWARE\Valve\Steam')) {
  $steam = Get-Item -LiteralPath $steamKey -ErrorAction Ignore
  if (-not $steam) { continue }
  try { $steamRoots += [string]$steam.GetValue('SteamPath'); $steamRoots += [string]$steam.GetValue('InstallPath') } catch { Clear-ExpectedError }
}
$programFilesX86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
if ($programFilesX86) { $steamRoots += Join-Folder $programFilesX86 'Steam' }
$searchFolders = @()
foreach ($steamRoot in $steamRoots) {
  if ([string]::IsNullOrWhiteSpace($steamRoot)) { continue }
  $searchFolders += Join-Folder $steamRoot 'steamapps\common'
  $libraryList = Join-Folder $steamRoot 'steamapps\libraryfolders.vdf'
  if (-not $libraryList -or -not [System.IO.File]::Exists($libraryList)) { continue }
  try {
    foreach ($line in [System.IO.File]::ReadAllLines($libraryList)) {
      if ($line -match '^\s*"path"\s+"(.+)"\s*$') { $searchFolders += Join-Folder ($matches[1].Replace('\\', '\')) 'steamapps\common' }
    }
  } catch { Clear-ExpectedError }
}
# 3. The usual game folders on every fixed drive (Battle.net, Xbox app, Steam).
$drives = @()
try { $drives = @([System.IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq [System.IO.DriveType]::Fixed -and $_.IsReady } | ForEach-Object { $_.RootDirectory.FullName }) } catch { Clear-ExpectedError }
$parents = @('', 'Program Files', 'Program Files (x86)', 'Games', 'Battle.net', 'Battle.net Games', 'Blizzard', 'Blizzard Games', 'Activision', 'XboxGames', 'SteamLibrary\steamapps\common', 'Steam\steamapps\common', 'Program Files (x86)\Steam\steamapps\common', 'Program Files\Steam\steamapps\common')
foreach ($drive in $drives) {
  foreach ($parent in $parents) { $searchFolders += Join-Folder $drive $parent }
  # The Xbox app keeps the name of its game folder on each drive in this small file.
  $gamingRoot = Join-Folder $drive '.GamingRoot'
  try {
    if ($gamingRoot -and [System.IO.File]::Exists($gamingRoot) -and ([System.IO.FileInfo]$gamingRoot).Length -lt 2048) {
      $raw = [System.IO.File]::ReadAllBytes($gamingRoot)
      if ($raw.Length -gt 8) {
        $xboxFolder = [System.Text.Encoding]::Unicode.GetString($raw, 8, $raw.Length - 8).Trim([char]0).Trim()
        if ($xboxFolder -and $xboxFolder -notmatch '[<>:"|?*]') { $searchFolders += Join-Folder $drive $xboxFolder }
      }
    }
  } catch { Clear-ExpectedError }
}
foreach ($folder in $searchFolders) {
  if (-not $folder -or -not [System.IO.Directory]::Exists($folder)) { continue }
  try { $candidates += [System.IO.Directory]::GetDirectories($folder, 'Call of Duty*') } catch { Clear-ExpectedError }
}
# 4. Battle.net's own list of installed games (covers custom install folders).
$productList = Join-Folder $env:ProgramData 'Battle.net\Agent\product.db'
try {
  if ($productList -and [System.IO.File]::Exists($productList) -and ([System.IO.FileInfo]$productList).Length -le 8MB) {
    $text = [System.Text.Encoding]::UTF8.GetString([System.IO.File]::ReadAllBytes($productList))
    foreach ($match in [regex]::Matches($text, '(?i)[A-Z]:[\\/][^\x00-\x1F"<>|?*:]{0,200}?Call of Duty[^\x00-\x1F"<>|?*:\\/]{0,60}')) {
      $value = $match.Value.Replace('/', '\')
      $shortest = $value.LastIndexOf('Call of Duty', [System.StringComparison]::OrdinalIgnoreCase) + 12
      while ($value.Length -ge $shortest) {
        if ([System.IO.Directory]::Exists($value)) { $candidates += $value; break }
        $value = $value.Substring(0, $value.Length - 1)
      }
    }
  }
} catch { Clear-ExpectedError }
# Keep real game folders only: on a local drive, never a drive root or a Windows folder.
$never = @(@($env:SystemRoot, $env:ProgramFiles, $programFilesX86, $env:ProgramData, $env:USERPROFILE) | Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\') })
$found = @()
foreach ($candidate in $candidates) {
  if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
  $folder = $null
  try { $folder = [System.IO.Path]::GetFullPath($candidate.Trim().Trim('"').Replace('/', '\')).TrimEnd('\') } catch { Clear-ExpectedError; continue }
  if ($folder -notmatch '^[A-Za-z]:\\[^\\]') { continue }
  if (@($never | Where-Object { $_ -ieq $folder }).Count -gt 0) { continue }
  if ($folder.StartsWith($env:SystemRoot.TrimEnd('\') + '\', [System.StringComparison]::OrdinalIgnoreCase)) { continue }
  if (-not (Test-CodFolder $folder)) { continue }
  if (@($found | Where-Object { $_ -ieq $folder }).Count -eq 0) { $found += $folder }
}
# A game folder already covers the folders inside it.
$found = @($found | Where-Object { $inner = $_; @($found | Where-Object { $_ -ine $inner -and $inner.StartsWith($_ + '\', [System.StringComparison]::OrdinalIgnoreCase) }).Count -eq 0 })
if (-not $found.Count) { throw "Not for this system: Call of Duty installation folder was not found (checked Windows uninstall records, Steam libraries, Battle.net and the Xbox and game folders of every fixed drive). No exclusion was changed." }
$foundText = $found -join '; '
# Microsoft Defender. Never reinstall, enable or re-enable an antivirus.
$defenderService = Get-Service -Name 'WinDefend' -ErrorAction Ignore
if (-not $defenderService) {
  Write-Output "[SKIP] Microsoft Defender is unavailable or removed on this Windows installation (the WinDefend service does not exist). Call of Duty was found at $foundText. Nothing from Defender scans that folder, so no exclusion is needed. No exclusion was changed."
  return
}
if ($defenderService.Status -ne 'Running') {
  Write-Output "[SKIP] Microsoft Defender is unavailable on this PC (its WinDefend service is $($defenderService.Status), which is normal when another antivirus is installed or Defender was turned off). Call of Duty was found at $foundText. Defender does not scan that folder while it is off, so no exclusion is needed. No exclusion was changed."
  return
}
# Use the inbox Defender module explicitly; a NoProfile host may not have
# auto-loaded its commands.
$defenderModule = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules\Defender\Defender.psd1'
if (Test-Path -LiteralPath $defenderModule) {
  try { Import-Module -Name $defenderModule -ErrorAction Stop } catch { Clear-ExpectedError }
}
$requiredCmdlets = @('Add-MpPreference','Get-MpPreference','Remove-MpPreference')
$missingCmdlets = @($requiredCmdlets | Where-Object { -not (Get-Command -Name $_ -ErrorAction Ignore) })
if ($missingCmdlets.Count -gt 0) {
  Write-Output "[SKIP] Microsoft Defender is unavailable or removed on this Windows installation: its service is active, but its PowerShell commands are missing ($($missingCmdlets -join ', ')), so Opti Gods has no supported way to add the exclusion. Call of Duty was found at $foundText. To exclude it by hand, use Windows Security > Virus and threat protection > Manage settings > Exclusions. No exclusion was changed."
  return
}
try { $initialPreference = Get-MpPreference -ErrorAction Stop; $initialExclusions = @($initialPreference.ExclusionPath | Where-Object { $_ }) }
catch { throw "Could not read Microsoft Defender exclusions: $($_.Exception.Message). No exclusion was changed." }
if (@($initialExclusions | Where-Object { [string]$_ -match '^N/A' }).Count -gt 0) {
  Write-Output "[SKIP] Windows protects the Microsoft Defender exclusion list on this PC (a policy hides it), so an exclusion for $foundText cannot be verified. No exclusion was changed."
  return
}
$added = @()
$errors = @()
foreach ($path in $found) {
  if ($initialExclusions -contains $path) { continue }
  try { Add-MpPreference -ExclusionPath $path -ErrorAction Stop; $added += $path }
  catch { $errors += "$path ($($_.Exception.Message))"; Clear-ExpectedError; continue }
  try {
    $currentPreference = Get-MpPreference -ErrorAction Stop
    if (@($currentPreference.ExclusionPath) -notcontains $path) { $errors += "$path (Defender did not report the exclusion after adding it)" }
  } catch { $errors += "$path (verification failed: $($_.Exception.Message))"; Clear-ExpectedError }
}
if ($errors.Count -gt 0) {
  $rollbackErrors = @()
  foreach ($path in $added) {
    try {
      Remove-MpPreference -ExclusionPath $path -ErrorAction Stop
      $afterRollback = Get-MpPreference -ErrorAction Stop
      if (@($afterRollback.ExclusionPath) -contains $path) { $rollbackErrors += "$path (Defender still reports the exclusion after rollback)" }
    } catch { $rollbackErrors += "$path ($($_.Exception.Message))"; Clear-ExpectedError }
  }
  $rollbackMessage = if ($rollbackErrors.Count -gt 0) { " Rollback needs attention: $($rollbackErrors -join '; ')." } else { " Newly added exclusions were rolled back." }
  throw "Defender exclusions were not fully verified: $($errors -join '; ').$rollbackMessage"
}
Write-Host "[COD] Defender exclusions applied and verified for $($found.Count) detected Call of Duty folder(s): $foundText." -ForegroundColor Green`;
}

/**
 * 5.2.211: PCs under 32 GB keep Windows memory compression. The SysMain
 * service runs it, so the older "disable SysMain / Superfetch" tweaks also
 * switched compression off. This puts both back and saves what the PC had.
 */
function buildLowRamCompressionCommand(): string {
  return String.raw`$ErrorActionPreference = 'Stop'
# A handled error must not stay in the error list: the runner treats leftovers as a failed write.
$errorBaseline = $global:Error.Count
function Clear-ExpectedError { while ($global:Error.Count -gt $errorBaseline) { $global:Error.RemoveAt(0) } }
$ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).TotalPhysicalMemory / 1GB)
if ($ramGB -ge 32) { throw "Not for this system: this PC has $ramGB GB of RAM, and this tweak is only for PCs with less than 32 GB. Nothing was changed." }
$service = Get-Service -Name 'SysMain' -ErrorAction Ignore
if (-not $service) {
  Write-Host '[SKIP] The SysMain service is not present on this Windows installation, so Windows cannot run memory compression here. Nothing was changed.'
  return
}
if (@(@('Get-MMAgent','Enable-MMAgent') | Where-Object { -not (Get-Command -Name $_ -ErrorAction Ignore) }).Count -gt 0) {
  Write-Host '[SKIP] Windows does not expose the memory compression setting on this installation (its MMAgent commands are missing). Nothing was changed.'
  return
}
$startMode = (Get-CimInstance Win32_Service -Filter "Name='SysMain'" -ErrorAction Stop).StartMode
$wasRunning = $service.Status -eq 'Running'
$compressionBefore = $false
if ($wasRunning) {
  try { $compressionBefore = [bool](Get-MMAgent -ErrorAction Stop).MemoryCompression }
  catch {
    $reason = $_.Exception.Message
    Clear-ExpectedError
    Write-Host "[INFO] Windows reported: $reason"
    Write-Host '[SKIP] Windows does not expose the memory compression setting on this installation: the SysMain service is active, but Windows did not answer the memory compression query. Nothing was changed.'
    return
  }
}
if ($startMode -eq 'Auto' -and $wasRunning -and $compressionBefore) {
  Write-Host "[OK] Memory compression is already on and the SysMain service that runs it starts with Windows ($ramGB GB RAM). Nothing needed changing." -ForegroundColor Green
  return
}
# Save what this PC had, once, so Undo can put it back.
$undoKey = 'HKCU:\Software\OptiGods\MemoryUndo'
if (-not (Test-Path -LiteralPath $undoKey)) { New-Item -Path $undoKey -Force | Out-Null }
$savedNow = $false
if (-not (Get-ItemProperty -LiteralPath $undoKey -Name 'SysMainStartMode' -ErrorAction Ignore)) {
  $savedNow = $true
  Set-ItemProperty -LiteralPath $undoKey -Name 'SysMainStartMode' -Value $startMode -Type String
  Set-ItemProperty -LiteralPath $undoKey -Name 'SysMainWasRunning' -Value ([int]$wasRunning) -Type DWord
  Set-ItemProperty -LiteralPath $undoKey -Name 'MemoryCompression' -Value ([int]$compressionBefore) -Type DWord
}
$previousType = if ($startMode -eq 'Auto') { 'Automatic' } elseif ($startMode -eq 'Disabled') { 'Disabled' } else { 'Manual' }
# Puts the service back the way this PC had it when the change cannot be completed.
function Restore-SysMain {
  try {
    if (-not $wasRunning -and (Get-Service -Name 'SysMain' -ErrorAction Stop).Status -eq 'Running') { Stop-Service -Name 'SysMain' -Force -ErrorAction Stop }
    Set-Service -Name 'SysMain' -StartupType $previousType -ErrorAction Stop
    return 'The previous SysMain service setting was restored.'
  } catch {
    $problem = $_.Exception.Message
    Clear-ExpectedError
    return "The previous SysMain service setting was not fully restored ($problem)."
  }
}
if ($startMode -ne 'Auto') { Set-Service -Name 'SysMain' -StartupType Automatic -ErrorAction Stop }
if (-not $wasRunning) {
  try { Start-Service -Name 'SysMain' -ErrorAction Stop }
  catch {
    $reason = $_.Exception.Message
    Clear-ExpectedError
    $restored = Restore-SysMain
    Write-Host "[INFO] Windows reported: $reason"
    Write-Host "[SKIP] The SysMain service did not start on this Windows installation, so memory compression is unavailable or removed here. $restored"
    return
  }
}
# The setting is served by SysMain; give a service that has just started a few seconds.
$agent = $null
$reason = ''
for ($attempt = 1; $attempt -le 6 -and -not $agent; $attempt++) {
  try { $agent = Get-MMAgent -ErrorAction Stop }
  catch { $reason = $_.Exception.Message; Clear-ExpectedError; Start-Sleep -Seconds 1 }
}
if (-not $agent) {
  $restored = Restore-SysMain
  Write-Host "[INFO] Windows reported: $reason"
  Write-Host "[SKIP] Windows does not expose the memory compression setting on this installation: the SysMain service is active, but Windows did not answer the memory compression query. $restored"
  return
}
# With the service stopped the setting could not be read earlier; it can now, so Undo gets the real value.
if ($savedNow -and -not $wasRunning) { Set-ItemProperty -LiteralPath $undoKey -Name 'MemoryCompression' -Value ([int][bool]$agent.MemoryCompression) -Type DWord }
try {
  if (-not $agent.MemoryCompression) { Enable-MMAgent -MemoryCompression -ErrorAction Stop }
  $modeNow = (Get-CimInstance Win32_Service -Filter "Name='SysMain'" -ErrorAction Stop).StartMode
  $statusNow = (Get-Service -Name 'SysMain' -ErrorAction Stop).Status
  $compressionNow = [bool](Get-MMAgent -ErrorAction Stop).MemoryCompression
  if ($modeNow -ne 'Auto' -or $statusNow -ne 'Running' -or -not $compressionNow) {
    throw "Windows did not keep the change (SysMain startup reads $modeNow, the service is $statusNow and memory compression reads $compressionNow)."
  }
} catch {
  $reason = $_.Exception.Message
  Clear-ExpectedError
  $restored = Restore-SysMain
  throw "Memory compression was not turned on: $reason $restored"
}
Write-Host "[OK] Memory compression is on and the SysMain service that runs it now starts with Windows ($ramGB GB RAM)." -ForegroundColor Green`;
}

/** Undo for MemLowRamCompression: back to the saved service setting and compression state. */
export const LOW_RAM_COMPRESSION_UNDO: { label: string; commands: string[] } = {
  label: "SysMain service and memory compression -> previous setting",
  commands: [
    String.raw`$undoKey = 'HKCU:\Software\OptiGods\MemoryUndo'; $saved = Get-ItemProperty -LiteralPath $undoKey -ErrorAction Ignore; if (-not $saved -or -not $saved.SysMainStartMode) { Write-Host '[INFO] No saved setting was found for this tweak, so nothing was changed.' -ForegroundColor Yellow } else { if ($saved.MemoryCompression -eq 0 -and (Get-Service -Name 'SysMain' -ErrorAction Ignore).Status -eq 'Running' -and (Get-Command -Name Disable-MMAgent -ErrorAction Ignore)) { Disable-MMAgent -MemoryCompression -ErrorAction Stop }; $type = if ($saved.SysMainStartMode -eq 'Auto') { 'Automatic' } elseif ($saved.SysMainStartMode -eq 'Disabled') { 'Disabled' } else { 'Manual' }; Set-Service -Name 'SysMain' -StartupType $type -ErrorAction Stop; if ($saved.SysMainWasRunning -eq 0) { Stop-Service -Name 'SysMain' -Force -ErrorAction Stop }; Remove-Item -LiteralPath $undoKey -Recurse -Force -ErrorAction Stop; Write-Host "[OK] SysMain startup is back to $type and memory compression is back to its previous setting." -ForegroundColor Green }`,
  ],
};

function buildPowerPlanCommand(id: string): string {
      const label = id === "IntelOldGenPowerOpt" ? "Intel 4th-8th Gen" : "Processor state";
      return String.raw`$ErrorActionPreference = 'Stop'
    # The last two 0x values powercfg prints are the current AC and DC index on every
    # Windows language; the labels in front of them are translated.
    function Get-OgAcValue([string]$text) {
      $found = [regex]::Matches($text, '0x[0-9a-fA-F]{8}')
      if ($found.Count -ge 2) { return [Convert]::ToUInt32($found[$found.Count - 2].Value, 16) }
      return $null
    }
    $settings = @(
      @{ Name = 'PROCTHROTTLEMIN'; Value = 100 },
      @{ Name = 'PROCTHROTTLEMAX'; Value = 100 }
    )
    $originalValues = @{}
    foreach ($setting in $settings) {
      $query = & powercfg.exe /query SCHEME_CURRENT SUB_PROCESSOR $setting.Name 2>&1
      $queryExit = $LASTEXITCODE
      $queryText = [string]::Join(' ', @($query | ForEach-Object { "$_" }))
      $queryValue = Get-OgAcValue $queryText
      if ($queryExit -ne 0 -or $null -eq $queryValue) {
        throw "Not for this system: ${label} power settings unavailable on scheme SCHEME_CURRENT ($($setting.Name)); no values were changed. $queryText"
      }
      $originalValues[$setting.Name] = $queryValue
    }
    # Keep the earlier values so Undo can put them back. One saved value per power plan; the first one wins.
    $undoKey = 'HKCU:\Software\OptiGods\PowerUndo'
    $undoPlan = [regex]::Match((& powercfg.exe /getactivescheme 2>&1 | Out-String), '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}').Value
    if (-not (Test-Path -LiteralPath $undoKey)) { New-Item -Path $undoKey -Force | Out-Null }
    foreach ($setting in $settings) {
      $undoName = '${id}_' + $undoPlan + '_' + $setting.Name
      if ($null -eq (Get-ItemProperty -LiteralPath $undoKey -Name $undoName -ErrorAction Ignore)) {
        Set-ItemProperty -LiteralPath $undoKey -Name $undoName -Value ([int]$originalValues[$setting.Name]) -Type DWord
      }
    }
    $errors = @()
    foreach ($setting in $settings) {
      $output = & powercfg.exe /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR $setting.Name $setting.Value 2>&1
      $exitCode = $LASTEXITCODE
      if ($exitCode -ne 0) {
        $detail = [string]::Join(' ', @($output | ForEach-Object { "$_" })).Trim()
        $errors += "$($setting.Name) (powercfg exit $($exitCode): $detail)"
        continue
      }
      $check = & powercfg.exe /query SCHEME_CURRENT SUB_PROCESSOR $setting.Name 2>&1
      $checkExit = $LASTEXITCODE
      $checkText = [string]::Join(' ', @($check | ForEach-Object { "$_" }))
      $checkValue = Get-OgAcValue $checkText
      if ($checkExit -ne 0 -or $null -eq $checkValue) {
        $errors += "$($setting.Name) (read-back failed: $checkText)"
      } elseif ($checkValue -ne [uint32]$setting.Value) {
        $errors += "$($setting.Name) (verification expected $($setting.Value), read $checkValue)"
      }
    }
    if ($errors.Count -eq 0) {
      $activation = & powercfg.exe /setactive SCHEME_CURRENT 2>&1
      $activationExit = $LASTEXITCODE
      if ($activationExit -ne 0) {
        $detail = [string]::Join(' ', @($activation | ForEach-Object { "$_" })).Trim()
        $errors += "activate SCHEME_CURRENT (powercfg exit $($activationExit): $detail)"
      }
    }
    if ($errors.Count -gt 0) {
      $rollbackErrors = @()
      foreach ($setting in $settings) {
        $previous = $originalValues[$setting.Name]
        $restore = & powercfg.exe /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR $setting.Name $previous 2>&1
        $restoreExit = $LASTEXITCODE
        if ($restoreExit -ne 0) {
          $detail = [string]::Join(' ', @($restore | ForEach-Object { "$_" })).Trim()
          $rollbackErrors += "$($setting.Name) restore (powercfg exit $($restoreExit): $detail)"
          continue
        }
        $restoreCheck = & powercfg.exe /query SCHEME_CURRENT SUB_PROCESSOR $setting.Name 2>&1
        $restoreCheckExit = $LASTEXITCODE
        $restoreText = [string]::Join(' ', @($restoreCheck | ForEach-Object { "$_" }))
        $restoreValue = Get-OgAcValue $restoreText
        if ($restoreCheckExit -ne 0 -or $null -eq $restoreValue) {
          $rollbackErrors += "$($setting.Name) restore verification failed ($restoreText)"
        } elseif ($restoreValue -ne [uint32]$previous) {
          $rollbackErrors += "$($setting.Name) restore verification failed (expected $previous, read $restoreValue)"
        }
      }
      $restoreActive = & powercfg.exe /setactive SCHEME_CURRENT 2>&1
      $restoreActiveExit = $LASTEXITCODE
      if ($restoreActiveExit -ne 0) { $rollbackErrors += "active plan restore (powercfg exit $restoreActiveExit)" }
      $rollbackMessage = if ($rollbackErrors.Count -gt 0) { " Rollback needs attention: $($rollbackErrors -join '; ')." } else { " Original power values and active plan were restored." }
      throw "${label} power-plan operation failed: $($errors -join '; ').$rollbackMessage"
    }
    Write-Host "[${label}] Minimum and maximum processor state set to 100% in the active power plan and verified. The power plan was not switched. The earlier values were saved for Undo." -ForegroundColor Green`;
    }

/** Undo for the two tweaks served by buildPowerPlanCommand: restores the saved minimum and maximum processor state. */
export const PROCESSOR_LIMIT_TWEAK_IDS = ["IntelOldGenPowerOpt", "Cod3500PowerPlan"] as const;
export function buildProcessorLimitUndo(id: string): { label: string; commands: string[] } {
  return {
    label: "Minimum and maximum processor state -> previous values",
    commands: [
      String.raw`$__ogUndoKey = 'HKCU:\Software\OptiGods\PowerUndo'`,
      String.raw`$__ogPlan = [regex]::Match((powercfg /getactivescheme | Out-String), '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}').Value; $global:LASTEXITCODE = 0`,
      String.raw`$__ogRestored = 0; foreach ($alias in @('PROCTHROTTLEMIN','PROCTHROTTLEMAX')) { $name = '${id}_' + $__ogPlan + '_' + $alias; $prev = (Get-ItemProperty -Path $__ogUndoKey -Name $name -ErrorAction Ignore).$name; if ($null -ne $prev) { powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR $alias $prev; Remove-ItemProperty -Path $__ogUndoKey -Name $name -ErrorAction Ignore; $__ogRestored++ } }`,
      // A build before 5.2.214 applied this without saving the earlier values. Then nothing is restored:
      // the script says so and stops with an error, so it never prints "Undo complete".
      `if ($__ogRestored -gt 0) { powercfg /setactive SCHEME_CURRENT; Write-Host "[OK] Minimum and maximum processor state restored to the values this PC had before ($__ogRestored of 2 saved)" -ForegroundColor Green } else { Write-Host "[NOT UNDONE] No saved earlier value was found for this power plan, so nothing was changed. The tweak was applied by an older Opti Gods version or while another power plan was active. Use Tools and Fixes, Restore Last Working State, to go back." -ForegroundColor Red; if ("$PSCommandPath" -like '*OptiGods-Undo.ps1') { Read-Host ' Press Enter to close' }; throw 'Nothing was undone: no saved earlier value was found for this power plan.' }`,
    ],
  };
}

function buildSearchIndexerCommand(): string {
  return String.raw`$ErrorActionPreference = 'Stop'
$service = Get-Service -Name 'WSearch' -ErrorAction SilentlyContinue
if (-not $service) { throw "Not for this system: Windows Search (WSearch) is not installed; no service setting was changed." }
$initialService = Get-Service -Name 'WSearch' -ErrorAction Stop
$initialServiceState = $initialService.Status.ToString()
if ($initialServiceState -notin @('Running','Stopped')) {
  throw "Windows Search is currently $initialServiceState; wait for the service to settle and try again. No setting was changed."
}
$initialConfig = Get-CimInstance -ClassName Win32_Service -Filter "Name='WSearch'" -ErrorAction Stop
if (-not $initialConfig) { throw "Not for this system: Windows Search service configuration is unavailable; no service setting was changed." }
$initialStartMode = [string]$initialConfig.StartMode
$initiallyRunning = $initialServiceState -eq 'Running'
if ($initialStartMode -notin @('Auto','Manual','Disabled')) {
  throw "Windows Search has unsupported startup mode '$initialStartMode'; no service setting was changed."
}
if ($initialStartMode -eq 'Disabled' -and -not $initiallyRunning) {
  Write-Host "[OK] Windows Search is already disabled and verified." -ForegroundColor Green
  return
}
try {
  Set-Service -Name 'WSearch' -StartupType Disabled -ErrorAction Stop
  if ($initiallyRunning) {
    Stop-Service -Name 'WSearch' -Force -ErrorAction Stop
    $deadline = (Get-Date).AddSeconds(20)
    do {
      Start-Sleep -Milliseconds 250
      $currentState = (Get-Service -Name 'WSearch' -ErrorAction Stop).Status.ToString()
    } while ($currentState -ne 'Stopped' -and (Get-Date) -lt $deadline)
    if ($currentState -ne 'Stopped') { throw "WSearch did not stop within 20 seconds (current state: $currentState)." }
  }
  $verifiedService = Get-Service -Name 'WSearch' -ErrorAction Stop
  $verifiedConfig = Get-CimInstance -ClassName Win32_Service -Filter "Name='WSearch'" -ErrorAction Stop
  if ($verifiedService.Status -ne 'Stopped' -or $verifiedConfig.StartMode -ne 'Disabled') {
    throw "Windows did not confirm the requested state (startup: $($verifiedConfig.StartMode), service: $($verifiedService.Status))."
  }
  Write-Host "[OK] Windows Search indexing is disabled and verified. Re-enable it with the Windows Search Indexing Recovery fix." -ForegroundColor Green
} catch {
  $operationError = $_.Exception.Message
  $rollbackErrors = @()
  $restoreStartType = switch ($initialStartMode) {
    'Auto' { 'Automatic' }
    'Manual' { 'Manual' }
    'Disabled' { 'Disabled' }
    default { $null }
  }
  if ($null -eq $restoreStartType) {
    $rollbackErrors += "Original startup mode '$initialStartMode' is not supported by the recovery path"
  } else {
    try { Set-Service -Name 'WSearch' -StartupType $restoreStartType -ErrorAction Stop }
    catch { $rollbackErrors += "startup mode restore ($($_.Exception.Message))" }
    if ($initiallyRunning) {
      try {
        $restoredState = (Get-Service -Name 'WSearch' -ErrorAction Stop).Status.ToString()
        if ($restoredState -ne 'Running') {
          Start-Service -Name 'WSearch' -ErrorAction Stop
          $deadline = (Get-Date).AddSeconds(20)
          do {
            Start-Sleep -Milliseconds 250
            $restoredState = (Get-Service -Name 'WSearch' -ErrorAction Stop).Status.ToString()
          } while ($restoredState -ne 'Running' -and (Get-Date) -lt $deadline)
        }
        if ($restoredState -ne 'Running') { $rollbackErrors += "original running state was not restored (current state: $restoredState)" }
      } catch { $rollbackErrors += "running state restore ($($_.Exception.Message))" }
    }
    try {
      $restoredService = Get-Service -Name 'WSearch' -ErrorAction Stop
      $restoredConfig = Get-CimInstance -ClassName Win32_Service -Filter "Name='WSearch'" -ErrorAction Stop
      if ($restoredConfig.StartMode -ne $initialStartMode) { $rollbackErrors += "startup verification expected $initialStartMode, read $($restoredConfig.StartMode)" }
      if ($initiallyRunning -and $restoredService.Status -ne 'Running') { $rollbackErrors += "running-state verification read $($restoredService.Status)" }
      if (-not $initiallyRunning -and $restoredService.Status -ne 'Stopped') { $rollbackErrors += "stopped-state verification read $($restoredService.Status)" }
    } catch { $rollbackErrors += "state verification ($($_.Exception.Message))" }
  }
  $rollbackMessage = if ($rollbackErrors.Count -gt 0) { " Rollback needs attention: $($rollbackErrors -join '; ')." } else { " Original WSearch startup mode and state were restored." }
  throw "Windows Search was not disabled: $operationError.$rollbackMessage"
}`;
}

function buildOptiGods3500PlanCommand(): string {
  return String.raw`$ErrorActionPreference = 'Stop'
$plan = '6a93ec26-284d-4943-9fc4-c9616def55c6'
$template = 'e9a42b02-d5df-448d-aa00-03f14749eb61'
$listing = & powercfg.exe /list 2>&1
if ($LASTEXITCODE -ne 0) { throw "Windows could not list power plans: $listing" }
if ([string]$listing -notmatch [regex]::Escape($plan)) {
  $existingPlan = @($listing | Where-Object { $_ -match '(?i)(Revision - Ultra Performance|Opti Gods Power Plan)' } | Select-Object -First 1)
  if ($existingPlan.Count -gt 0) {
    $match = [regex]::Match([string]$existingPlan[0], '[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}')
    if (-not $match.Success) { throw "Windows listed an Opti Gods power plan without a readable identifier: $($existingPlan[0])" }
    $plan = $match.Value
  } else {
    $created = $null
    $createdPlan = $null
    foreach ($source in @($template, 'SCHEME_CURRENT')) {
      $created = & powercfg.exe /duplicatescheme $source 2>&1
      if ($LASTEXITCODE -ne 0) { continue }
      $createdId = [regex]::Match([string]$created, '[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}')
      if ($createdId.Success) { $createdPlan = $createdId.Value; break }
    }
    if (-not $createdPlan) { throw "Windows could not create and identify the Opti Gods Power Plan: $created" }
    $plan = $createdPlan
  }
}
$listing = & powercfg.exe /list 2>&1
if ($LASTEXITCODE -ne 0 -or [string]$listing -notmatch [regex]::Escape($plan)) {
  throw "Windows did not verify that the Opti Gods Power Plan is available."
}
$renamed = & powercfg.exe /changename $plan 'Opti Gods Power Plan' 'Opti Gods gaming power plan.' 2>&1
if ($LASTEXITCODE -ne 0) { throw "Windows could not label the Opti Gods Power Plan: $renamed" }
$activated = & powercfg.exe /setactive $plan 2>&1
if ($LASTEXITCODE -ne 0) { throw "Windows could not activate the Opti Gods Power Plan: $activated" }
$active = & powercfg.exe /getactivescheme 2>&1
if ($LASTEXITCODE -ne 0 -or [string]$active -notmatch [regex]::Escape($plan)) {
  throw "Windows did not verify the Opti Gods Power Plan as active: $active"
}
Write-Host "[OK] Opti Gods Power Plan active and verified. No voltage, boost limit or core pinning setting was changed." -ForegroundColor Green`;
}


export function buildSafeWindowsCommandOverride(id: string): string | undefined {
  if (id === "FiveM1650VRAMBudget") return String.raw`$ErrorActionPreference = 'Stop'
$dir = "$env:USERPROFILE\Documents\Rockstar Games\GTA V"
New-Item -Path $dir -ItemType Directory -Force | Out-Null
$path = Join-Path $dir 'commandline.txt'
$before = if (Test-Path -LiteralPath $path) { [string](Get-Content -LiteralPath $path -Raw -ErrorAction Stop) } else { '' }
$updated = [regex]::Replace($before, '(?i)(?<!\S)-availablevidmem\s+\S+', '').Trim()
$updated = [regex]::Replace($updated, '(?i)(?<!\S)-percentvidmem\s+\S+', '').Trim()
$updated = ($updated + ' -availablevidmem 4096 -percentvidmem 100').Trim()
Set-Content -LiteralPath $path -Value $updated -Encoding ASCII -ErrorAction Stop
$actual = Get-Content -LiteralPath $path -Raw -ErrorAction Stop
if ($actual -notmatch '(?i)(?<!\S)-availablevidmem\s+4096(?:\s|$)' -or $actual -notmatch '(?i)(?<!\S)-percentvidmem\s+100(?:\s|$)') {
  Set-Content -LiteralPath $path -Value $before -Encoding ASCII -ErrorAction Stop
  throw 'The VRAM command-line values failed readback; the previous contents were restored.'
}
Write-Output '[VRAM] commandline.txt values written and read back: availablevidmem=4096, percentvidmem=100. Game consumption is not verified by this file check.'`;
  if (["SetHighPerformancePlan", "FiveM3500PerfPlan", "FiveM5600PowerPlan", "FiveMIntel14PowerPlan"].includes(id)) return buildOptiGods3500PlanCommand();
  if (id === "EnableNvidiaMSIPro") {
        return String.raw`$active = @(Get-PnpDevice -Class Display -ErrorAction Stop | Where-Object { $_.Status -eq 'OK' })
    $nvidia = @($active | Where-Object { $_.FriendlyName -match '(?i)NVIDIA' -and $_.InstanceId -match '(?i)^PCI\\VEN_10DE&' })
    if ($nvidia.Count -ne 1) {
      $names = @($active | ForEach-Object { $_.FriendlyName }) -join ', '
      throw "Not for this system: NVIDIA MSI requires exactly one active PCI NVIDIA display adapter; detected $($nvidia.Count). Active displays: $names. No registry values were changed."
    }
    $gpu = $nvidia[0]
    $msiPath = "HKLM:\SYSTEM\CurrentControlSet\Enum\$($gpu.InstanceId)\Device Parameters\Interrupt Management\MessageSignaledInterruptProperties"
    if (!(Test-Path -LiteralPath $msiPath)) { throw "Windows did not expose an MSI capability path for the NVIDIA adapter ($($gpu.FriendlyName)). No registry values were changed." }
    $before = Get-ItemPropertyValue -LiteralPath $msiPath -Name 'MSISupported' -ErrorAction Stop
    if ($before -notin @(0,1)) { throw "The NVIDIA adapter has an unsupported MSISupported value ($before). No registry values were changed." }
    $priorityPath = "HKLM:\SYSTEM\CurrentControlSet\Enum\$($gpu.InstanceId)\Device Parameters\Interrupt Management\Affinity Policy"
    $oldPriority = $null
    if (Test-Path -LiteralPath $priorityPath) {
      $priorityKey = Get-Item -LiteralPath $priorityPath -ErrorAction Stop
      if ($priorityKey.GetValueNames() -contains 'DevicePriority') {
        if ($priorityKey.GetValueKind('DevicePriority') -ne [Microsoft.Win32.RegistryValueKind]::DWord) { throw 'Existing NVIDIA DevicePriority is not a DWORD. No registry values were changed.' }
        $oldPriority = $priorityKey.GetValue('DevicePriority')
      }
    }
    try {
      Set-ItemProperty -LiteralPath $msiPath -Name 'MSISupported' -Value 1 -Type DWord -Force -ErrorAction Stop
      New-Item -Path $priorityPath -Force -ErrorAction Stop | Out-Null
      New-ItemProperty -LiteralPath $priorityPath -Name 'DevicePriority' -Value 3 -PropertyType DWord -Force -ErrorAction Stop | Out-Null
      if ((Get-ItemPropertyValue -LiteralPath $priorityPath -Name 'DevicePriority' -ErrorAction Stop) -ne 3) {
        throw 'Windows did not verify High priority for the NVIDIA adapter.'
      }
    $after = Get-ItemPropertyValue -LiteralPath $msiPath -Name 'MSISupported' -ErrorAction Stop
    if ($after -ne 1) { throw "Windows did not verify MSISupported=1 for the NVIDIA adapter." }
    } catch {
      $originalError = $_.Exception.Message
      try {
        Set-ItemProperty -LiteralPath $msiPath -Name 'MSISupported' -Value $before -Type DWord -Force -ErrorAction Stop
        if ($null -ne $oldPriority) {
          Set-ItemProperty -LiteralPath $priorityPath -Name 'DevicePriority' -Value $oldPriority -Type DWord -Force -ErrorAction Stop
        } elseif (Test-Path -LiteralPath $priorityPath) {
          $priorityKey = Get-Item -LiteralPath $priorityPath -ErrorAction Stop
          if ($priorityKey.GetValueNames() -contains 'DevicePriority') { Remove-ItemProperty -LiteralPath $priorityPath -Name 'DevicePriority' -ErrorAction Stop }
        }
      } catch { throw "NVIDIA MSI failed: $originalError. Rollback also failed: $($_.Exception.Message)" }
      throw "NVIDIA MSI failed and previous values were restored: $originalError"
    }
    Write-Host "[NVIDIA MSI] Verified MSI enabled and High priority only on $($gpu.FriendlyName). Other display adapters were ignored." -ForegroundColor Green`;
      }
      if (id === "CodDefenderExclusion") return buildDefenderExclusionCommand();
  if (id === "MemLowRamCompression") return buildLowRamCompressionCommand();
  if (id === "IntelOldGenPowerOpt" || id === "FiveM3500PerfPlan" || id === "Cod3500PowerPlan") return buildPowerPlanCommand(id);
  if (id === "DisableSearchIndexing") return buildSearchIndexerCommand();
  return undefined;
}
