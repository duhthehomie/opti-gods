// Reviewed per-tweak undo commands for the extra tweaks free members can apply.
// Every free tweak MUST have an entry here: the server refuses to list a tweak
// in the free allowance unless freeUndoCommand(id) exists (see FREE_EXTRA_TWEAK_IDS
// check in routes.ts). Undo returns the setting to the Windows default: values the
// tweak created are removed, values Windows ships with are written back.
import { FREE_EXTRA_TWEAK_IDS } from "../shared/native-tweak-ids";
import { getTweakUndoEntry } from "./tweak-undo-map";

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const done = (m: string) => `Write-Host ${q("[OK] " + m)} -ForegroundColor Green`;
const rm = (path: string, ...names: string[]) =>
  `Remove-ItemProperty -Path ${q(path)} -Name ${names.map(q).join(",")} -ErrorAction SilentlyContinue`;
const set = (path: string, name: string, value: string | number, type = "DWord") =>
  `If (!(Test-Path ${q(path)})) { New-Item ${q(path)} -Force | Out-Null }; Set-ItemProperty -Path ${q(path)} -Name ${q(name)} -Value ${typeof value === "number" ? value : q(value)} -Type ${type} -Force`;
const svc = (name: string, startup: "Automatic" | "Manual", start = true) =>
  `$s = Get-Service -Name ${q(name)} -ErrorAction SilentlyContinue; If ($s) { Set-Service -Name ${q(name)} -StartupType ${startup} -ErrorAction Stop${start ? `; Start-Service -Name ${q(name)} -ErrorAction SilentlyContinue` : ""} }`;

const GAMES = "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games";
const IFEO = "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options";
const GPU_CLASS = "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}";
const GFX = "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers";
const gamesDefaults = [
  set(GAMES, "GPU Priority", 8),
  set(GAMES, "Priority", 2),
  set(GAMES, "Scheduling Category", "Medium", "String"),
  set(GAMES, "SFIO Priority", "Normal", "String"),
  rm(GAMES, "MaximumPreRenderedFrames"),
].join("; ");
const gpuClassRemove = (match: string, ...names: string[]) =>
  `Get-ChildItem ${q(GPU_CLASS)} -ErrorAction SilentlyContinue | Where-Object { (Get-ItemProperty $_.PSPath -Name 'DriverDesc' -ErrorAction SilentlyContinue).DriverDesc -match ${q(match)} } | ForEach-Object { Remove-ItemProperty -Path $_.PSPath -Name ${names.map(q).join(",")} -ErrorAction SilentlyContinue }`;
const ifeoPerfRemove = (exes: string[], ...names: string[]) =>
  `${exes.map(q).join(",")} | ForEach-Object { $k = "${IFEO}\\$_\\PerfOptions"; If (Test-Path $k) { Remove-ItemProperty -Path $k -Name ${names.map(q).join(",")} -ErrorAction SilentlyContinue; If (-not (Get-Item $k).GetValueNames().Count -and -not (Get-ChildItem $k -ErrorAction SilentlyContinue)) { Remove-Item $k -ErrorAction SilentlyContinue } } }`;
const GAME_EXES = ["GTA5.exe", "FiveM.exe", "valorant.exe", "cs2.exe", "FortniteClient-Win64-Shipping.exe", "r5apex.exe"];
const nicProp = (keyword: string) =>
  `Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | ForEach-Object { Reset-NetAdapterAdvancedProperty -Name $_.Name -RegistryKeyword ${q(keyword)} -ErrorAction SilentlyContinue }`;
const discordKeys = (...keys: string[]) =>
  `$f = "$env:APPDATA\\discord\\settings.json"; If (Test-Path -LiteralPath $f) { $j = Get-Content -LiteralPath $f -Raw | ConvertFrom-Json; ${keys.map(k => `$j.PSObject.Properties.Remove(${q(k)})`).join("; ")}; $j | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $f -Encoding UTF8 }`;
const visualFx = [
  `Set-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop' -Name 'UserPreferencesMask' -Value ([byte[]](0x9E,0x1E,0x07,0x80,0x12,0x00,0x00,0x00)) -Type Binary -Force`,
  rm("HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects", "VisualFXSetting"),
].join("; ");
const gameDvrOn = [
  rm("HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\GameDVR", "AllowGameDVR"),
  set("HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\GameDVR", "AppCaptureEnabled", 1),
  set("HKCU:\\System\\GameConfigStore", "GameDVR_Enabled", 1),
].join("; ");
const fullscreenOptOn = [
  rm("HKCU:\\System\\GameConfigStore", "GameDVR_FSEBehavior", "GameDVR_DSEBehavior", "GameDVR_HonorUserFSEBehaviorMode"),
].join("; ");
const d3dRemove = [
  "'HKLM:\\SOFTWARE\\Microsoft\\Direct3D','HKCU:\\SOFTWARE\\Microsoft\\Direct3D' | ForEach-Object { Remove-ItemProperty -Path $_ -Name 'ForceDebugRuntime','LoadDebugRuntime','EnableAsyncShaderCompilation' -ErrorAction SilentlyContinue }",
].join("; ");
const powerThrottle = rm("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling", "PowerThrottlingOff");

const UNDO: Record<string, string[]> = {
  OptimizeRAMUsage: [done("RAM trim was a one-time action; Windows refills its cache by itself, nothing to restore")],
  DisablePowerThrottlingAdv: [powerThrottle, done("Power throttling policy restored")],
  NetRSSQueues: [nicProp("*NumRssQueues"), nicProp("*RSS"), done("Receive-side scaling reset to adapter defaults")],
  NetAdapterPowerSave: [nicProp("*EEE"), nicProp("*FlowControl"),
    `Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | ForEach-Object { $pnp = Get-PnpDevice -FriendlyName $_.InterfaceDescription -ErrorAction SilentlyContinue | Select-Object -First 1; if ($pnp) { Remove-ItemProperty -Path "HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\$($pnp.InstanceId)\\Device Parameters" -Name 'PnPCapabilities' -ErrorAction SilentlyContinue } }`,
    done("Adapter power saving restored to driver defaults")],
  NetRSSTuning: [`Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' } | ForEach-Object { Reset-NetAdapterAdvancedProperty -Name $_.Name -RegistryKeyword '*NumRssQueues','*RSS' -ErrorAction SilentlyContinue }`, done("Receive-side scaling reset to adapter defaults")],
  ProcGPUSchedulerHigh: [ifeoPerfRemove(GAME_EXES, "GpuPriority"), done("Game GPU scheduler priority removed")],
  MemSystemCacheBoost: [set("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management", "LargeSystemCache", 0), done("LargeSystemCache restored to Windows default (0)")],
  MemTrimOnMinimize: [rm(IFEO, "TrimWorkingSetSize"), done("Working-set trim setting removed")],
  MemLargePageSupport: [`bcdedit /deletevalue usephysicaldestination 2>$null | Out-Null`, done("Boot setting usephysicaldestination restored to default")],
  MemSetWorkingSetSize: [rm("HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management", "WorkingSetQuota"), done("WorkingSetQuota removed")],
  MemGPUOptimize: [rm(GFX, "TdrLevel"), done("TdrLevel restored to Windows default")],
  MemGPUSchedulerTweak: [rm(GFX, "Scheduler"), done("GPU Scheduler value removed")],
  DisableAutoMaintenance: [rm("HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Schedule\\Maintenance", "MaintenanceDisabled"), done("Automatic Maintenance re-enabled")],
  DisableCTFMonTracking: [rm("HKLM:\\SOFTWARE\\Microsoft\\Input", "InputServiceEnabled", "InputServiceEnabledForCCI"), done("Text input service settings restored")],
  WinTitusFullscreenOpt: [fullscreenOptOn, done("Fullscreen optimizations restored")],
  WinTitusNotifTray: [rm("HKCU:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Explorer", "DisableNotificationCenter"), set("HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\PushNotifications", "ToastEnabled", 1), done("Notification center restored")],
  WinTitusEdgeDebloat: [rm("HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge", "BackgroundModeEnabled", "EdgeCollectionsEnabled", "HubsSidebarEnabled", "PromotionalTabsEnabled", "UserFeedbackAllowed", "SpotlightExperiencesAndRecommendationsEnabled", "EdgeShoppingAssistantEnabled", "ShowMicrosoftRewards"), done("Edge policies removed")],
  WinTitusClassicMenu: [`[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree('Software\\Classes\\CLSID\\{86CA1AA0-34AA-4E8B-A509-50C905BAE2A2}', $false)`, `Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1; Start-Process explorer`, done("Windows 11 right-click menu restored")],
  WinTitusDisplayPerf: [visualFx, done("Visual effects restored to Windows defaults (sign out and in to refresh)")],
  PrivacyActivityHistory: [rm("HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\System", "EnableActivityFeed"), done("Activity history policy removed")],
  PrivacyDiagFeedback: [rm("HKCU:\\SOFTWARE\\Microsoft\\Siuf\\Rules", "NumberOfSIUFInPeriod"), done("Feedback prompts restored")],
  PrivacyLocationTracking: [set("HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location", "Value", "Allow", "String"), done("Location access restored to Allow")],
  ServiceFax: [svc("Fax", "Manual", false), done("Fax service set to Manual")],
  ServiceRetailDemo: [svc("RetailDemo", "Manual", false), done("Retail Demo service set to Manual")],
  ServiceMapsBroker: [svc("MapsBroker", "Automatic"), done("Downloaded Maps Manager set to Automatic")],
  ServiceWMPNetworkSvc: [svc("WMPNetworkSvc", "Manual", false), done("Windows Media Player Network Sharing set to Manual")],
  ServiceRemoteReg: [svc("RemoteRegistry", "Manual", false), done("Remote Registry set to Manual (Windows default is Disabled on most editions; Manual is safe)")],
  ServiceLltdsvc: [svc("lltdsvc", "Manual", false), done("Link-Layer Topology Discovery set to Manual")],
  ServiceDiagTrack: [svc("DiagTrack", "Automatic"), done("Connected User Experiences and Telemetry set to Automatic")],
  ServiceTrkWks: [svc("TrkWks", "Automatic"), done("Distributed Link Tracking Client set to Automatic")],
  WinTitusConsumerFeatures: [rm("HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\CloudContent", "DisableWindowsConsumerFeatures", "DisableSoftLanding"), done("Consumer features policy removed")],
  WinTitusTeredo: [`netsh interface teredo set state default 2>$null | Out-Null`, rm("HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip6\\Parameters", "DisabledComponents"), done("Teredo and IPv6 components restored")],
  NvidiaMaxPerfMode: [rm(GFX, "PlatformSupportMiracast", "TdrLevel"), done("Graphics driver hints removed")],
  NvidiaPreRenderedFrames: [gamesDefaults, done("Games scheduling restored to Windows defaults")],
  NvidiaShaderCache: [rm("HKCU:\\SOFTWARE\\NVIDIA Corporation\\Global\\NVTweak", "Ordinal"), rm("HKLM:\\SOFTWARE\\Microsoft\\DirectX", "ShaderCache"), done("Shader cache settings removed")],
  NvidiaOptimizeLatency: [gamesDefaults, done("Games scheduling restored to Windows defaults")],
  NvidiaLowLatency: [gamesDefaults, rm(GFX, "TdrDelay"), done("Games scheduling and TdrDelay restored")],
  NvidiaThreadedOpt: [rm("HKLM:\\SOFTWARE\\NVIDIA Corporation\\Global\\NvTweak", "Threaded_Optimization_Override"), `netsh int tcp set global dca=default 2>$null | Out-Null`, rm("HKLM:\\SOFTWARE\\Microsoft\\DirectX", "ThreadedOptimization"), done("Threaded optimization settings removed")],
  NvidiaPowerMizer: [`0,1,2,3 | ForEach-Object { $k = "${GPU_CLASS}\\000$_"; If ((Test-Path $k) -and (Get-ItemProperty $k -Name 'DriverDesc' -ErrorAction SilentlyContinue).DriverDesc -match 'NVIDIA') { Remove-ItemProperty -Path $k -Name 'PerfLevelSrc','PowerMizerEnable','PowerMizerLevel','PowerMizerLevelAC' -ErrorAction SilentlyContinue } }`, done("PowerMizer settings removed (reboot or driver restart applies it)")],
  NvidiaD3DOptimize: [d3dRemove, rm("HKLM:\\SOFTWARE\\Microsoft\\DirectX", "D3D12_ENABLE_UNSAFE_COMMAND_BUFFER_REUSE"), done("Direct3D settings removed")],
  NvidiaShaderCacheUnlimited: [gpuClassRemove("NVIDIA|GeForce", "ShaderCacheSize"), rm("HKCU:\\SOFTWARE\\NVIDIA Corporation\\Global\\NVTweak", "ShaderCacheSize"), done("Shader cache size limit restored to driver default")],
  AmdDisableChill: [gpuClassRemove("AMD|Radeon|ATI", "PP_GFXCoreClockIdleOverride"), rm("HKCU:\\SOFTWARE\\AMD\\CN", "UseChill"), done("Radeon Chill settings removed")],
  AmdDisablePowerEfficiency: [gpuClassRemove("AMD|Radeon|ATI", "PP_PowerProfile"), done("Radeon power profile restored")],
  AmdMaxClockState: [gpuClassRemove("AMD|Radeon|ATI", "PP_DpmForceHighestDpmTable"), done("Radeon clock state restored")],
  AmdOptimizeLatency: [gamesDefaults, done("Games scheduling restored to Windows defaults")],
  AmdShaderCache: [rm("HKLM:\\SOFTWARE\\Microsoft\\DirectX", "ShaderCache"), gpuClassRemove("AMD|Radeon|ATI", "KMD_EnableShaderCache"), done("Shader cache settings removed")],
  AmdD3DOptimize: [d3dRemove, rm("HKCU:\\SOFTWARE\\Microsoft\\DXGI", "WaitableObjectsThreshold"), done("Direct3D and DXGI settings removed")],
  AmdAntiLag: [rm("HKCU:\\SOFTWARE\\AMD\\CN", "AntiLag"), done("Anti-Lag setting removed")],
  Lap_UltimatePerformance: [`powercfg -setactive 381b4222-f694-41f0-9685-ff5bb260df2e | Out-Null`, done("Balanced power plan active again")],
  Lap_DisableCoreParking: [`$b='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerSettings\\54533251-82be-4824-96c1-47b60b740d00\\0cc5b647-c1df-4637-891a-dec35c318583'; Set-ItemProperty -Path $b -Name 'ValueMin' -Value 0 -Type DWord -ErrorAction SilentlyContinue; powercfg -setactive SCHEME_CURRENT | Out-Null`, done("Core parking minimum restored to 0%")],
  Lap_Net_DisableNagle: [`Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces' | ForEach-Object { Remove-ItemProperty -Path $_.PSPath -Name 'TcpAckFrequency','TCPNoDelay' -ErrorAction SilentlyContinue }`, done("Nagle settings removed")],
  Lap_DisableXboxGameBar: [gameDvrOn, done("Game Bar and capture restored")],
  Lap_DisableFullscreenOpt: [fullscreenOptOn, done("Fullscreen optimizations restored")],
  Lap_MMCSS_Games: [gamesDefaults, done("Games scheduling restored to Windows defaults")],
  Lap_VisualPerformance: [rm("HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects", "VisualFXSetting"), done("Visual effects restored to Windows default")],
  Lap_DisablePowerThrottling: [powerThrottle, done("Power throttling restored")],
  IGpu_GameModeOn: [done("Windows Game Mode is on by default on Windows 10/11; this tweak only kept it on, so nothing needs reverting")],
  IGpu_DisableXboxGameBar: [set("HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\GameDVR", "AppCaptureEnabled", 1), set("HKCU:\\System\\GameConfigStore", "GameDVR_Enabled", 1), done("Game Bar and capture restored")],
  IGpu_DisableAnimations: [visualFx, done("Animations restored to Windows defaults (sign out and in to refresh)")],
  ServiceWerSvc: [svc("WerSvc", "Manual", false), svc("wercplsupport", "Manual", false), done("Windows Error Reporting set to Manual")],
  ServiceDPS: [svc("DPS", "Automatic"), done("Diagnostic Policy Service set to Automatic")],
  ServiceDusmSvc: [svc("DusmSvc", "Automatic"), done("Data Usage service set to Automatic")],
  ServicePcaSvc: [svc("PcaSvc", "Automatic"), done("Program Compatibility Assistant set to Automatic")],
  ServiceAeLookupSvc: [svc("AeLookupSvc", "Manual", false), done("Application Experience set to Manual")],
  NetInterruptModeration: [nicProp("*InterruptModeration"), done("Interrupt moderation reset to adapter default")],
  ProcNUMAAware: [ifeoPerfRemove(GAME_EXES.slice(0, 5), "NUMAAware"), done("NUMA setting removed")],
  ProcAffinityFPS: [ifeoPerfRemove(GAME_EXES.slice(0, 4), "CpuAffinityMask"), done("Game CPU affinity masks removed")],
  WinTitusStorageSense: [rm("HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\StorageSense\\Parameters\\StoragePolicy", "01"), done("Storage Sense setting restored to Windows default")],
  WinTitusBgApps: [rm("HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications", "GlobalUserDisabled"), `Get-ChildItem 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications' -ErrorAction SilentlyContinue | ForEach-Object { Remove-ItemProperty -Path $_.PSPath -Name 'Disabled' -ErrorAction SilentlyContinue }`, rm("HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\AppPrivacy", "LetAppsRunInBackground"), done("Background apps restored")],
  DiscordLowPriority: [ifeoPerfRemove(["Discord.exe"], "CpuPriorityClass", "IoPriority", "PagePriority"), done("Discord priority settings removed")],
  DiscordClearCache: [done("Discord cache clearing is a one-time cleanup; Discord rebuilds its cache automatically")],
  DiscordDisableUpdateCheck: [ifeoPerfRemove(["Update.exe"], "CpuPriorityClass", "IoPriority", "PagePriority"), done("Discord updater priority settings removed")],
  DiscordReduceGPUPriority: [ifeoPerfRemove(["Discord.exe"], "GpuPriorityClass"), done("Discord GPU priority removed")],
  DiscordOptimizeCodec: [discordKeys("videoCodec", "openH264", "disableVideoMotionSmoothing"), done("Discord video settings restored")],
  DiscordDisableCrashHandler: [`$c = Get-ChildItem "$env:LOCALAPPDATA\\Discord" -Filter 'crashpad_handler.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1; If ($c) { $acl = Get-Acl $c.FullName; $acl.Access | Where-Object { $_.AccessControlType -eq 'Deny' -and $_.IdentityReference.Value -eq 'Everyone' } | ForEach-Object { [void]$acl.RemoveAccessRule($_) }; Set-Acl -Path $c.FullName -AclObject $acl }`, done("Discord crash handler permissions restored")],
  DiscordDisableAnimations: [discordKeys("reduceMotion"), done("Discord animation setting restored")],
  DiscordDisableGifAutoplay: [discordKeys("gifAutoPlay", "animatedEmojiAutoplay", "showEmojiSuggestions"), done("Discord GIF settings restored")],
  DiscordMinimizeBgLoad: [discordKeys("inlineAttachmentMedia", "renderSpoilers", "showMemberListAvatars"), done("Discord media settings restored")],
  DiscordSuppressNotifications: [discordKeys("notifyFriendsOnline", "notifyTyping"), done("Discord notification settings restored")],
  DiscordDisableSpellcheck: [discordKeys("enableSpellCheck"), done("Discord spellcheck restored")],
  DiscordDisableRichPresence: [discordKeys("detectPlatformGames", "showCurrentGame"), done("Discord activity status restored")],
};

/** Undo PowerShell for a free extra tweak, or undefined when none is reviewed. */
export function freeUndoCommand(id: string): string | undefined {
  const parts = UNDO[id] ?? getTweakUndoEntry(id)?.commands;
  if (!parts) return undefined;
  return ["$ErrorActionPreference = 'Continue'", ...parts].join("\n");
}

export const FREE_EXTRA_IDS_WITH_UNDO: ReadonlySet<string> = new Set(
  (FREE_EXTRA_TWEAK_IDS as readonly string[]).filter(id => freeUndoCommand(id) !== undefined),
);
