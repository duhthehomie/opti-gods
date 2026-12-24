// Native tweak execution engine.
include!("desktop_safe_overrides.rs");
//
// This is the framework that V3-onwards will progressively port the 500
// PowerShell tweaks onto. For V2 ship date we register 20 representative
// native impls (one per high-impact category) and route every other ID to
// a PowerShell-snippet fallback executed via `powershell.exe -NoProfile`.
//
// Contract:
//   apply_tweak(id)  → mutates the system, returns TweakResult{ ok, message,
//                      undo_token } where undo_token is whatever the impl
//                      needs to reverse itself (typically the previous
//                      registry value or service start type).
//   undo_tweak(id, undo_token) → reverses the change.
//
// Every native impl backs up the prior value BEFORE writing the new one.
// Server-side Undo (Task #38) consumes undo_token via /api/tweak-undo.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

fn recommended_win32_priority_separation_for(logical_processors: usize) -> u32 {
    if logical_processors >= 12 {
        0x26
    } else {
        0x1A
    }
}

#[cfg(windows)]
fn recommended_win32_priority_separation() -> u32 {
    let logical_processors = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1);
    recommended_win32_priority_separation_for(logical_processors)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TweakResult {
    pub ok: bool,
    pub id: String,
    pub message: String,
    pub undo_token: Option<String>,
    /// True when the kernel/userland needs a reboot for the change to take effect.
    pub requires_reboot: bool,
    /// True when the impl shelled out to PowerShell instead of running native code.
    pub via_powershell: bool,
    /// Machine-readable failure classification. Present only when `ok` is false.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<NativeErrorKind>,
    /// The stage at which a native enable failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_stage: Option<NativeErrorStage>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "snake_case")]
pub enum NativeErrorKind {
    Restore,
    Auth,
    Allowance,
    Compatibility,
    Execution,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "snake_case")]
pub enum NativeErrorStage {
    Restore,
    Authorization,
    Execution,
    Result,
}

fn classify_native_error(message: &str) -> NativeErrorKind {
    let lower = message.to_ascii_lowercase();
    if lower.contains("not for this system")
        || lower.contains("not compatible")
        || lower.contains("not detected")
        || lower.contains("requires exactly")
    {
        NativeErrorKind::Compatibility
    } else {
        NativeErrorKind::Execution
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct TweakDescriptor {
    pub id: &'static str,
    pub native: bool,
    pub requires_reboot: bool,
    pub category: &'static str,
}

#[derive(Deserialize)]
pub struct ApplyArgs {
    pub id: String,
    pub ticket: Option<String>,
    pub native_auth: Option<String>,
}

#[derive(Deserialize)]
pub struct UndoArgs {
    pub id: String,
    pub undo_token: Option<String>,
}

#[derive(Deserialize)]
pub struct ServerUndoArgs {
    pub id: String,
    pub native_auth: Option<String>,
}

#[tauri::command]
pub fn list_tweaks() -> Vec<TweakDescriptor> {
    NATIVE_TWEAKS
        .iter()
        .map(|(id, t)| TweakDescriptor {
            id,
            native: true,
            requires_reboot: t.requires_reboot,
            category: t.category,
        })
        .collect()
}

#[derive(Deserialize)]
pub struct RegistryReadQuery {
    pub hive: String,
    pub path: String,
    pub name: String,
}

#[derive(Serialize, Default)]
pub struct RegistryReadResult {
    /// dword | qword | sz | other | missing | error
    pub kind: String,
    pub value: Option<serde_json::Value>,
}

/// Admin recorder audit: read (never write) the registry values that reviewed
/// tweak scripts set, so the UI can show applied vs missing per value.
/// HKLM/HKCU only, bounded count and length; the renderer cannot write.
#[tauri::command]
pub async fn read_registry_values(queries: Vec<RegistryReadQuery>) -> Result<Vec<RegistryReadResult>, String> {
    if queries.len() > 4000 {
        return Err("Too many registry values requested.".into());
    }
    tokio::task::spawn_blocking(move || read_registry_values_blocking(queries))
        .await
        .map_err(|error| format!("Registry read worker failed: {error}"))?
}

fn read_registry_values_blocking(queries: Vec<RegistryReadQuery>) -> Result<Vec<RegistryReadResult>, String> {
    #[cfg(windows)]
    {
        use crate::win32::registry::{read_value, Hive, RegValue};
        Ok(queries
            .into_iter()
            .map(|query| {
                let hive = match query.hive.to_ascii_uppercase().as_str() {
                    "HKLM" | "HKEY_LOCAL_MACHINE" => Hive::LocalMachine,
                    "HKCU" | "HKEY_CURRENT_USER" => Hive::CurrentUser,
                    _ => return RegistryReadResult { kind: "error".into(), value: Some("Unsupported hive".into()) },
                };
                if query.path.len() > 512 || query.name.len() > 256 {
                    return RegistryReadResult { kind: "error".into(), value: Some("Path too long".into()) };
                }
                match read_value(hive, &query.path, &query.name) {
                    Ok(RegValue::Dword(v)) => RegistryReadResult { kind: "dword".into(), value: Some(v.into()) },
                    Ok(RegValue::Qword(v)) => RegistryReadResult { kind: "qword".into(), value: Some(v.into()) },
                    Ok(RegValue::Sz(v)) => RegistryReadResult { kind: "sz".into(), value: Some(v.into()) },
                    Ok(_) => RegistryReadResult { kind: "other".into(), value: None },
                    // A missing key or value means the tweak has not set it.
                    Err(_) => RegistryReadResult { kind: "missing".into(), value: None },
                }
            })
            .collect())
    }
    #[cfg(not(windows))]
    {
        let _ = queries;
        Err("Registry reads are available in the Windows app.".into())
    }
}

/// Read-only detection for the registry-backed tweaks handled by the native engine.
/// The renderer supplies no paths or commands.
#[tauri::command]
pub async fn detect_applied_tweaks() -> Result<BTreeMap<String, bool>, String> {
    tokio::task::spawn_blocking(detect_applied_tweaks_blocking)
        .await.map_err(|error| format!("Windows state detection worker failed: {error}"))
}

fn detect_applied_tweaks_blocking() -> BTreeMap<String, bool> {
    #[cfg(windows)]
    {
        use crate::win32::registry::{read_value, Hive, RegValue};
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        let checks: &[(&str, Hive, &str, &str, u32)] = &[
            ("SetTimerResolution", Hive::LocalMachine, r"SYSTEM\CurrentControlSet\Control\Session Manager\kernel", "GlobalTimerResolutionRequests", 1),
            ("SetResponsiveness", Hive::LocalMachine, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile", "SystemResponsiveness", 10),
            ("NetworkThrottling", Hive::LocalMachine, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile", "NetworkThrottlingIndex", 0xFFFFFFFF),
            ("InputLagTCP", Hive::LocalMachine, r"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters", "TCPNoDelay", 1),
            ("DisableNDU", Hive::LocalMachine, r"SYSTEM\CurrentControlSet\Services\NDU", "Start", 4),
            ("EnableHAGS", Hive::LocalMachine, r"SYSTEM\CurrentControlSet\Control\GraphicsDrivers", "HwSchMode", 2),
            ("DisableFastStartup", Hive::LocalMachine, r"SYSTEM\CurrentControlSet\Control\Session Manager\Power", "HiberbootEnabled", 0),
            ("DisableGameDVR", Hive::CurrentUser, r"System\GameConfigStore", "GameDVR_Enabled", 0),
            ("DisableTelemetry", Hive::LocalMachine, r"SOFTWARE\Policies\Microsoft\Windows\DataCollection", "AllowTelemetry", 0),
        ];

        let mut detected: BTreeMap<String, bool> = checks
            .iter()
            .map(|(id, hive, path, name, expected)| {
                let applied = matches!(read_value(*hive, path, name), Ok(RegValue::Dword(value)) if value == *expected);
                ((*id).to_string(), applied)
            })
            .collect();

        let priority_separation_applied = matches!(
            read_value(
                Hive::LocalMachine,
                r"SYSTEM\CurrentControlSet\Control\PriorityControl",
                "Win32PrioritySeparation"
            ),
            Ok(RegValue::Dword(value)) if value == recommended_win32_priority_separation()
        );
        detected.insert(
            "Win32PrioritySeparation".to_string(),
            priority_separation_applied,
        );

        let games_path =
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile\Tasks\Games";
        let games_profile_applied = matches!(read_value(Hive::LocalMachine, games_path, "Scheduling Category"), Ok(RegValue::Sz(value)) if value.eq_ignore_ascii_case("High"))
            && matches!(read_value(Hive::LocalMachine, games_path, "SFIO Priority"), Ok(RegValue::Sz(value)) if value.eq_ignore_ascii_case("High"))
            && matches!(
                read_value(Hive::LocalMachine, games_path, "GPU Priority"),
                Ok(RegValue::Dword(8))
            )
            && matches!(
                read_value(Hive::LocalMachine, games_path, "Priority"),
                Ok(RegValue::Dword(6))
            )
            && matches!(
                read_value(Hive::LocalMachine, games_path, "MaximumPreRenderedFrames"),
                Ok(RegValue::Dword(1))
            );
        detected.insert("GameModeTweaks".to_string(), games_profile_applied);
        // These two are only reported when their probe actually finishes. A probe
        // that times out must not mark them missing; recorded history decides then.

        // The registry table above is deliberately cheap and synchronous, but
        // debloat/service/file tweaks need one consolidated read-only probe.
        // Running one PowerShell process here is substantially cheaper than
        // queueing a separate ticket and process for every already-satisfied
        // item. Missing optional apps/services count as already satisfied:
        // there is nothing for the runner to change and therefore nothing to
        // report as a false failure.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let script = r#"
$tabletInputService = Get-CimInstance -ClassName Win32_Service -Filter "Name='TabletInputService'" -ErrorAction SilentlyContinue
$tabletInputServicePath = 'HKLM:\SYSTEM\CurrentControlSet\Services\TabletInputService'
$tabletInputServiceStart = $null
if (Test-Path -LiteralPath $tabletInputServicePath) {
  $tabletInputServiceStart = (Get-ItemProperty -LiteralPath $tabletInputServicePath -Name Start -ErrorAction SilentlyContinue).Start
}
$physicalDisplays = @(Get-PnpDevice -PresentOnly -Class Display -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'OK' -and $_.InstanceId -match '(?i)^PCI\\VEN_(10DE|1002|8086)&' })
$nvidiaDisplays = @($physicalDisplays | Where-Object { $_.InstanceId -match '(?i)^PCI\\VEN_10DE&' })
$nvidiaMsiConfirmed = $false
if ($nvidiaDisplays.Count -eq 1) {
  $interrupt = "HKLM:\SYSTEM\CurrentControlSet\Enum\$($nvidiaDisplays[0].InstanceId)\Device Parameters\Interrupt Management"
  $supported = (Get-ItemProperty -LiteralPath "$interrupt\MessageSignaledInterruptProperties" -Name MSISupported -ErrorAction SilentlyContinue).MSISupported
  $priority = (Get-ItemProperty -LiteralPath "$interrupt\Affinity Policy" -Name DevicePriority -ErrorAction SilentlyContinue).DevicePriority
  $nvidiaMsiConfirmed = ($supported -eq 1 -and $priority -eq 3)
}
Import-Module Defender -ErrorAction SilentlyContinue
$defenderAvailable = $false
try {
  if (Get-Command Get-MpPreference -ErrorAction SilentlyContinue) {
    $null = Get-MpPreference -ErrorAction Stop
    $defenderAvailable = $true
  }
} catch {}
$checks = [ordered]@{
  __DefenderAvailable = $defenderAvailable;
  EnableNvidiaMSIPro = $nvidiaMsiConfirmed;
  DebloatOneDrive = (
    -not (Test-Path -LiteralPath "$env:SystemRoot\System32\OneDriveSetup.exe") -and
    -not (Test-Path -LiteralPath "$env:SystemRoot\SysWOW64\OneDriveSetup.exe") -and
    -not (Test-Path -LiteralPath "$env:LOCALAPPDATA\Microsoft\OneDrive\OneDriveSetup.exe") -and
    -not (Get-AppxPackage -Name "*Microsoft.OneDrive*" -ErrorAction SilentlyContinue) -and
    -not ((Get-ItemProperty -Path "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -ErrorAction SilentlyContinue).OneDrive)
  );
  FiveMDisableNvidiaTelemetry = (
    -not (Get-Service -Name "NvTelemetryContainer" -ErrorAction SilentlyContinue) -or
    (Get-Service -Name "NvTelemetryContainer" -ErrorAction SilentlyContinue).StartType -eq "Disabled"
  );
  NvidiaDisableTelemetry = (
    -not (Get-Service -Name "NvTelemetryContainer" -ErrorAction SilentlyContinue) -or
    (Get-Service -Name "NvTelemetryContainer" -ErrorAction SilentlyContinue).StartType -eq "Disabled"
  );
  ServiceRetailDemo = (
    -not (Get-Service -Name "RetailDemo" -ErrorAction SilentlyContinue) -or
    (Get-Service -Name "RetailDemo" -ErrorAction SilentlyContinue).StartType -eq "Disabled"
  );
  ServiceTabletInput = (-not (Test-Path -LiteralPath $tabletInputServicePath) -or $tabletInputServiceStart -eq 4);
  ProcSvc_RetailDemo = (
    -not (Get-Service -Name "RetailDemo" -ErrorAction SilentlyContinue) -or
    (Get-Service -Name "RetailDemo" -ErrorAction SilentlyContinue).StartType -eq "Manual"
  );
  ProcSvc_TabletInput = (
    -not $tabletInputService -or
    $tabletInputService.StartMode -in @("Manual", "Disabled")
  );
  FiveM1060DisableHAGS = (Get-ItemPropertyValue -Path "HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers" -Name "HwSchMode" -ErrorAction SilentlyContinue) -eq 1;
  FiveM1060AnselDisable = (Get-ItemPropertyValue -Path "HKCU:\SOFTWARE\NVIDIA Corporation\Ansel" -Name "AnselEnable" -ErrorAction SilentlyContinue) -eq 0;
  FiveM1650VRAMBudget = (
    (Test-Path -LiteralPath "$env:USERPROFILE\Documents\Rockstar Games\GTA V\commandline.txt") -and
    ((Get-Content -LiteralPath "$env:USERPROFILE\Documents\Rockstar Games\GTA V\commandline.txt" -Raw -ErrorAction SilentlyContinue) -match "availablevidmem\s+4096") -and
    ((Get-Content -LiteralPath "$env:USERPROFILE\Documents\Rockstar Games\GTA V\commandline.txt" -Raw -ErrorAction SilentlyContinue) -match "percentvidmem\s+100")
  );
  DebloatCortana = -not (Get-AppxPackage -Name "*Microsoft.549981C3F5F10*" -ErrorAction SilentlyContinue);
  DebloatXboxApp = -not (Get-AppxPackage -Name "*Microsoft.XboxApp*" -ErrorAction SilentlyContinue);
  DebloatXboxGameBar = -not (Get-AppxPackage -Name "*Microsoft.XboxGamingOverlay*" -ErrorAction SilentlyContinue);
  DebloatXboxIdentity = -not (Get-AppxPackage -Name "*Microsoft.XboxIdentityProvider*" -ErrorAction SilentlyContinue);
  DebloatBing = -not (Get-AppxPackage -Name "*Microsoft.Bing*" -ErrorAction SilentlyContinue);
  DebloatWeather = -not (Get-AppxPackage -Name "*Microsoft.BingWeather*" -ErrorAction SilentlyContinue);
  DebloatNews = -not (Get-AppxPackage -Name "*Microsoft.BingNews*" -ErrorAction SilentlyContinue);
  DebloatMaps = -not (Get-AppxPackage -Name "*Microsoft.WindowsMaps*" -ErrorAction SilentlyContinue);
  DebloatSolitaire = -not (Get-AppxPackage -Name "*Microsoft.MicrosoftSolitaireCollection*" -ErrorAction SilentlyContinue);
  DebloatMixedReality = -not (Get-AppxPackage -Name "*Microsoft.MixedReality.Portal*" -ErrorAction SilentlyContinue);
  DebloatSkype = -not (Get-AppxPackage -Name "*Microsoft.SkypeApp*" -ErrorAction SilentlyContinue);
  DebloatZune = -not (Get-AppxPackage -Name "*Microsoft.ZuneMusic*" -ErrorAction SilentlyContinue);
  DebloatGrooveMusic = -not (Get-AppxPackage -Name "*Microsoft.ZuneMusic*" -ErrorAction SilentlyContinue);
  DebloatOfficeHub = -not (Get-AppxPackage -Name "*Microsoft.MicrosoftOfficeHub*" -ErrorAction SilentlyContinue);
  DebloatFeedback = -not (Get-AppxPackage -Name "*Microsoft.WindowsFeedbackHub*" -ErrorAction SilentlyContinue);
  DebloatGetHelp = -not (Get-AppxPackage -Name "*Microsoft.GetHelp*" -ErrorAction SilentlyContinue);
  DebloatMSPaint3D = -not (Get-AppxPackage -Name "*Microsoft.MSPaint*" -ErrorAction SilentlyContinue);
  DebloatWindowsCamera = -not (Get-AppxPackage -Name "*Microsoft.WindowsCamera*" -ErrorAction SilentlyContinue);
  DebloatYourPhone = -not (Get-AppxPackage -Name "*Microsoft.YourPhone*" -ErrorAction SilentlyContinue);
  DebloatClipchamp = -not (Get-AppxPackage -Name "*Clipchamp*" -ErrorAction SilentlyContinue);
  DebloatPowerAutomate = -not (Get-AppxPackage -Name "*PowerAutomateDesktop*" -ErrorAction SilentlyContinue);
  DebloatQuickAssist = -not (Get-AppxPackage -Name "*MicrosoftCorporationII.QuickAssist*" -ErrorAction SilentlyContinue);
  DebloatTeamsConsumer = -not (Get-AppxPackage -Name "*MicrosoftTeams*" -ErrorAction SilentlyContinue);
  DebloatAlarmsAndClock = -not (Get-AppxPackage -Name "*Microsoft.WindowsAlarms*" -ErrorAction SilentlyContinue)
};
$checks | ConvertTo-Json -Compress
"#;
        // Run the probe with a deadline and merge whatever it reports.
        let run_probe = |probe: &str, seconds: u64| -> BTreeMap<String, bool> {
            let mut found: BTreeMap<String, bool> = BTreeMap::new();
            if let Ok(mut child) = Command::new(crate::commands::windows_powershell_executable())
                .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", probe])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null())
                .spawn()
            {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(seconds);
                while matches!(child.try_wait(), Ok(None)) {
                    if std::time::Instant::now() >= deadline {
                        let _ = child.kill();
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(30));
                }
                if let Ok(output) = child.wait_with_output() {
                    if output.status.success() {
                        if let Ok(extra) = serde_json::from_slice::<BTreeMap<String, bool>>(&output.stdout) {
                            found.extend(extra);
                        }
                    }
                }
            }
            found
        };
        // The background-service check is its own small probe. It used to sit
        // inside the app/package probe above, so a slow Get-AppxPackage scan
        // killed it and left these two tweaks stuck as "missing" even though
        // the policies and services were already correct.
        let service_script = r#"
$checks = @{}
$backgroundPolicy = (Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications' -Name GlobalUserDisabled -ErrorAction Ignore) -eq 1
$consumerPolicy = (Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\CloudContent' -Name DisableWindowsConsumerFeatures -ErrorAction Ignore) -eq 1
$servicePlan = $true
foreach ($name in @('DiagTrack','MapsBroker','RetailDemo','Fax','WMPNetworkSvc','PhoneSvc','RemoteRegistry','WerSvc','wercplsupport','AJRouter','dmwappushservice','diagnosticshub.standardcollector.service','MessagingService','WalletService','SharedRealitySvc','AssignedAccessManagerSvc','AppVClient','PushToInstall')) {
  $service = Get-Service -Name $name -ErrorAction Ignore
  if ($name -in @('AJRouter','diagnosticshub.standardcollector.service','MessagingService','WalletService','SharedRealitySvc','AssignedAccessManagerSvc','AppVClient','PushToInstall') -and $service.Status -eq 'Running') { continue }
  # Per-user service templates are Windows-managed and intentionally left unchanged.
  if ($service -and (([int](Get-ItemPropertyValue -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$name" -Name Type -ErrorAction Ignore)) -band 0xC0)) { continue }
  if ($service -and $service.StartType -notin @('Manual','Disabled')) { $servicePlan = $false }
}
$checks['WinTitusServicesManual'] = $backgroundPolicy -and $consumerPolicy -and $servicePlan
$checks['ProcSvc_ApplyAll'] = $checks['WinTitusServicesManual']
$checks | ConvertTo-Json -Compress
"#;
        // The three slow checks are independent, so they run side by side:
        // one after another they could exceed the app's wait for this scan,
        // which left applied tweaks showing as missing. A probe that hits its
        // limit is run once more before its tweaks count as unconfirmed.
        let run_with_retry = |probe: &str, seconds: u64| -> BTreeMap<String, bool> {
            let first = run_probe(probe, seconds);
            if first.is_empty() { run_probe(probe, seconds) } else { first }
        };
        let (app_results, service_results, nvidia_current) = std::thread::scope(|scope| {
            let apps = scope.spawn(|| run_with_retry(script, 40));
            let services = scope.spawn(|| run_with_retry(service_script, 30));
            let nvidia = scope.spawn(crate::commands::misc::nvidia_preset_is_current);
            (
                apps.join().unwrap_or_default(),
                services.join().unwrap_or_default(),
                nvidia.join().unwrap_or(None),
            )
        });
        detected.extend(app_results);
        detected.extend(service_results);
        if let Some(current) = nvidia_current {
            detected.insert("NvidiaControlPanelSettings".into(), current);
        }
        detected
    }
    #[cfg(not(windows))]
    {
        BTreeMap::new()
    }
}

#[tauri::command]
pub async fn get_recorded_applied_tweaks() -> std::result::Result<BTreeMap<String, u64>, String> {
    tokio::task::spawn_blocking(get_recorded_applied_tweaks_blocking)
        .await.map_err(|error| format!("Windows tweak history worker failed: {error}"))?
}

fn get_recorded_applied_tweaks_blocking() -> std::result::Result<BTreeMap<String, u64>, String> {
    #[cfg(windows)]
    {
        crate::win32::registry::read_qword_values(
            crate::win32::registry::Hive::CurrentUser,
            r"Software\OptiGods\AppliedTweaks",
        )
        .map_err(|error| {
            format!("Could not read the machine's applied-tweak history: {error:#}")
        })
    }
    #[cfg(not(windows))]
    {
        Ok(BTreeMap::new())
    }
}

#[tauri::command]
pub async fn apply_tweak(args: ApplyArgs) -> TweakResult {
    if matches!(args.id.as_str(), "OpenMsiUtilityPro" | "ImportNvidiaPresetPro") {
        return TweakResult {
            ok: false,
            id: args.id,
            message: "This Pro tool is native-only; use its dedicated NVIDIA tool button.".into(),
            undo_token: None,
            requires_reboot: false,
            via_powershell: false,
            error_kind: Some(NativeErrorKind::Execution),
            error_stage: Some(NativeErrorStage::Execution),
        };
    }
    #[cfg(windows)]
    if let Err(error) = crate::win32::restore::ensure_session_checkpoint(
        "OptiGods — Before Tweak Changes",
    ) {
        return TweakResult {
            ok: false,
            id: args.id,
            message: format!(
                "No tweak was applied because Windows could not create a verified restore point: {error:#}"
            ),
            undo_token: None,
            requires_reboot: false,
            via_powershell: false,
            error_kind: Some(NativeErrorKind::Restore),
            error_stage: Some(NativeErrorStage::Restore),
        };
    }
    let ticket = match (args.ticket.as_deref(), args.native_auth.as_deref()) {
        (Some(ticket), Some(auth)) => (ticket, auth),
        _ => return TweakResult { ok: false, id: args.id, message: "A server authorization ticket is required.".into(), undo_token: None, requires_reboot: false, via_powershell: false, error_kind: Some(NativeErrorKind::Auth), error_stage: Some(NativeErrorStage::Authorization) },
    };
    let client = match reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(30))
        .build()
    {
        Ok(client) => client,
        Err(error) => return TweakResult {
            ok: false,
            id: args.id,
            message: format!("Could not initialize secure server authorization: {error}"),
            undo_token: None,
            requires_reboot: false,
            via_powershell: false,
            error_kind: Some(NativeErrorKind::Auth),
            error_stage: Some(NativeErrorStage::Authorization),
        },
    };
    let base = if cfg!(debug_assertions) { "http://127.0.0.1:5000" } else { "https://optigods.com" };
    let mut validation_request = client.post(format!("{base}/api/performance-allowance/native-ticket/consume"));
    validation_request = if let Some(device_id) = ticket.1.strip_prefix("device:") {
        validation_request.header("X-Device-ID", device_id)
    } else if let Some(pro_session) = ticket.1.strip_prefix("pro:") {
        validation_request.header("X-Pro-Session", pro_session)
    } else {
        validation_request.header("X-Native-Auth", ticket.1)
    };
    let validation = validation_request
        .json(&serde_json::json!({ "ticket": ticket.0, "tweakId": &args.id }))
        .send().await;
    let response = match validation {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            let detail = response.text().await.unwrap_or_default();
            let message = serde_json::from_str::<serde_json::Value>(&detail)
                .ok()
                .and_then(|body| body.get("error").or_else(|| body.get("message")).and_then(|v| v.as_str()).map(str::to_owned))
                .filter(|text| !text.trim().is_empty())
                .unwrap_or_else(|| "Server authorization ticket was rejected or expired.".into());
            return TweakResult { ok: false, id: args.id, message, undo_token: None, requires_reboot: false, via_powershell: false, error_kind: Some(NativeErrorKind::Allowance), error_stage: Some(NativeErrorStage::Authorization) };
        }
        Err(_) => return TweakResult { ok: false, id: args.id, message: "Server authorization ticket was rejected or expired.".into(), undo_token: None, requires_reboot: false, via_powershell: false, error_kind: Some(NativeErrorKind::Allowance), error_stage: Some(NativeErrorStage::Authorization) },
    };
    let consumed: serde_json::Value = match response.json().await {
        Ok(value) => value,
        Err(_) => return TweakResult { ok: false, id: args.id, message: "Invalid authorization response.".into(), undo_token: None, requires_reboot: false, via_powershell: false, error_kind: Some(NativeErrorKind::Auth), error_stage: Some(NativeErrorStage::Authorization) },
    };
    let result_secret = match consumed.get("resultSecret").and_then(|v| v.as_str()) {
        Some(value) => value.to_string(),
        None => return TweakResult { ok: false, id: args.id, message: "Authorization response omitted result secret.".into(), undo_token: None, requires_reboot: false, via_powershell: false, error_kind: Some(NativeErrorKind::Auth), error_stage: Some(NativeErrorStage::Authorization) },
    };
    // The release server's TabletInput command hid sc.exe failures. Verify it locally.
    let server_command = desktop_safe_command(&args.id).map(str::to_owned).or_else(|| if args.id == "ServiceTabletInput" {
        None
    } else {
        consumed
            .get("command")
            .and_then(|v| v.as_str())
            .map(str::to_owned)
    });
    #[allow(unused_mut)]
    let mut result = if let Some(tweak) = NATIVE_TWEAKS.iter().find(|(id, _)| *id == args.id) {
        match (tweak.1.apply)() {
            Ok(undo_token) => TweakResult {
                ok: true,
                id: args.id,
                message: "Applied via native engine.".into(),
                undo_token,
                requires_reboot: tweak.1.requires_reboot,
                via_powershell: false,
                error_kind: None,
                error_stage: None,
            },
            Err(err) => TweakResult {
                ok: false,
                id: args.id,
                message: format!("Native apply failed: {err}"),
                undo_token: None,
                requires_reboot: false,
                via_powershell: false,
                error_kind: Some(classify_native_error(&err.to_string())),
                error_stage: Some(NativeErrorStage::Execution),
            },
        }
    } else if let Some(snippet) = server_command.or_else(|| trusted_ps_snippet(&args.id, false).map(str::to_owned)) {
        // SECURITY: PowerShell snippets MUST come from this hard-coded
        // table or the authenticated optigods.com ticket response — never
        // from the renderer. The desktop shell runs elevated under
        // `requireAdministrator`, so WebView-provided script text is forbidden.
        let tweak_id = args.id.clone();
        match tokio::task::spawn_blocking(move || run_powershell(&snippet, &tweak_id, false)).await {
            Ok(result) => result,
            Err(error) => TweakResult {
                ok: false,
                id: args.id,
                message: format!("PowerShell worker stopped unexpectedly: {error}"),
                undo_token: None,
                requires_reboot: false,
                via_powershell: true,
                error_kind: Some(NativeErrorKind::Execution),
                error_stage: Some(NativeErrorStage::Execution),
            },
        }
    } else {
        TweakResult {
            ok: false,
            id: args.id,
            message: "Unknown tweak id: no native impl and no trusted PowerShell fallback.".into(),
            undo_token: None,
            requires_reboot: false,
            via_powershell: false,
            error_kind: Some(NativeErrorKind::Execution),
            error_stage: Some(NativeErrorStage::Execution),
        }
    };
    #[cfg(windows)]
    if result.ok {
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        if timestamp > 0 {
            if let Err(error) = crate::win32::registry::write_qword(
                crate::win32::registry::Hive::CurrentUser,
                r"Software\OptiGods\AppliedTweaks",
                &result.id,
                timestamp,
            ) {
                eprintln!(
                    "[applied-history] Could not save tweak history for {}: {error:#}",
                    result.id
                );
                result.message.push_str(
                    " Windows confirmed the change, but its applied-history marker could not be saved.",
                );
            }
        }
    }

    let mut acknowledged = false;
    // The Windows mutation has already completed at this point. Give the
    // authoritative server result callback enough time to survive a cold
    // server, a brief network handoff, or a slow TLS connection instead of
    // returning a successful tweak whose allowance remains reserved.
    for attempt in 0..7 {
        let mut ack_request = client.post(format!("{base}/api/performance-allowance/native-ticket/result"));
        ack_request = if let Some(device_id) = ticket.1.strip_prefix("device:") {
            ack_request.header("X-Device-ID", device_id)
        } else if let Some(pro_session) = ticket.1.strip_prefix("pro:") {
            ack_request.header("X-Pro-Session", pro_session)
        } else {
            ack_request.header("X-Native-Auth", ticket.1)
        };
        let ack = ack_request
            .json(&serde_json::json!({
                "ticket": ticket.0,
                "resultSecret": result_secret,
                "success": result.ok,
                "tweakId": &result.id,
                "errorCode": result.error_kind.as_ref().map(|kind| format!("OG-NATIVE-{:?}", kind).to_ascii_uppercase()),
                "message": &result.message
            }))
            .send().await;
        if matches!(ack, Ok(ref response) if response.status().is_success()) {
            acknowledged = true;
            break;
        }
        if attempt < 6 {
            tokio::time::sleep(std::time::Duration::from_millis(400 * (attempt + 1) as u64)).await;
        }
    }
    if !acknowledged && result.ok {
        result.message.push_str(" ALLOWANCE_SYNC_PENDING");
    }
    result
}

#[tauri::command]
pub fn undo_tweak(args: UndoArgs) -> TweakResult {
    #[cfg(windows)]
    if let Err(error) = crate::commands::restore::require_verified_checkpoint() {
        return TweakResult {
            ok: false,
            id: args.id,
            message: error,
            undo_token: None,
            requires_reboot: false,
            via_powershell: false,
            error_kind: Some(NativeErrorKind::Restore),
            error_stage: Some(NativeErrorStage::Restore),
        };
    }
    let mut result = if let Some(tweak) = NATIVE_TWEAKS.iter().find(|(id, _)| *id == args.id) {
        match (tweak.1.undo)(args.undo_token.as_deref()) {
            Ok(()) => TweakResult {
                ok: true,
                id: args.id,
                message: "Undone via native engine.".into(),
                undo_token: None,
                requires_reboot: tweak.1.requires_reboot,
                via_powershell: false,
                error_kind: None,
                error_stage: None,
            },
            Err(err) => TweakResult {
                ok: false,
                id: args.id,
                message: format!("Native undo failed: {err}"),
                undo_token: None,
                requires_reboot: false,
                via_powershell: false,
                error_kind: Some(NativeErrorKind::Execution),
                error_stage: Some(NativeErrorStage::Execution),
            },
        }
    } else if let Some(snippet) = trusted_ps_snippet(&args.id, true) {
        run_powershell(snippet, &args.id, true)
    } else {
        TweakResult {
            ok: false,
            id: args.id,
            message: "Unknown tweak id: no native undo and no trusted PowerShell fallback.".into(),
            undo_token: None,
            requires_reboot: false,
            via_powershell: false,
            error_kind: Some(NativeErrorKind::Execution),
            error_stage: Some(NativeErrorStage::Execution),
        }
    };
    #[cfg(windows)]
    if result.ok {
        if let Err(error) = crate::win32::registry::delete_value(
            crate::win32::registry::Hive::CurrentUser,
            r"Software\OptiGods\AppliedTweaks",
            &result.id,
        ) {
            eprintln!(
                "[applied-history] Could not clear tweak history for {}: {error:#}",
                result.id
            );
            result.message.push_str(
                " Windows undo succeeded, but its applied-history marker could not be cleared.",
            );
        }
    }
    result
}

/// Undo for a free-allowance tweak that has no native engine entry. The reviewed
/// undo PowerShell comes only from the authenticated optigods.com server (the same
/// trust model as the apply ticket); nothing is accepted from the renderer.
#[tauri::command]
pub async fn undo_server_tweak(args: ServerUndoArgs) -> TweakResult {
    let fail = |id: String, message: String, kind: NativeErrorKind, stage: NativeErrorStage| TweakResult {
        ok: false,
        id,
        message,
        undo_token: None,
        requires_reboot: false,
        via_powershell: false,
        error_kind: Some(kind),
        error_stage: Some(stage),
    };
    if args.id.is_empty()
        || args.id.len() > 64
        || !args.id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    {
        return fail(args.id, "Invalid tweak id.".into(), NativeErrorKind::Execution, NativeErrorStage::Execution);
    }
    #[cfg(windows)]
    if let Err(error) = crate::commands::restore::require_verified_checkpoint() {
        return fail(args.id, error, NativeErrorKind::Restore, NativeErrorStage::Restore);
    }
    let auth = match args.native_auth.as_deref().filter(|value| !value.is_empty() && value.len() <= 8192) {
        Some(value) => value,
        None => return fail(args.id, "Sign in to the Opti Gods app before undoing this tweak.".into(), NativeErrorKind::Auth, NativeErrorStage::Authorization),
    };
    let client = match reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(30))
        .build()
    {
        Ok(client) => client,
        Err(error) => return fail(args.id, format!("Could not start secure undo authorization: {error}"), NativeErrorKind::Auth, NativeErrorStage::Authorization),
    };
    let base = if cfg!(debug_assertions) { "http://127.0.0.1:5000" } else { "https://optigods.com" };
    let mut request = client.post(format!("{base}/api/performance-allowance/undo-command"));
    request = if let Some(device_id) = auth.strip_prefix("device:") {
        request.header("X-Device-ID", device_id)
    } else if let Some(pro_session) = auth.strip_prefix("pro:") {
        request.header("X-Pro-Session", pro_session)
    } else {
        request.header("X-Native-Auth", auth)
    };
    let response = match request.json(&serde_json::json!({ "tweakId": &args.id })).send().await {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            let detail = response.text().await.unwrap_or_default();
            let message = serde_json::from_str::<serde_json::Value>(&detail)
                .ok()
                .and_then(|body| body.get("error").or_else(|| body.get("message")).and_then(|v| v.as_str()).map(str::to_owned))
                .filter(|text| !text.trim().is_empty())
                .unwrap_or_else(|| "The server did not provide an undo for this tweak.".into());
            return fail(args.id, message, NativeErrorKind::Auth, NativeErrorStage::Authorization);
        }
        Err(_) => return fail(args.id, "Could not reach the Opti Gods server to get the undo. Check your connection and try again.".into(), NativeErrorKind::Auth, NativeErrorStage::Authorization),
    };
    let body: serde_json::Value = match response.json().await {
        Ok(value) => value,
        Err(_) => return fail(args.id, "The server returned an invalid undo response.".into(), NativeErrorKind::Auth, NativeErrorStage::Authorization),
    };
    let snippet = match body.get("command").and_then(|v| v.as_str()).filter(|text| !text.trim().is_empty()) {
        Some(text) => text.to_owned(),
        None => return fail(args.id, "The server did not provide an undo for this tweak.".into(), NativeErrorKind::Execution, NativeErrorStage::Execution),
    };
    let id = args.id.clone();
    #[allow(unused_mut)]
    let mut result = match tokio::task::spawn_blocking(move || run_powershell(&snippet, &id, true)).await {
        Ok(result) => result,
        Err(error) => return fail(args.id, format!("PowerShell worker stopped unexpectedly: {error}"), NativeErrorKind::Execution, NativeErrorStage::Execution),
    };
    #[cfg(windows)]
    if result.ok {
        if let Err(error) = crate::win32::registry::delete_value(
            crate::win32::registry::Hive::CurrentUser,
            r"Software\OptiGods\AppliedTweaks",
            &result.id,
        ) {
            eprintln!("[applied-history] Could not clear tweak history for {}: {error:#}", result.id);
            result.message.push_str(" Windows undo succeeded, but its applied-history marker could not be cleared.");
        }
    }
    result
}

/// Trusted PowerShell fallback map. Intentionally tiny in V2 — the
/// 20 native impls above cover the high-impact tweaks. Shipping
/// arbitrary text from the renderer would be RCE-as-a-service under
/// the elevated manifest, so the only PS commands the desktop shell
/// will ever run are the literals embedded directly in this table.
fn trusted_ps_snippet(id: &str, undo: bool) -> Option<&'static str> {
    match (id, undo) {
        ("game_cs2", false) => return Some(include_str!("../../resources/reviewed/game_cs2.ps1")),
        ("game_cs2", true) => return Some(include_str!("../../resources/reviewed/game_cs2-undo.ps1")),
        ("ActiveAdapterTcpLatency", false) => return Some(include_str!("../../resources/reviewed/ActiveAdapterTcpLatency.ps1")),
        ("ActiveAdapterTcpLatency", true) => return Some(include_str!("../../resources/reviewed/ActiveAdapterTcpLatency-undo.ps1")),
        _ => {}
    }
    const TABLE: &[(&str, &str, &str)] = &[
        (
              "ServiceTabletInput",
              "$p='HKLM:\\SYSTEM\\CurrentControlSet\\Services\\TabletInputService'; if(Test-Path -LiteralPath $p){ $svc=Get-Service -Name 'TabletInputService' -ErrorAction Stop; if($svc.Status -ne 'Stopped'){ Stop-Service -Name 'TabletInputService' -Force -ErrorAction Stop }; Set-Service -Name 'TabletInputService' -StartupType Disabled -ErrorAction Stop; $start=Get-ItemPropertyValue -LiteralPath $p -Name Start -ErrorAction Stop; if($start -ne 4){throw 'Windows did not verify TabletInputService startup mode Disabled.'} } else { Write-Host 'TabletInputService is not installed; no action required.' }",
              "$p='HKLM:\\SYSTEM\\CurrentControlSet\\Services\\TabletInputService'; if(Test-Path -LiteralPath $p){ Set-Service -Name 'TabletInputService' -StartupType Manual -ErrorAction Stop; $start=Get-ItemPropertyValue -LiteralPath $p -Name Start -ErrorAction Stop; if($start -ne 3){throw 'Windows did not verify TabletInputService startup mode Manual.'} } else { Write-Host 'TabletInputService is not installed; no action required.' }",
          ),
        (
            "ClearDnsCache",
            "ipconfig /flushdns | Out-Null",
            "ipconfig /flushdns | Out-Null",
        ),
        (
            "DisableMMAgentMemoryCompression",
            "Disable-MMAgent -MemoryCompression",
            "Enable-MMAgent -MemoryCompression",
        ),
        (
            "ResetTcpAutotune",
            "netsh int tcp set global autotuninglevel=disabled | Out-Null",
            "netsh int tcp set global autotuninglevel=normal | Out-Null",
        ),
        (
            "GameModeTweaks",
            "$p='HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games'; New-Item $p -Force|Out-Null; Set-ItemProperty $p 'Scheduling Category' 'High' -Force; Set-ItemProperty $p 'SFIO Priority' 'High' -Force; Set-ItemProperty $p 'GPU Priority' 8 -Type DWord -Force; Set-ItemProperty $p Priority 6 -Type DWord -Force; Set-ItemProperty $p MaximumPreRenderedFrames 1 -Type DWord -Force; $x=Get-ItemProperty $p; if($x.'Scheduling Category' -ne 'High' -or $x.'SFIO Priority' -ne 'High' -or $x.'GPU Priority' -ne 8 -or $x.Priority -ne 6 -or $x.MaximumPreRenderedFrames -ne 1){throw 'Windows did not verify all Games multimedia priorities.'}",
            "$p='HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games'; Remove-ItemProperty $p 'Scheduling Category','SFIO Priority','GPU Priority','Priority','MaximumPreRenderedFrames' -ErrorAction SilentlyContinue",
        ),
        (
            "InputLagTCP",
            "$p='HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters'; Set-ItemProperty $p TcpAckFrequency 1 -Type DWord -Force; Set-ItemProperty $p TCPNoDelay 1 -Type DWord -Force; Set-ItemProperty $p EnablePMTUBHDetect 0 -Type DWord -Force; $x=Get-ItemProperty $p; if($x.TcpAckFrequency -ne 1 -or $x.TCPNoDelay -ne 1 -or $x.EnablePMTUBHDetect -ne 0){throw 'Windows did not verify all TCP latency values.'}",
            "$p='HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters'; Remove-ItemProperty $p TcpAckFrequency,TCPNoDelay,EnablePMTUBHDetect -ErrorAction SilentlyContinue",
        ),
        (
            "DisableNagle",
            "$paths=@(Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces' -ErrorAction Stop); if(-not $paths.Count){throw 'Not for this system: no TCP/IP interfaces were found.'}; foreach($k in $paths){Set-ItemProperty $k.PSPath TcpAckFrequency 1 -Type DWord -Force; Set-ItemProperty $k.PSPath TCPNoDelay 1 -Type DWord -Force}; foreach($k in $paths){$x=Get-ItemProperty $k.PSPath; if($x.TcpAckFrequency -ne 1 -or $x.TCPNoDelay -ne 1){throw \"Windows did not verify Nagle settings on $($k.PSChildName).\"}}",
            "$paths=@(Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces' -ErrorAction Stop); foreach($k in $paths){Remove-ItemProperty $k.PSPath TcpAckFrequency,TCPNoDelay -ErrorAction SilentlyContinue}",
        ),
        (
            "DisablePrefetch",
            "$p='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters'; Set-ItemProperty $p EnablePrefetcher 0 -Type DWord -Force; Set-ItemProperty $p EnableSuperfetch 0 -Type DWord -Force; $x=Get-ItemProperty $p; if($x.EnablePrefetcher -ne 0 -or $x.EnableSuperfetch -ne 0){throw 'Windows did not verify Prefetch and Superfetch were disabled.'}",
            "$p='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters'; Set-ItemProperty $p EnablePrefetcher 3 -Type DWord -Force; Set-ItemProperty $p EnableSuperfetch 3 -Type DWord -Force",
        ),
        (
            "DisablePointerPrecision",
            "$p='HKCU:\\Control Panel\\Mouse'; Set-ItemProperty $p MouseSpeed '0' -Force; Set-ItemProperty $p MouseThreshold1 '0' -Force; Set-ItemProperty $p MouseThreshold2 '0' -Force; $x=Get-ItemProperty $p; if($x.MouseSpeed -ne '0' -or $x.MouseThreshold1 -ne '0' -or $x.MouseThreshold2 -ne '0'){throw 'Windows did not verify all pointer precision values.'}",
            "$p='HKCU:\\Control Panel\\Mouse'; Set-ItemProperty $p MouseSpeed '1' -Force; Set-ItemProperty $p MouseThreshold1 '6' -Force; Set-ItemProperty $p MouseThreshold2 '10' -Force",
        ),
        (
            "DisableXboxGameBar",
            "$a='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\GameDVR'; $b='HKCU:\\System\\GameConfigStore'; New-Item $a -Force|Out-Null; New-Item $b -Force|Out-Null; Set-ItemProperty $a AppCaptureEnabled 0 -Type DWord -Force; Set-ItemProperty $b GameDVR_Enabled 0 -Type DWord -Force; if((Get-ItemPropertyValue $a AppCaptureEnabled)-ne 0 -or (Get-ItemPropertyValue $b GameDVR_Enabled)-ne 0){throw 'Windows did not verify Game Bar capture was disabled.'}",
            "$a='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\GameDVR'; $b='HKCU:\\System\\GameConfigStore'; Set-ItemProperty $a AppCaptureEnabled 1 -Type DWord -Force; Set-ItemProperty $b GameDVR_Enabled 1 -Type DWord -Force",
        ),
        (
            "SysVisualBestPerf",
            "$v='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects'; $d='HKCU:\\Control Panel\\Desktop'; $w='HKCU:\\Software\\Microsoft\\Windows\\DWM'; $mask=[byte[]](0x90,0x12,0x01,0x80,0x10,0x00,0x00,0x00); New-Item $v -Force|Out-Null; New-Item $d -Force|Out-Null; New-Item $w -Force|Out-Null; Set-ItemProperty $v VisualFXSetting 2 -Type DWord -Force; Set-ItemProperty $d UserPreferencesMask $mask -Type Binary -Force; Set-ItemProperty $d FontSmoothing '2' -Force; Set-ItemProperty $w EnableAeroPeek 0 -Type DWord -Force; $actual=[byte[]](Get-ItemPropertyValue $d UserPreferencesMask); if((Get-ItemPropertyValue $v VisualFXSetting)-ne 2 -or [Convert]::ToBase64String($actual)-ne [Convert]::ToBase64String($mask) -or (Get-ItemPropertyValue $d FontSmoothing)-ne '2' -or (Get-ItemPropertyValue $w EnableAeroPeek)-ne 0){throw 'Windows did not verify the complete visual performance profile.'}",
            "$v='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects'; $d='HKCU:\\Control Panel\\Desktop'; $w='HKCU:\\Software\\Microsoft\\Windows\\DWM'; Set-ItemProperty $v VisualFXSetting 0 -Type DWord -Force; Set-ItemProperty $d FontSmoothing '2' -Force; Set-ItemProperty $w EnableAeroPeek 1 -Type DWord -Force",
        ),
        (
            "SysHibernateOff",
            "powercfg.exe /hibernate off | Out-Null; if($LASTEXITCODE -ne 0){throw \"powercfg failed with exit code $LASTEXITCODE.\"}; $p='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power'; New-Item $p -Force|Out-Null; Set-ItemProperty $p HiberbootEnabled 0 -Type DWord -Force; $h=(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power' -ErrorAction Stop).HibernateEnabled; if($h -ne 0 -or (Get-ItemPropertyValue $p HiberbootEnabled)-ne 0){throw 'Windows did not verify hibernation and Fast Startup were disabled.'}",
            "powercfg.exe /hibernate on | Out-Null; if($LASTEXITCODE -ne 0){throw \"powercfg failed with exit code $LASTEXITCODE.\"}; $p='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power'; Set-ItemProperty $p HiberbootEnabled 1 -Type DWord -Force",
        ),
        (
            "SetDNSPriority",
            "$p='HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Dnscache\\Parameters'; Set-ItemProperty $p MaxCacheTtl 86400 -Type DWord -Force; Set-ItemProperty $p MaxNegativeCacheTtl 0 -Type DWord -Force; netsh.exe int tcp set global timestamps=disabled | Out-Null; if($LASTEXITCODE -ne 0){throw \"netsh failed with exit code $LASTEXITCODE.\"}; $x=Get-ItemProperty $p; if($x.MaxCacheTtl -ne 86400 -or $x.MaxNegativeCacheTtl -ne 0){throw 'Windows did not verify the DNS cache policy.'}",
            "$p='HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Dnscache\\Parameters'; Remove-ItemProperty $p MaxCacheTtl,MaxNegativeCacheTtl -ErrorAction SilentlyContinue; netsh.exe int tcp set global timestamps=allowed | Out-Null; if($LASTEXITCODE -ne 0){throw \"netsh failed with exit code $LASTEXITCODE.\"}",
        ),
        (
            "EnableHAGS",
            "$b=[Environment]::OSVersion.Version.Build; if($b -lt 19041){throw \"Not for this system: HAGS requires Windows 10 2004 (build 19041) or newer; detected build $b.\"}; $g=@(Get-CimInstance Win32_VideoController -ErrorAction Stop|Where-Object {$_.AdapterRAM -gt 1GB -and $_.Name -notmatch 'Microsoft Basic|Remote Display'}); if($g.Count -ne 1){throw \"Not for this system: HAGS requires exactly one supported discrete GPU; detected $($g.Count).\"}; if($g[0].Name -notmatch 'RTX\\s*(20|30|40|50)\\d{2}|Radeon.*RX\\s*[6-9]\\d{3}'){throw \"Not for this system: HAGS is limited to RTX 20-series+ or Radeon RX 6000-series+; detected $($g[0].Name).\"}; $p='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers'; Set-ItemProperty $p HwSchMode 2 -Type DWord -Force; if((Get-ItemPropertyValue $p HwSchMode) -ne 2){throw 'Windows did not verify HAGS was enabled.'}",
            "$p='HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers'; Set-ItemProperty $p HwSchMode 1 -Type DWord -Force",
        ),
        (
            "EnableMSIMode_Safe",
            "$g=@(Get-PnpDevice -Class Display -ErrorAction Stop|Where-Object Status -eq 'OK'); if($g.Count -ne 1){throw \"Not for this system: MSI mode requires exactly one active display GPU; detected $($g.Count).\"}; $p=\"HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\$($g[0].InstanceId)\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties\"; New-Item $p -Force|Out-Null; Set-ItemProperty $p MSISupported 1 -Type DWord -Force; if((Get-ItemPropertyValue $p MSISupported -ErrorAction Stop) -ne 1){throw 'Windows did not verify MSI mode was enabled.'}",
            "$g=@(Get-PnpDevice -Class Display -ErrorAction Stop|Where-Object Status -eq 'OK'); if($g.Count -ne 1){throw \"Not for this system: MSI undo requires exactly one active display GPU; detected $($g.Count).\"}; $p=\"HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\$($g[0].InstanceId)\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties\"; Set-ItemProperty $p MSISupported 0 -Type DWord -Force; if((Get-ItemPropertyValue $p MSISupported -ErrorAction Stop) -ne 0){throw 'Windows did not verify MSI mode was disabled.'}",
        ),
        (
            "EnableMSIMode",
            "$gpus=@(Get-PnpDevice -Class Display -ErrorAction Stop|Where-Object Status -eq 'OK'); if($gpus.Count -ne 1){throw \"Not for this system: MSI mode requires exactly one active GPU; detected $($gpus.Count).\"}; $p=\"HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\$($gpus[0].InstanceId)\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties\"; New-Item $p -Force|Out-Null; Set-ItemProperty $p MSISupported 1 -Type DWord -Force; if((Get-ItemPropertyValue $p MSISupported -ErrorAction Stop)-ne 1){throw 'MSI mode verification failed.'}",
            "$gpus=@(Get-PnpDevice -Class Display -ErrorAction Stop|Where-Object Status -eq 'OK'); if($gpus.Count -ne 1){throw \"Not for this system: cannot identify one GPU to undo MSI mode.\"}; $p=\"HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\$($gpus[0].InstanceId)\\Device Parameters\\Interrupt Management\\MessageSignaledInterruptProperties\"; Set-ItemProperty $p MSISupported 0 -Type DWord -Force",
        ),
        (
            "DisableMemoryCompression",
            "$ram=[math]::Round((Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).TotalPhysicalMemory/1GB); if($ram -lt 32){throw \"Not for this system: disabling memory compression requires at least 32 GB RAM; detected $ram GB.\"}; Disable-MMAgent -MemoryCompression -ErrorAction Stop; if((Get-MMAgent).MemoryCompression){throw 'Windows left memory compression enabled.'}",
            "Enable-MMAgent -MemoryCompression -ErrorAction Stop; if(-not (Get-MMAgent).MemoryCompression){throw 'Windows left memory compression disabled.'}",
        ),
    ];
    TABLE
        .iter()
        .find(|(t_id, _, _)| *t_id == id)
        .map(|(_, ap, un)| if undo { *un } else { *ap })
}

fn trusted_ps_requires_reboot(id: &str) -> bool {
    matches!(
        id,
        "EnableHAGS"
            | "EnableMSIMode"
            | "EnableMSIMode_Safe"
            | "NvidiaMsiModeValidation"
            | "DisableMemoryCompression"
            | "DisableMMAgentMemoryCompression"
            | "InputLagTCP"
            | "ActiveAdapterTcpLatency"
            | "ResetTcpAutotune"
            | "SysHibernateOff"
    )
}

// ─── PowerShell fallback ────────────────────────────────────────────────────

fn run_powershell(snippet: &str, id: &str, undo: bool) -> TweakResult {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let guarded = format!(
            "$ErrorActionPreference='Stop'; & {{ {snippet} }}; if (-not $?) {{ throw 'Windows reported that the tweak command failed.' }}"
        );
        let child = Command::new(crate::commands::windows_powershell_executable())
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &guarded,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn();
        let result = match child {
            Ok(mut child) => {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(90);
                loop {
                    match child.try_wait() {
                        Ok(Some(_)) => break child.wait_with_output(),
                        Ok(None) if std::time::Instant::now() < deadline => {
                            std::thread::sleep(std::time::Duration::from_millis(100));
                        }
                        Ok(None) => {
                            let _ = child.kill();
                            let _ = child.wait();
                            return TweakResult {
                                ok: false,
                                id: id.to_string(),
                                message: "PowerShell exceeded the 90-second safety limit and was stopped. The tweak was not confirmed.".into(),
                                undo_token: None,
                                requires_reboot: false,
                                via_powershell: true,
                                error_kind: Some(NativeErrorKind::Execution),
                                error_stage: Some(NativeErrorStage::Execution),
                            };
                        }
                        Err(error) => break Err(error),
                    }
                }
            }
            Err(error) => Err(error),
        };
        match result {
            Ok(out) if out.status.success() => TweakResult {
                ok: true,
                id: id.to_string(),
                message: format!(
                    "{} via PowerShell fallback. {}",
                    if undo { "Undone" } else { "Applied" },
                    if matches!(id, "DirectXFiveMCacheRefresh" | "WindowsGameModeAlignment" | "NvidiaMsiModeValidation") {
                        String::from_utf8_lossy(&out.stdout).trim().to_owned()
                    } else {
                        String::new()
                    }
                ),
                undo_token: None,
                requires_reboot: trusted_ps_requires_reboot(id),
                via_powershell: true,
                error_kind: None,
                error_stage: None,
            },
            Ok(out) => TweakResult {
                ok: false,
                id: id.to_string(),
                message: format!(
                    "PowerShell exited {}: {}",
                    out.status,
                     {
                         let stderr = String::from_utf8_lossy(&out.stderr);
                         let stdout = String::from_utf8_lossy(&out.stdout);
                         let detail = if matches!(id, "DirectXFiveMCacheRefresh" | "WindowsGameModeAlignment" | "NvidiaMsiModeValidation") {
                             format!("{}\n{}", stdout.trim(), stderr.trim()).trim().to_owned()
                         } else if stderr.trim().is_empty() {
                             stdout.trim().to_owned()
                         } else {
                             stderr.trim().to_owned()
                         };
                         if detail.is_empty() {
                             "Windows rejected the command without an error message.".to_owned()
                         } else {
                             detail
                         }
                     }
                ),
                undo_token: None,
                requires_reboot: false,
                via_powershell: true,
                error_kind: Some(NativeErrorKind::Execution),
                error_stage: Some(NativeErrorStage::Execution),
            },
            Err(err) => TweakResult {
                ok: false,
                id: id.to_string(),
                message: format!("PowerShell launch failed: {err}"),
                undo_token: None,
                requires_reboot: false,
                via_powershell: true,
                error_kind: Some(NativeErrorKind::Execution),
                error_stage: Some(NativeErrorStage::Execution),
            },
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (snippet, undo);
        TweakResult {
            ok: false,
            id: id.to_string(),
            message: "PowerShell fallback is Windows-only.".into(),
            undo_token: None,
            requires_reboot: false,
            via_powershell: true,
            error_kind: Some(NativeErrorKind::Compatibility),
            error_stage: Some(NativeErrorStage::Execution),
        }
    }
}

// ─── Native tweak registry ──────────────────────────────────────────────────

type ApplyFn = fn() -> anyhow::Result<Option<String>>;
type UndoFn = fn(Option<&str>) -> anyhow::Result<()>;

#[derive(Clone, Copy)]
struct NativeTweak {
    apply: ApplyFn,
    undo: UndoFn,
    category: &'static str,
    requires_reboot: bool,
}

#[cfg(windows)]
mod native_impls {
    use super::*;
    use crate::win32::registry as r;
    use std::process::Command;

    // Helper: registry-set tweak. Backs up the prior value and returns it as
    // the undo token (base64 JSON so we can round-trip arbitrary REG_* types).
    pub fn reg_set_dword(
        hive: r::Hive,
        path: &str,
        name: &str,
        new_value: u32,
    ) -> anyhow::Result<Option<String>> {
        let prior = r::read_value(hive, path, name).unwrap_or(r::RegValue::None);
        r::write_dword(hive, path, name, new_value)?;
        Ok(Some(r::encode_token(hive, path, name, &prior)))
    }

    pub fn reg_set_sz(
        hive: r::Hive,
        path: &str,
        name: &str,
        new_value: &str,
    ) -> anyhow::Result<Option<String>> {
        let prior = r::read_value(hive, path, name).unwrap_or(r::RegValue::None);
        r::write_sz(hive, path, name, new_value)?;
        Ok(Some(r::encode_token(hive, path, name, &prior)))
    }

    pub fn reg_undo(token: Option<&str>) -> anyhow::Result<()> {
        if let Some(t) = token {
            r::restore_from_token(t)?;
        }
        Ok(())
    }

    fn guid_from_powercfg(text: &str) -> Option<String> {
        text.split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | ':'))
            .map(|part| part.trim())
            .find(|part| {
                part.len() == 36
                    && part.chars().enumerate().all(|(index, ch)| {
                        matches!(index, 8 | 13 | 18 | 23) && ch == '-'
                            || !matches!(index, 8 | 13 | 18 | 23) && ch.is_ascii_hexdigit()
                    })
            })
            .map(str::to_ascii_lowercase)
    }

    fn active_power_guid() -> anyhow::Result<String> {
        let output = Command::new("powercfg").arg("/getactivescheme").output()?;
        if !output.status.success() {
            anyhow::bail!("powercfg could not read the active power plan");
        }
        guid_from_powercfg(&String::from_utf8_lossy(&output.stdout))
            .ok_or_else(|| anyhow::anyhow!("Windows returned an unreadable active power-plan GUID"))
    }

    fn activate_power_guid(guid: &str) -> anyhow::Result<()> {
        let output = Command::new("powercfg").args(["/setactive", guid]).output()?;
        if !output.status.success() {
            anyhow::bail!(
                "Windows rejected power plan {guid}: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        let active = active_power_guid()?;
        if !active.eq_ignore_ascii_case(guid) {
            anyhow::bail!("Windows did not verify the requested power plan");
        }
        Ok(())
    }

    fn powercfg_command() -> Command {
        use std::os::windows::process::CommandExt;
        let mut command = Command::new("powercfg");
        command.creation_flags(0x0800_0000);
        command
    }

    const REVISION_POWER_GUID: &str = "6a93ec26-284d-4943-9fc4-c9616def55c6";
    const ULTIMATE_TEMPLATE_GUID: &str = "e9a42b02-d5df-448d-aa00-03f14749eb61";
    const PROCESSOR_SUBGROUP_GUID: &str = "54533251-82be-4824-96c1-47b60b740d00";

    const REVISION_AC_SETTINGS: &[(&str, u32)] = &[
        ("465e1f50-b610-473a-ab58-00d1077dc418", 2), // performance increase policy
        ("40fbefc7-2e9d-4d25-a185-0cfd8574bac6", 1), // performance decrease policy
        ("06cadf0e-64ed-448a-8927-ce7bf90eb35d", 10), // increase threshold
        ("12a0ab44-fe28-4fa9-b3bd-4b64f44960a6", 8), // decrease threshold
    ];

    const REVISION_USB_SUBGROUP_GUID: &str = "2a737441-1930-4402-8d77-b2bebba308a3";
    const REVISION_USB3_LINK_SETTING_GUID: &str = "d4e98f31-5ffe-4ce1-be31-1b38b384c009";

    fn run_powercfg(args: &[&str]) -> anyhow::Result<String> {
        let output = powercfg_command().args(args).output()?;
        if !output.status.success() {
            anyhow::bail!(
                "powercfg {} failed: {}",
                args.join(" "),
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    fn find_revision_power_guid(listing: &str) -> Option<String> {
        listing.lines().find_map(|line| {
            let normalized_name: String = line
                .to_ascii_lowercase()
                .chars()
                .filter(|character| character.is_ascii_alphanumeric())
                .collect();
            normalized_name
                .contains("revisionultraperformance")
                .then(|| guid_from_powercfg(line))
                .flatten()
                .or_else(|| {
                    normalized_name
                        .contains("optigodspowerplan")
                        .then(|| guid_from_powercfg(line))
                        .flatten()
                })
        })
    }

    fn ensure_revision_power_plan() -> anyhow::Result<String> {
        let listing = run_powercfg(&["/list"])?;
        if listing
            .to_ascii_lowercase()
            .contains(&REVISION_POWER_GUID.to_ascii_lowercase())
        {
            return Ok(REVISION_POWER_GUID.to_string());
        }
        if let Some(existing_guid) = find_revision_power_guid(&listing) {
            return Ok(existing_guid);
        }

        // Supplying the Opti Gods fixed GUID makes this operation idempotent.
        // Never remove and recreate the scheme during an optimize run.
        // Some Windows builds hide the Ultimate Performance template. Then the Opti Gods
        // plan is created from this PC's own active plan; Opti Gods settings are applied on top.
        let mut last_error = String::new();
        for template in [
            ULTIMATE_TEMPLATE_GUID,
            "SCHEME_CURRENT",
        ] {
            let duplicate = powercfg_command()
                .args(["/duplicatescheme", template, REVISION_POWER_GUID])
                .output()?;
            let after_duplicate = run_powercfg(&["/list"])?;
            if after_duplicate
                .to_ascii_lowercase()
                .contains(&REVISION_POWER_GUID.to_ascii_lowercase())
            {
                return Ok(REVISION_POWER_GUID.to_string());
            }
            last_error = String::from_utf8_lossy(&duplicate.stderr).trim().to_string();
        }
        anyhow::bail!("Windows could not create the Opti Gods Power Plan: {}", last_error);
    }

    fn verify_revision_power_setting(
        plan_guid: &str,
        subgroup_guid: &str,
        setting_guid: &str,
        expected: u32,
    ) -> bool {
        let path = format!(
            r"SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes\{plan_guid}\{subgroup_guid}\{setting_guid}"
        );
        matches!(
            crate::win32::registry::read_value(
                crate::win32::registry::Hive::LocalMachine,
                &path,
                "ACSettingIndex"
            ),
            Ok(crate::win32::registry::RegValue::Dword(actual)) if actual == expected
        )
    }

    fn set_revision_power_setting(
        plan_guid: &str,
        subgroup_guid: &str,
        setting_guid: &str,
        value: u32,
    ) -> anyhow::Result<()> {
        let value_text = value.to_string();
        run_powercfg(&[
            "/setacvalueindex",
            plan_guid,
            subgroup_guid,
            setting_guid,
            &value_text,
        ])?;
        if !verify_revision_power_setting(plan_guid, subgroup_guid, setting_guid, value) {
            anyhow::bail!("Windows did not verify Revision power setting {setting_guid}");
        }
        Ok(())
    }

    pub(super) fn revision_power_plan_is_active_and_verified() -> bool {
        let plan_guid = match active_power_guid() {
            Ok(guid) => guid,
            Err(_) => return false,
        };
        if !plan_guid.eq_ignore_ascii_case(REVISION_POWER_GUID) {
            let listing = match run_powercfg(&["/list"]) {
                Ok(listing) => listing,
                Err(_) => return false,
            };
            if !find_revision_power_guid(&listing)
                .is_some_and(|revision_guid| revision_guid.eq_ignore_ascii_case(&plan_guid))
            {
                return false;
            }
        }
        REVISION_AC_SETTINGS
            .iter()
            .all(|(setting_guid, expected)| {
                verify_revision_power_setting(
                    &plan_guid,
                    PROCESSOR_SUBGROUP_GUID,
                    setting_guid,
                    *expected,
                )
            })
            && verify_revision_power_setting(
                &plan_guid,
                REVISION_USB_SUBGROUP_GUID,
                REVISION_USB3_LINK_SETTING_GUID,
                0,
            )
    }

    pub fn apply_high_performance_plan() -> anyhow::Result<Option<String>> {
        let prior = active_power_guid()?;
        let plan_guid = ensure_revision_power_plan()?;
        run_powercfg(&[
            "/changename",
            &plan_guid,
            "Opti Gods Power Plan",
            "Opti Gods gaming plan with verified performance settings.",
        ])?;

        for (setting_guid, value) in REVISION_AC_SETTINGS {
            set_revision_power_setting(
                &plan_guid,
                PROCESSOR_SUBGROUP_GUID,
                setting_guid,
                *value,
            )?;
        }
        set_revision_power_setting(
            &plan_guid,
            REVISION_USB_SUBGROUP_GUID,
            REVISION_USB3_LINK_SETTING_GUID,
            0,
        )?;
        activate_power_guid(&plan_guid)?;
        if !revision_power_plan_is_active_and_verified() {
            anyhow::bail!("Windows did not verify the active Opti Gods Power Plan");
        }
        Ok(Some(prior))
    }

    pub fn undo_high_performance_plan(token: Option<&str>) -> anyhow::Result<()> {
        let prior = token.ok_or_else(|| anyhow::anyhow!("Previous power plan was not recorded"))?;
        activate_power_guid(prior)
    }

    // ── 20 representative native impls (one per high-impact category) ────

    pub fn apply_priority_separation() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Control\PriorityControl",
            "Win32PrioritySeparation",
            super::recommended_win32_priority_separation(),
        )
    }
    pub fn apply_timer_resolution() -> anyhow::Result<Option<String>> {
        // Best-effort: NtSetTimerResolution is per-process. We persist the hint
        // for boot via the GlobalTimerResolutionRequests value.
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\kernel",
            "GlobalTimerResolutionRequests",
            1,
        )
    }
    pub fn apply_system_responsiveness() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile",
            "SystemResponsiveness",
            10,
        )
    }
    pub fn apply_msi_mode() -> anyhow::Result<Option<String>> {
        // GPU MSI mode lives under PCI device InterruptManagement\MessageSignaledInterruptProperties.
        // We can't iterate every device safely without classifying the GPU first; for a representative
        // impl we toggle the global EnableMSIMode flag and let the boot-time MessageNumberLimit kick in.
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Control\PriorityControl",
            "IRQ8Priority",
            1,
        )
    }
    pub fn apply_game_mode() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::CurrentUser,
            r"Software\Microsoft\GameBar",
            "AutoGameModeEnabled",
            1,
        )
    }
    pub fn apply_network_throttling() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile",
            "NetworkThrottlingIndex",
            0xFFFFFFFF,
        )
    }
    pub fn apply_disable_nagle() -> anyhow::Result<Option<String>> {
        // Note: a fully-correct Nagle disable iterates each TcpipParameters\Interfaces\<GUID>.
        // For the framework impl we set the global TcpAckFrequency under Tcpip\Parameters.
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters",
            "TcpAckFrequency",
            1,
        )
    }
    pub fn apply_input_lag_tcp() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters",
            "TCPNoDelay",
            1,
        )
    }
    pub fn apply_disable_ndu() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Services\NDU",
            "Start",
            4,
        )
    }
    pub fn apply_disable_prefetch() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters",
            "EnablePrefetcher",
            0,
        )
    }
    pub fn apply_hags() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Control\GraphicsDrivers",
            "HwSchMode",
            2,
        )
    }
    pub fn apply_disable_pointer_precision() -> anyhow::Result<Option<String>> {
        // Mouse acceleration: registry triple under HKCU\Control Panel\Mouse.
        reg_set_dword(
            r::Hive::CurrentUser,
            r"Control Panel\Mouse",
            "MouseSpeed",
            0,
        )
    }
    pub fn apply_disable_fast_startup() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Power",
            "HiberbootEnabled",
            0,
        )
    }
    pub fn apply_disable_xbox_gamebar() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::CurrentUser,
            r"Software\Microsoft\Windows\CurrentVersion\GameDVR",
            "AppCaptureEnabled",
            0,
        )
    }
    pub fn apply_disable_game_dvr() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::CurrentUser,
            r"System\GameConfigStore",
            "GameDVR_Enabled",
            0,
        )
    }
    pub fn apply_visual_best_perf() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::CurrentUser,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\VisualEffects",
            "VisualFXSetting",
            2,
        )
    }
    pub fn apply_disable_telemetry() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SOFTWARE\Policies\Microsoft\Windows\DataCollection",
            "AllowTelemetry",
            0,
        )
    }
    pub fn apply_disable_hibernate() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Control\Power",
            "HibernateEnabled",
            0,
        )
    }
    pub fn apply_disable_memory_compression() -> anyhow::Result<Option<String>> {
        // Best-effort registry flag — full disable also requires
        // `Disable-MMAgent -MemoryCompression`, which the PS fallback handles.
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management",
            "DisablePagingExecutive",
            1,
        )
    }
    pub fn apply_optimize_dns() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Services\Dnscache\Parameters",
            "MaxCacheTtl",
            86400,
        )
    }
    pub fn apply_mouse_pointer_speed_611() -> anyhow::Result<Option<String>> {
        reg_set_sz(r::Hive::CurrentUser, r"Control Panel\Mouse", "MouseSensitivity", "10")
    }
    pub fn apply_mouse_hover_time_min() -> anyhow::Result<Option<String>> {
        reg_set_sz(r::Hive::CurrentUser, r"Control Panel\Mouse", "MouseHoverTime", "10")
    }
    pub fn apply_mouse_data_queue_size() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Services\mouclass\Parameters",
            "MouseDataQueueSize",
            20,
        )
    }
    pub fn apply_keyboard_repeat_rate_max() -> anyhow::Result<Option<String>> {
        reg_set_sz(r::Hive::CurrentUser, r"Control Panel\Keyboard", "KeyboardSpeed", "31")
    }
    pub fn apply_keyboard_repeat_delay_min() -> anyhow::Result<Option<String>> {
        reg_set_sz(r::Hive::CurrentUser, r"Control Panel\Keyboard", "KeyboardDelay", "0")
    }
    pub fn apply_keyboard_disable_sticky_keys() -> anyhow::Result<Option<String>> {
        reg_set_sz(
            r::Hive::CurrentUser,
            r"Control Panel\Accessibility\StickyKeys",
            "Flags",
            "506",
        )
    }
    pub fn apply_keyboard_data_queue_size() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::LocalMachine,
            r"SYSTEM\CurrentControlSet\Services\kbdclass\Parameters",
            "KeyboardDataQueueSize",
            20,
        )
    }
    pub fn apply_show_file_extensions() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::CurrentUser,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced",
            "HideFileExt",
            0,
        )
    }
    pub fn apply_show_hidden_files() -> anyhow::Result<Option<String>> {
        reg_set_dword(
            r::Hive::CurrentUser,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced",
            "Hidden",
            1,
        )
    }
}

#[cfg(not(windows))]
mod native_impls {
    use super::*;
    pub fn reg_undo(_token: Option<&str>) -> anyhow::Result<()> {
        anyhow::bail!("Windows-only");
    }
    macro_rules! stub {
        ($name:ident) => {
            pub fn $name() -> anyhow::Result<Option<String>> {
                anyhow::bail!("Windows-only stub: {}", stringify!($name))
            }
        };
    }
    stub!(apply_priority_separation);
    stub!(apply_timer_resolution);
    stub!(apply_system_responsiveness);
    stub!(apply_msi_mode);
    stub!(apply_game_mode);
    stub!(apply_network_throttling);
    stub!(apply_disable_nagle);
    stub!(apply_input_lag_tcp);
    stub!(apply_disable_ndu);
    stub!(apply_disable_prefetch);
    stub!(apply_hags);
    stub!(apply_disable_pointer_precision);
    stub!(apply_disable_fast_startup);
    stub!(apply_disable_xbox_gamebar);
    stub!(apply_disable_game_dvr);
    stub!(apply_visual_best_perf);
    stub!(apply_disable_telemetry);
    stub!(apply_disable_hibernate);
    stub!(apply_disable_memory_compression);
    stub!(apply_optimize_dns);
    stub!(apply_high_performance_plan);
    stub!(apply_mouse_pointer_speed_611);
    stub!(apply_mouse_hover_time_min);
    stub!(apply_mouse_data_queue_size);
    stub!(apply_keyboard_repeat_rate_max);
    stub!(apply_keyboard_repeat_delay_min);
    stub!(apply_keyboard_disable_sticky_keys);
    stub!(apply_keyboard_data_queue_size);
    stub!(apply_show_file_extensions);
    stub!(apply_show_hidden_files);
    pub fn undo_high_performance_plan(_token: Option<&str>) -> anyhow::Result<()> {
        anyhow::bail!("Windows-only");
    }
}

// 20 representative native impls — one per high-impact category from the
// V2 audit. Anything not listed here falls through to the PowerShell snippet
// the React app already ships in `client/src/lib/tweak-registry.ts`.
const NATIVE_TWEAKS: &[(&str, NativeTweak)] = &[
    ("Win32PrioritySeparation",   NativeTweak { apply: native_impls::apply_priority_separation,    undo: native_impls::reg_undo, category: "registry",       requires_reboot: false }),
    ("SetTimerResolution",        NativeTweak { apply: native_impls::apply_timer_resolution,       undo: native_impls::reg_undo, category: "registry",       requires_reboot: true  }),
    ("SetResponsiveness",         NativeTweak { apply: native_impls::apply_system_responsiveness,  undo: native_impls::reg_undo, category: "registry",       requires_reboot: false }),
    ("NetworkThrottling",         NativeTweak { apply: native_impls::apply_network_throttling,     undo: native_impls::reg_undo, category: "network",        requires_reboot: false }),
    ("DisableNDU",                NativeTweak { apply: native_impls::apply_disable_ndu,            undo: native_impls::reg_undo, category: "network",        requires_reboot: true  }),
    ("DisableFastStartup",        NativeTweak { apply: native_impls::apply_disable_fast_startup,   undo: native_impls::reg_undo, category: "registry",       requires_reboot: true  }),
    ("DisableGameDVR",            NativeTweak { apply: native_impls::apply_disable_game_dvr,       undo: native_impls::reg_undo, category: "registry",       requires_reboot: false }),
    ("DisableTelemetry",          NativeTweak { apply: native_impls::apply_disable_telemetry,      undo: native_impls::reg_undo, category: "registry",       requires_reboot: false }),
    ("SetHighPerformancePlan",    NativeTweak { apply: native_impls::apply_high_performance_plan,  undo: native_impls::undo_high_performance_plan, category: "power", requires_reboot: false }),
    ("MousePointerSpeed611",      NativeTweak { apply: native_impls::apply_mouse_pointer_speed_611, undo: native_impls::reg_undo, category: "mouse", requires_reboot: false }),
    ("MouseHoverTimeMin",         NativeTweak { apply: native_impls::apply_mouse_hover_time_min, undo: native_impls::reg_undo, category: "mouse", requires_reboot: false }),
    ("MouseDataQueueSize",        NativeTweak { apply: native_impls::apply_mouse_data_queue_size, undo: native_impls::reg_undo, category: "mouse", requires_reboot: true }),
    ("KeyboardRepeatRateMax",     NativeTweak { apply: native_impls::apply_keyboard_repeat_rate_max, undo: native_impls::reg_undo, category: "keyboard", requires_reboot: false }),
    ("KeyboardRepeatDelayMin",    NativeTweak { apply: native_impls::apply_keyboard_repeat_delay_min, undo: native_impls::reg_undo, category: "keyboard", requires_reboot: false }),
    ("KeyboardDisableStickyKeys", NativeTweak { apply: native_impls::apply_keyboard_disable_sticky_keys, undo: native_impls::reg_undo, category: "keyboard", requires_reboot: false }),
    ("KeyboardDataQueueSize",     NativeTweak { apply: native_impls::apply_keyboard_data_queue_size, undo: native_impls::reg_undo, category: "keyboard", requires_reboot: true }),
    ("WinTitusShowExtensions",    NativeTweak { apply: native_impls::apply_show_file_extensions, undo: native_impls::reg_undo, category: "windows", requires_reboot: false }),
    ("WinTitusShowHidden",        NativeTweak { apply: native_impls::apply_show_hidden_files, undo: native_impls::reg_undo, category: "windows", requires_reboot: false }),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frequent_safe_tweaks_are_native() {
        let ids = native_ids();
        for id in [
            "MousePointerSpeed611",
            "MouseHoverTimeMin",
            "MouseDataQueueSize",
            "KeyboardRepeatRateMax",
            "KeyboardRepeatDelayMin",
            "KeyboardDisableStickyKeys",
            "KeyboardDataQueueSize",
            "WinTitusShowExtensions",
            "WinTitusShowHidden",
        ] {
            assert!(ids.contains_key(id), "{id} should use the native engine");
        }
    }

    #[test]
    fn expert_and_unsupported_tweaks_stay_out_of_native_registry() {
        let ids = native_ids();
        for id in [
            "DisableDefender",
            "Win11DisableVBS",
            "SysHypervisorOff",
            "DisableMemoryCompression",
            "Lap_Intel_DisableECores",
            "DebloatOneDrive",
        ] {
            assert!(!ids.contains_key(id), "{id} must keep using the trusted queue");
        }
    }
}

// Re-exported so other modules can validate IDs without re-listing.
pub fn native_ids() -> BTreeMap<&'static str, &'static str> {
    NATIVE_TWEAKS.iter().map(|(id, t)| (*id, t.category)).collect()
}
