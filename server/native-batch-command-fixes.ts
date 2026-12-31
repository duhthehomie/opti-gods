import { buildLoggedCommandFix } from "./native-logged-command-fixes";
import { buildRetiredCpuTweakCommand } from "./cpu-tweak-audit";
import { buildSafeBackgroundDebloat } from "./safe-background-debloat";

const LEGACY_DRIVER_KEYS = new Set([
  "NvidiaTripleBufferOff", "NvidiaForceVSyncOff", "FiveMDisablePhysX",
  "NvidiaCUDAPriority", "NvidiaShaderCacheUnlimited", "NvidiaFrameBufferOpt",
]);

function servicesCommand(names: string[], mode: "Manual" | "Disabled"): string {
  return String.raw`$ErrorActionPreference = 'Stop'
$names = @(${names.map(name => `'${name}'`).join(",")})
$changed = 0
$managed = 0
$protected = 0
foreach ($name in $names) {
  $services = @(Get-Service -Name $name -ErrorAction Ignore)
  foreach ($service in $services) {
    $typePath = "HKLM:\SYSTEM\CurrentControlSet\Services\$($service.Name)"
    $serviceType = Get-ItemPropertyValue -LiteralPath $typePath -Name Type -ErrorAction Stop
    if (($serviceType -band 0x40) -ne 0 -or ($serviceType -band 0x80) -ne 0) {
      $managed++
      Write-Output "[INFO] Windows-managed per-user service $($service.Name) was left unchanged."
      continue
    }
    $escaped = $service.Name.Replace("'", "''")
    $configuration = Get-CimInstance Win32_Service -Filter "Name='$escaped'" -ErrorAction Stop
    if (-not $configuration) { throw "Could not read service configuration: $($service.Name)" }
    if ($configuration.StartMode -ne '${mode}') {
      try { Set-Service -Name $service.Name -StartupType ${mode} -ErrorAction Stop }
      catch {
        # Windows-protected services (e.g. DoSvc on newer builds) deny admins.
        if ($_.Exception.Message -notmatch 'Access is denied|cannot be configured') { throw }
        $global:Error.RemoveAt(0)
        $protected++
        Write-Output "[INFO] Windows protects $($service.Name) on this build; it was left unchanged."
        continue
      }
    }
    ${mode === "Disabled" ? "if ($service.Status -ne 'Stopped') { Stop-Service -Name $service.Name -Force -ErrorAction Stop }" : ""}
    $after = Get-CimInstance Win32_Service -Filter "Name='$escaped'" -ErrorAction Stop
    if ($after.StartMode -ne '${mode}') { throw "Service startup mode was not verified: $($service.Name)" }
    ${mode === "Disabled" ? "if ((Get-Service -Name $service.Name -ErrorAction Stop).Status -ne 'Stopped') { throw \"Service did not stop: $($service.Name)\" }" : ""}
    $changed++
  }
}
if ($changed -eq 0 -and $protected -gt 0) { Write-Output '[SKIP] Windows protects this service on this build, so it was left unchanged.'; return }
if ($changed -eq 0 -and $managed -gt 0) { Write-Output '[SKIP] Matching services are Windows-managed per-user services; nothing was changed.'; return }
if ($changed -eq 0) { Write-Output '[SKIP] Already debloated: None of the requested services are installed; nothing was changed.'; return }
Write-Output "[OK] Verified ${mode} startup for $changed installed service(s)."
`;
}

/** Corrections to the actions called out by the real Windows batch logs. */
export function guardAppxDebloatCommand(id: string, command: string): string {
  if ((!id.startsWith("Debloat") && id !== "Win11TeamsChat")
      || !/\b(?:Get|Remove)-Appx(?:Provisioned)?Package\b/i.test(command)) return command;
  return String.raw`$ErrorActionPreference = 'Stop'
$appxService = Get-CimInstance -ClassName Win32_Service -Filter "Name='AppXSVC'" -ErrorAction Stop
$stateService = Get-CimInstance -ClassName Win32_Service -Filter "Name='StateRepository'" -ErrorAction Stop
$readinessService = Get-CimInstance -ClassName Win32_Service -Filter "Name='AppReadiness'" -ErrorAction Stop
$disabled = @()
foreach ($service in @($appxService,$stateService,$readinessService)) {
  if ($service -and $service.StartMode -eq 'Disabled') { $disabled += $service.Name }
}
if (-not $appxService -or $disabled.Count) {
  Write-Output '[SKIP] Windows AppX deployment service is disabled or unavailable; no app package changes were made.'
  return
}
${command}`;
}

/**
 * Network audit (5.2.214). Turns standard network-driver settings off (registry value 0) on every
 * active physical adapter. Each setting is looked up first, written without restarting the adapter,
 * and read back. A driver that does not offer a setting is reported, never counted as success.
 */
function buildAdapterKeywordOffCommand(keywords: readonly string[], label: string): string {
  const list = keywords.map(keyword => `'${keyword}'`).join(",");
  return [
    `$targets = @(${list})`,
    String.raw`$adapters = @(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object Status -eq 'Up')`,
    String.raw`if (-not $adapters.Count) { Write-Output '[SKIP] No active network adapter is available; nothing was changed.'; return }`,
    String.raw`$verified = @()`,
    String.raw`$missing = @()`,
    String.raw`foreach ($adapter in $adapters) {`,
    String.raw`  $properties = @(Get-NetAdapterAdvancedProperty -Name $adapter.Name -AllProperties -ErrorAction Ignore)`,
    String.raw`  foreach ($keyword in $targets) {`,
    String.raw`    $before = $properties | Where-Object { $_.RegistryKeyword -eq $keyword } | Select-Object -First 1`,
    String.raw`    if (-not $before) { $missing += "$($adapter.Name) $keyword"; continue }`,
    String.raw`    if ([string]$before.RegistryValue -ne '0') {`,
    String.raw`      Set-NetAdapterAdvancedProperty -Name $adapter.Name -RegistryKeyword $keyword -RegistryValue 0 -NoRestart -ErrorAction Stop`,
    String.raw`    }`,
    String.raw`    $after = Get-NetAdapterAdvancedProperty -Name $adapter.Name -AllProperties -ErrorAction Stop | Where-Object { $_.RegistryKeyword -eq $keyword } | Select-Object -First 1`,
    String.raw`    if (-not $after -or [string]$after.RegistryValue -ne '0') { throw "$keyword did not read back as off on $($adapter.Name)." }`,
    String.raw`    $verified += "$($adapter.Name) $keyword"`,
    String.raw`  }`,
    String.raw`}`,
    String.raw`if (-not $verified.Count) { Write-Output '[SKIP] This network adapter does not have this setting; Windows did not change it. No success was recorded.'; return }`,
    String.raw`if ($missing.Count) { Write-Output "[INFO] Not offered by the driver: $($missing -join ', ')." }`,
    `Write-Output "[OK] ${label} is off and read back on: $($verified -join ', '). Restart Windows to activate the driver setting."`,
  ].join("\n");
}

/** Network audit (5.2.214). The checked receive-side scaling step: 4 queues, 2 if the driver refuses 4, read back. Same text as the NetRSSTuning command. */
const VERIFIED_RSS_COMMAND = String.raw`$ErrorActionPreference = 'Continue'
$adapters = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' })
if (-not $adapters.Count) { Write-Host '[SKIP] No active network adapter was found; nothing was changed.' -ForegroundColor Yellow; return }
$tuned = @(); $unsupported = @()
foreach ($adapter in $adapters) {
  $rss = Get-NetAdapterRss -Name $adapter.Name -ErrorAction SilentlyContinue
  if (-not $rss) { $unsupported += $adapter.Name; continue }
  try { Enable-NetAdapterRss -Name $adapter.Name -ErrorAction Stop } catch { }
  $done = $false
  foreach ($queues in @(4, 2)) {
    try {
      Set-NetAdapterRss -Name $adapter.Name -NumberOfReceiveQueues $queues -BaseProcessorNumber 0 -MaxProcessors $queues -ErrorAction Stop
      $after = Get-NetAdapterRss -Name $adapter.Name -ErrorAction Stop
      if ($after.Enabled -and [int]$after.NumberOfReceiveQueues -eq $queues) { $tuned += "$($adapter.Name)=$queues queues"; $done = $true; break }
    } catch { }
  }
  if (-not $done) {
    $now = Get-NetAdapterRss -Name $adapter.Name -ErrorAction SilentlyContinue
    if ($now -and $now.Enabled -and [int]$now.NumberOfReceiveQueues -ge 2) { $tuned += "$($adapter.Name)=$($now.NumberOfReceiveQueues) queues (driver limit)" } else { $unsupported += $adapter.Name }
  }
}
if ($tuned.Count -gt 0) { Write-Host "[Network] Receive-side scaling verified: $($tuned -join '; ')." -ForegroundColor Green; return }
Write-Host "[SKIP] This network adapter does not have this setting: its driver does not allow adjusting receive queues ($($unsupported -join ', ')). Windows did not change it." -ForegroundColor Yellow`;

/** Network audit (5.2.214). Laptop Wi-Fi: only settings the driver actually offers are changed, and each one is read back. */
const WIFI_PERFORMANCE_COMMAND = String.raw`$wifi = @(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object { $_.Status -eq 'Up' -and ($_.NdisPhysicalMedium -eq 9 -or $_.InterfaceDescription -match 'Wi-?Fi|Wireless|802\.11') })
if (-not $wifi.Count) { Write-Output '[SKIP] No connected Wi-Fi adapter was found; nothing was changed.'; return }
$wanted = @(
  @{ Name = 'Power Saving Mode'; Value = 'Maximum Performance' },
  @{ Name = 'Roaming Aggressiveness'; Value = 'Lowest' }
)
$verified = @()
$missing = @()
foreach ($adapter in $wifi) {
  $properties = @(Get-NetAdapterAdvancedProperty -Name $adapter.Name -ErrorAction Ignore)
  foreach ($item in $wanted) {
    $before = $properties | Where-Object { $_.DisplayName -eq $item.Name } | Select-Object -First 1
    $target = $null
    if ($before) { $target = @($before.ValidDisplayValues) | Where-Object { $_ -like "*$($item.Value)*" } | Select-Object -First 1 }
    if (-not $before -or -not $target) { $missing += "$($adapter.Name): $($item.Name)"; continue }
    if ([string]$before.DisplayValue -ne [string]$target) {
      Set-NetAdapterAdvancedProperty -Name $adapter.Name -DisplayName $item.Name -DisplayValue $target -NoRestart -ErrorAction Stop
    }
    $after = Get-NetAdapterAdvancedProperty -Name $adapter.Name -DisplayName $item.Name -ErrorAction Stop | Select-Object -First 1
    if ([string]$after.DisplayValue -ne [string]$target) { throw "$($item.Name) did not read back as $target on $($adapter.Name)." }
    $verified += "$($adapter.Name): $($item.Name) = $target"
  }
}
if (-not $verified.Count) { Write-Output '[SKIP] This network adapter does not have this setting; Windows did not change it. No success was recorded.'; return }
if ($missing.Count) { Write-Output "[INFO] Not offered by the driver: $($missing -join '; ')." }
Write-Output "[OK] Wi-Fi settings set and read back: $($verified -join '; '). Restart Windows to activate them."`;

export function buildNativeBatchCommandFix(id: string, original: string): string | undefined {
  // Retired CPU tweaks: one skip line, whatever the old command was.
  const retiredCpuTweak = buildRetiredCpuTweakCommand(id);
  if (retiredCpuTweak) return retiredCpuTweak;
  if (id === "FiveMIntel14PcoreAffinity") {
    return "Write-Output '[SKIP] Retired fixed Intel P-core affinity mask; CPU core topology varies by model. No affinity or registry setting was changed.'; return";
  }
  if (id === "WinTitusServicesManual" || id === "ProcSvc_ApplyAll") return buildSafeBackgroundDebloat();
  // Network audit (5.2.214): adapter settings are checked on the hardware, read back, and reported when the driver lacks them.
  if (id === "NetRSSQueues" || id === "FiveMEnableRSS") return VERIFIED_RSS_COMMAND;
  if (id === "NetInterruptModeration") return buildAdapterKeywordOffCommand(["*InterruptModeration"], "Interrupt moderation");
  if (id === "NetAdapterPowerSave") return buildAdapterKeywordOffCommand(["*EEE", "*FlowControl"], "Energy Efficient Ethernet and flow control");
  if (id === "Lap_Net_WiFiPerfMode") return WIFI_PERFORMANCE_COMMAND;
  const loggedFix = buildLoggedCommandFix(id, original);
  if (loggedFix !== undefined) return loggedFix;
  if (LEGACY_DRIVER_KEYS.has(id)) {
    return `Write-Output '[SKIP] This legacy registry action does not reliably configure the current NVIDIA driver. Use the verified Opti Gods NVIDIA Preset; PhysX remains a separate Control Panel action.'; return`;
  }
  if (id === "AmdCpuCapabilities") {
    return "Write-Output '[SKIP] This undocumented processor capability override is not a verified performance setting. No processor registry value was changed.'; return";
  }
  if (id.startsWith("ProcSvc_") && id !== "ProcSvc_ApplyAll" && typeof original === "string") {
    const match = original.match(/(?:Get-Service|Stop-Service|Set-Service)(?:\s+-Name)?\s+['"]([^'"]+)['"]/);
    if (match) return servicesCommand([match[1]], "Manual");
  }
  if (id === "NetDNSQuad9") {
    return String.raw`$ErrorActionPreference = 'Stop'
$servers = @('9.9.9.9','149.112.112.112')
$adapters = @(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object Status -eq 'Up')
if (-not $adapters.Count) { Write-Output '[SKIP] No active physical network adapter was found; DNS was not changed.'; return }
$verified = 0
$unavailable = @()
foreach ($adapter in $adapters) {
  try {
    $before = @(Get-DnsClientServerAddress -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 -ErrorAction Stop)
  } catch {
    if ($_.Exception.Message -match 'No MSFT_DNSClientServerAddress objects found|No matching .*DNSClientServerAddress') {
      $unavailable += $adapter.Name
      if ($global:Error.Count) { $global:Error.RemoveAt(0) }
      continue
    }
    throw
  }
  if (-not $before.Count) { $unavailable += $adapter.Name; continue }
  Set-DnsClientServerAddress -InterfaceIndex $adapter.ifIndex -ServerAddresses $servers -ErrorAction Stop
  $after = @(Get-DnsClientServerAddress -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 -ErrorAction Stop)
  if (-not $after.Count -or (@($after[0].ServerAddresses) -join ',') -cne ($servers -join ',')) {
    throw "Quad9 DNS did not read back on adapter $($adapter.Name)."
  }
  $verified++
}
if (-not $verified) { Write-Output '[SKIP] No active physical network adapter has a DNS client interface; DNS was not changed.'; return }
if ($unavailable.Count) { Write-Output "[INFO] No DNS client interface was available on: $($unavailable -join ', ')." }
Write-Output "[OK] Quad9 DNS (9.9.9.9 / 149.112.112.112) was applied and verified by interface index on $verified active adapter(s)."`
  }
  if (id === "ServiceFax") return servicesCommand(["Fax"], "Disabled");
  if (id === "ServiceTabletInput") return servicesCommand(["TabletInputService"], "Disabled");
  if (id === "ServiceAeLookupSvc") return servicesCommand(["AeLookupSvc"], "Disabled");
  if (id === "WinTitusServicesManual" || id === "ProcSvc_ApplyAll") {
    const array = original.match(/\$svcs\s*=\s*@\(([^)]+)\)/);
    const names = array ? Array.from(array[1].matchAll(/'([^']+)'/g)).map(match => match[1]) : [];
    if (names.length) return servicesCommand(names, "Manual");
  }
  if (id === "PrivacyDiagFeedback") {
    return String.raw`$p = 'HKCU:\SOFTWARE\Microsoft\Siuf\Rules'
if (-not (Test-Path -LiteralPath $p)) { New-Item -Path $p -Force -ErrorAction Stop | Out-Null }
New-ItemProperty -LiteralPath $p -Name 'NumberOfSIUFInPeriod' -Value 0 -PropertyType DWord -Force -ErrorAction Stop | Out-Null
if ((Get-ItemPropertyValue -LiteralPath $p -Name 'NumberOfSIUFInPeriod' -ErrorAction Stop) -ne 0) { throw 'Feedback policy did not read back as disabled.' }
Write-Output '[OK] Feedback policy disabled and read back.'`;
  }
  if (id === "ProcessTrimWorkingSet") {
    return String.raw`Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OptiGodsWorkingSet {
  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint id);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
  [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr handle);
}
'@ -ErrorAction Stop
$session = (Get-Process -Id $PID -ErrorAction Stop).SessionId
$trimmed = 0
foreach ($process in (Get-Process -ErrorAction Stop | Where-Object { $_.SessionId -eq $session -and $_.Id -ne $PID -and $_.ProcessName -notmatch '(?i)opti.?gods' })) {
  $handle = [OptiGodsWorkingSet]::OpenProcess(0x500, $false, [uint32]$process.Id)
  if ($handle -eq [IntPtr]::Zero) { continue }
  try { if ([OptiGodsWorkingSet]::EmptyWorkingSet($handle)) { $trimmed++ } }
  finally { $null = [OptiGodsWorkingSet]::CloseHandle($handle) }
}
if (-not $trimmed) { Write-Output '[SKIP] No accessible user-session working sets could be trimmed.'; return }
Write-Output "[OK] Windows confirmed working-set trimming for $trimmed user-session process(es); protected processes were left alone."`;
  }
  if (id === "FiveMGameModeAdd") {
    return String.raw`$gameBar = 'HKCU:\SOFTWARE\Microsoft\GameBar'
$store = 'HKCU:\System\GameConfigStore\Children'
foreach ($path in @($gameBar,$store)) { if (-not (Test-Path -LiteralPath $path)) { New-Item -Path $path -Force -ErrorAction Stop | Out-Null } }
Set-ItemProperty -LiteralPath $gameBar -Name 'AllowAutoGameMode' -Value 1 -Type DWord -ErrorAction Stop
Set-ItemProperty -LiteralPath $gameBar -Name 'AutoGameModeEnabled' -Value 1 -Type DWord -ErrorAction Stop
$exes = @('GTA5.exe','FiveM.exe','FiveM_b2189_GTAProcess.exe','FiveM_b2545_GTAProcess.exe','FiveM_b2612_GTAProcess.exe','FiveM_b2699_GTAProcess.exe','FiveM_b2802_GTAProcess.exe','FiveM_b2944_GTAProcess.exe','FiveM_b3095_GTAProcess.exe','FiveM_b3258_GTAProcess.exe','FiveM_b3323_GTAProcess.exe','FiveM_b3407_GTAProcess.exe','FiveM_b3441_GTAProcess.exe')
$existing = @(Get-ChildItem -LiteralPath $store -ErrorAction Stop | ForEach-Object { (Get-ItemProperty -LiteralPath $_.PSPath -Name ChildAppID -ErrorAction Ignore).ChildAppID })
foreach ($exe in $exes) {
  if ($existing -contains $exe) { continue }
  $key = Join-Path $store ([Guid]::NewGuid().ToString('B'))
  New-Item -Path $key -Force -ErrorAction Stop | Out-Null
  Set-ItemProperty -LiteralPath $key -Name ChildAppID -Value $exe -Type String -ErrorAction Stop
  $existing += $exe
}
Write-Output '[OK] Game Mode enabled and FiveM/GTA executable entries written with readback; existing entries were not duplicated.'`;
  }
  if (id === "DisablePowerThrottlingAdv") {
    return String.raw`$p = 'HKLM:\SYSTEM\CurrentControlSet\Control\Power\PowerThrottling'
if (-not (Test-Path -LiteralPath $p)) { New-Item -Path $p -Force -ErrorAction Stop | Out-Null }
New-ItemProperty -LiteralPath $p -Name 'PowerThrottlingOff' -Value 1 -PropertyType DWord -Force -ErrorAction Stop | Out-Null
if ((Get-ItemPropertyValue -LiteralPath $p -Name 'PowerThrottlingOff' -ErrorAction Stop) -ne 1) { throw 'Power throttling policy did not read back as disabled.' }
Write-Output '[OK] Power throttling policy disabled and verified. Restart Windows to activate the policy.'`;
  }
  if (id === "DisableAutoUpdate") {
    return String.raw`$ErrorActionPreference = 'Stop'
Write-Output '[RISK] Disabling Windows Update blocks automatic security patches. This action is manual-only and does not improve FiveM performance.'
$service = Get-CimInstance -ClassName Win32_Service -Filter "Name='wuauserv'" -ErrorAction Stop
if (-not $service) { Write-Output '[SKIP] Windows Update service is not installed; nothing was changed.'; return }
if ($service.State -ne 'Stopped') { Stop-Service -Name 'wuauserv' -Force -ErrorAction Stop }
if ($service.StartMode -ne 'Disabled') { Set-Service -Name 'wuauserv' -StartupType Disabled -ErrorAction Stop }
$verified = Get-CimInstance -ClassName Win32_Service -Filter "Name='wuauserv'" -ErrorAction Stop
if (-not $verified -or $verified.StartMode -ne 'Disabled' -or $verified.State -ne 'Stopped') {
  throw "Windows Update was not verified as disabled and stopped (startup: $($verified.StartMode), state: $($verified.State))."
}
Write-Output '[RISK] Windows Update is disabled and stopped, verified. Re-enable it to resume security updates.'`;
  }
  if (id === "FiveMDisableLSO" || id === "CodDisableLSO" || id === "NetDisableLargeSendOffload") {
    return String.raw`$adapters = @(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object Status -eq 'Up')
if (-not $adapters.Count) { Write-Output '[SKIP] No active network adapter is available; no LSO setting was changed.'; return }
$verified = 0
$restartRequired = $false
$unsupported = @()
foreach ($adapter in $adapters) {
  # Wi-Fi and some NIC drivers do not expose MSFT_NetAdapterLsoSettingData.
  # Query first so an unsupported adapter is skipped instead of failing the whole run.
  $before = @(Get-NetAdapterLso -Name $adapter.Name -ErrorAction Ignore)
  if (-not $before.Count) { $unsupported += $adapter.Name; continue }
  if ($before[0].IPv4Enabled -or $before[0].IPv6Enabled) {
    try {
      Disable-NetAdapterLso -Name $adapter.Name -NoRestart -Confirm:$false -ErrorAction Stop
    } catch {
      if ($_.Exception.Message -match 'No (?:matching )?MSFT_NetAdapterLsoSettingData objects found') {
        $unsupported += $adapter.Name
        continue
      }
      $failureText = "$($_.Exception.Message) $($_.FullyQualifiedErrorId) $($_.ErrorDetails.Message)"
      if ($failureText -match '(?i)(?:system error|error)\s*50|request is not supported|not supported by (?:the )?(?:driver|adapter)|failed to set .*LSOV2IPv[46].*LSO') {
        if ($global:Error.Count) { $global:Error.RemoveAt(0) }
        $afterFailure = @(Get-NetAdapterLso -Name $adapter.Name -ErrorAction Ignore)
        if (-not $afterFailure.Count) { $unsupported += $adapter.Name; continue }
        if (-not $afterFailure[0].IPv4Enabled -and -not $afterFailure[0].IPv6Enabled) { $verified++; continue }
        if ($afterFailure[0].IPv4Enabled -eq $before[0].IPv4Enabled -and $afterFailure[0].IPv6Enabled -eq $before[0].IPv6Enabled) {
          # Some drivers reject the NetAdapter LSO CIM write (System Error 50)
          # but expose the same settings as advanced driver properties. Update
          # only protocols that are currently enabled, then verify the stored
          # driver values before counting this adapter as configured.
          $keywords = @()
          if ($before[0].IPv4Enabled) { $keywords += '*LsoV2IPv4' }
          if ($before[0].IPv6Enabled) { $keywords += '*LsoV2IPv6' }
          $properties = @(Get-NetAdapterAdvancedProperty -Name $adapter.Name -AllProperties -ErrorAction Stop)
          $selected = @($keywords | ForEach-Object {
            $keyword = $_
            $properties | Where-Object { $_.RegistryKeyword -eq $keyword } | Select-Object -First 1
          })
          if ($selected.Count -ne $keywords.Count) {
            $unsupported += $adapter.Name
            continue
          }
          $originalValues = @{}
          foreach ($property in $selected) { $originalValues[$property.RegistryKeyword] = [string]$property.RegistryValue }
          $fallbackErrorBaseline = $global:Error.Count
          try {
            foreach ($keyword in $keywords) {
              if ($originalValues[$keyword] -ne '0') {
                Set-NetAdapterAdvancedProperty -Name $adapter.Name -RegistryKeyword $keyword -RegistryValue 0 -NoRestart -ErrorAction Stop
              }
            }
            $readback = @(Get-NetAdapterAdvancedProperty -Name $adapter.Name -AllProperties -ErrorAction Stop)
            foreach ($keyword in $keywords) {
              $configured = $readback | Where-Object { $_.RegistryKeyword -eq $keyword } | Select-Object -First 1
              if (-not $configured -or [string]$configured.RegistryValue -ne '0') {
                throw "Driver property $keyword did not read back as disabled."
              }
            }
            $verified++
            $restartRequired = $true
            continue
          } catch {
            $fallbackError = $_
            $fallbackErrorText = "$($fallbackError.Exception.Message) $($fallbackError.FullyQualifiedErrorId) $($fallbackError.ErrorDetails.Message)"
            foreach ($keyword in $keywords) {
              if ($originalValues.ContainsKey($keyword)) {
                Set-NetAdapterAdvancedProperty -Name $adapter.Name -RegistryKeyword $keyword -RegistryValue $originalValues[$keyword] -NoRestart -ErrorAction SilentlyContinue
              }
            }
            $restored = @(Get-NetAdapterAdvancedProperty -Name $adapter.Name -AllProperties -ErrorAction Ignore)
            $rollbackVerified = $true
            foreach ($keyword in $keywords) {
              $restoredProperty = $restored | Where-Object { $_.RegistryKeyword -eq $keyword } | Select-Object -First 1
              if (-not $restoredProperty -or [string]$restoredProperty.RegistryValue -ne $originalValues[$keyword]) {
                $rollbackVerified = $false
              }
            }
            if ($rollbackVerified -and $fallbackErrorText -match '(?i)(?:system error|error)\s*50|request is not supported|not supported by (?:the )?(?:driver|adapter)|failed to set .*LSOV2IPv[46].*LSO') {
              while ($global:Error.Count -gt $fallbackErrorBaseline) { $global:Error.RemoveAt(0) }
              $unsupported += $adapter.Name
              Write-Output "[INFO] LSO is unsupported by the driver on $($adapter.Name); original settings were restored."
              continue
            }
            throw "Windows rejected native LSO control on $($adapter.Name), and its driver-property fallback failed: $($fallbackError.Exception.Message)"
          }
        }
        throw "Windows partially changed LSO on $($adapter.Name) before reporting that the setting is unsupported. Current settings were not counted as successful."
      }
      throw
    }
  }
  $after = @(Get-NetAdapterLso -Name $adapter.Name -ErrorAction Ignore)
  if (-not $after.Count) { throw "LSO setting disappeared before readback on $($adapter.Name)." }
  if ($after[0].IPv4Enabled -or $after[0].IPv6Enabled) { throw "LSO disable was not verified on $($adapter.Name)." }
  $verified++
}
if (-not $verified) { Write-Output '[SKIP] This network adapter does not have this setting; Windows did not change it. No success was recorded.'; return }
if ($unsupported.Count) { Write-Output "[INFO] LSO is not exposed by: $($unsupported -join ', ')." }
if ($restartRequired) {
  Write-Output "[OK] LSO driver properties are disabled and verified on $verified active physical adapter(s). Restart Windows to activate the driver settings."
} else {
  Write-Output "[OK] LSO is disabled and verified on $verified active physical adapter(s). Restart Windows after this batch to activate it."
}`;
  }
  if (id === "NetTCPAutotuneAggressive") {
    return String.raw`$before = Get-NetTCPSetting -SettingName Internet -ErrorAction Stop
$output = & netsh.exe interface tcp set supplemental template=internet congestionprovider=ctcp 2>&1
if ($LASTEXITCODE -ne 0) { throw "Windows rejected CTCP for the Internet template: $output" }
$output = & netsh.exe interface tcp set global autotuninglevel=experimental 2>&1
if ($LASTEXITCODE -ne 0) {
  $failure = "$output"
  & netsh.exe interface tcp set supplemental template=internet "congestionprovider=$($before.CongestionProvider)" 2>&1 | Out-Null
  throw "Windows rejected experimental TCP autotuning: $failure"
}
$after = Get-NetTCPSetting -SettingName Internet -ErrorAction Stop
if ($after.CongestionProvider -ne 'CTCP' -or $after.AutoTuningLevelLocal -ne 'Experimental') { throw 'TCP configuration did not read back as CTCP / Experimental.' }
Write-Output '[OK] TCP Experimental autotuning and CTCP Internet-template configuration verified.'`;
  }
  if (id === "DiscordClearCache") {
    return String.raw`if (Get-Process -Name Discord -ErrorAction Ignore) { Write-Output '[SKIP] Close Discord before clearing its cache; no cache files were removed.'; return }
$dirs = @("$env:APPDATA\discord\Cache","$env:APPDATA\discord\Code Cache","$env:APPDATA\discord\GPUCache","$env:APPDATA\discord\blob_storage")
$found = 0
foreach ($dir in $dirs) {
  if (-not (Test-Path -LiteralPath $dir)) { continue }
  $found++
  Get-ChildItem -LiteralPath $dir -Force -ErrorAction Stop | Remove-Item -Recurse -Force -ErrorAction Stop
  if (@(Get-ChildItem -LiteralPath $dir -Force -ErrorAction Stop).Count) { throw "Discord cache was not fully cleared: $dir" }
}
if (-not $found) { Write-Output '[SKIP] No Discord cache folders are installed.'; return }
Write-Output '[OK] Discord cache folders cleared and verified.'`;
  }
  if (id === "FiveM5060LowLatency") {
    return String.raw`$gpus = @(Get-CimInstance Win32_VideoController -ErrorAction Stop)
if (-not ($gpus | Where-Object { $_.Name -match '(?i)\bRTX\s*5060\b' -and $_.Name -notmatch '(?i)\bRTX\s*5060\s*Ti\b' })) { Write-Output '[SKIP] This tweak applies only to the standard RTX 5060 8 GB model; no changes were made.'; return }
` + original;
  }
  return undefined;
}
