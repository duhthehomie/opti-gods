//! Live, per-PID process inventory and conservative app closing.
//!
//! The reducer shows every Task Manager process, keeps protected processes
//! locked, and rechecks the exact PID, image path, and reviewed signer before
//! closing. Force-close is limited to a tiny verified telemetry-helper list.

use serde::{Deserialize, Serialize};

const PROTECTED_PROCESS_NAMES: &[&str] = &[
    "system",
    "system idle process",
    "registry",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "winlogon.exe",
    "services.exe",
    "lsass.exe",
    "lsaiso.exe",
    "svchost.exe",
    "fontdrvhost.exe",
    "dwm.exe",
    "sihost.exe",
    "taskhostw.exe",
    "conhost.exe",
    "audiodg.exe",
    "spoolsv.exe",
    "searchindexer.exe",
    "searchhost.exe",
    "runtimebroker.exe",
    "shellexperiencehost.exe",
    "startmenuexperiencehost.exe",
    "textinputhost.exe",
    "wsappx.exe",
    "msdtc.exe",
    "ctfmon.exe",
    "explorer.exe",
    "taskmgr.exe",
    "optigods.exe",
    "opti-gods.exe",
    "dllhost.exe",
    "wermgr.exe",
    "wmiprvse.exe",
    "wudfhost.exe",
    "dashost.exe",
    "comppkgsrv.exe",
    "locator.exe",
    "srvstub.exe",
    // Windows servicing and update workers. Do not stop these during updates.
    "tiworker.exe",
    "trustedinstaller.exe",
    "mousocoreworker.exe",
    "usocoreworker.exe",
    "wuapihost.exe",
    "waasmedicagent.exe",
    "dismhost.exe",
    "dism.exe",
    "msiexec.exe",
    "setuphost.exe",
    "wuauclt.exe",
    "sihclient.exe",
    // Security and antivirus.
    "securityhealthservice.exe",
    "securityhealthsystray.exe",
    "msmpeng.exe",
    "mssense.exe",
    "senseir.exe",
    "mbamservice.exe",
    "avp.exe",
    "avguard.exe",
    "avastsvc.exe",
    "aswidsagent.exe",
    "bdservicehost.exe",
    "nortonsecurity.exe",
    "mcafeeamcore.exe",
    "mcshield.exe",
    "mfemms.exe",
    "mfetp.exe",
    "mfevtps.exe",
    "mfefire.exe",
    "mfeavsvc.exe",
    "mfefwk.exe",
    "mfemactl.exe",
    "ekrn.exe",
    // Display, audio, input and device-driver services.
    "nvdisplay.container.exe",
    "nvcontainer.exe",
    "amdrssserv.exe",
    "amdkmdag.exe",
    "atiesrxx.exe",
    "atiedxx.exe",
    "igfxem.exe",
    "igfxcuiservice.exe",
    "rtkauduservice64.exe",
    "rtkauduservice.exe",
    "rtkbtmanserv.exe",
    "secomn64.exe",
    "secomn.exe",
    "hidserv.exe",
    // Anti-cheat and active game processes.
    "vgc.exe",
    "vgk.exe",
    "easyanticheat.exe",
    "easyanticheat_eos.exe",
    "beservice.exe",
    "faceitservice.exe",
    "gta5.exe",
    "fortniteclient-win64-shipping.exe",
    "valorant-win64-shipping.exe",
    // Other remote-control/support tools remain protected.
    "anydesk.exe",
    "rustdesk.exe",
    "teamviewer.exe",
    "teamviewer_service.exe",
    "remoting_host.exe",
    // Keep browser sessions and their child renderers open.
    "chrome.exe",
    "msedge.exe",
    "brave.exe",
    "firefox.exe",
    "opera.exe",
    "opera_gx.exe",
    "vivaldi.exe",
    "waterfox.exe",
    "librewolf.exe",
    "arc.exe",
    "chromium.exe",
    "msedgewebviewnssm.exe",
    "qtwebengineprocess.exe",
    "crashpad_handler.exe",
    // NVIDIA and AMD capture / clipping overlays and driver helpers.
    "nvidia overlay.exe",
    "nvidia app.exe",
    "nvsphelper64.exe",
    "radeonsoftware.exe",
    "amdrsssrcext.exe",
    "cncmd.exe",
    "atieclxx.exe",
    "atiesrxx.exe",
    "amdfendrsr.exe",
    // Keep Intel PresentMon available for FPS measurements.
    "presentmonservice.exe",
    // Input, audio, camera, and device-control software.
    "gameinputrawinputproxy.exe",
    "lghub.exe",
    "lghub_agent.exe",
    "lghub_system_tray.exe",
    "logioptionsplus.exe",
    "logioptionsplus_agent.exe",
    "logitune.exe",
    "webcam.exe",
    "obsvirtualcamera.exe",
    "obs-virtualcamera.exe",
    "voicemeeter.exe",
    "voicemeeterpro.exe",
];

/// Apps that are commonly optional when the user is not actively using them.
/// A click can select these after a path check. Only entries separately marked
/// background_mode_auto may be closed by the persistent reducer toggle.
const RECOMMENDED_APP_NAMES: &[&str] = &[
    "parsec.exe",
    "parsecd.exe",
    "auepmaster.exe",
    "aueplauncher.exe",
    "sursvc.exe",
    "dsatray.exe",
    "dsauninstaller.exe",
    "lghub_updater.exe",
    "logioptionsplusupdater.exe",
    "medal.exe",
    "medalencoder.exe",
    "overwolf.exe",
    "overwolfbrowser.exe",
    "steelseriesgg.exe",
    "steelseriesggclient.exe",
    "steelseriesengine.exe",
    "gamebar.exe",
    "gamebarftserver.exe",
    "notepad.exe",
    "obs64.exe",
    "obs32.exe",
    "streamlabs.exe",
    "streamlabs obs.exe",
    "discord.exe",
    "mcafeewebadvisor.exe",
    "mcafee webadvisor.exe",
    "mcuicnt.exe",
];

#[derive(Serialize, Clone, Debug)]
pub struct ReducerProcess {
    pub name: String,
    pub pid: u32,
    pub parent_pid: u32,
    pub working_set_bytes: u64,
    pub image_path: Option<String>,
    pub foreground: bool,
    pub can_close: bool,
    pub recommended: bool,
    pub background_mode_auto: bool,
    pub classification: String,
    pub reason: String,
}

#[derive(Serialize, Debug)]
pub struct ReducerSnapshot {
    pub processes: Vec<ReducerProcess>,
    pub available_physical_bytes: u64,
    pub total_physical_bytes: u64,
}

#[derive(Serialize, Debug)]
pub struct ProcessCloseResult {
    pub ok: bool,
    pub message: String,
}

#[derive(Deserialize)]
pub struct CloseProcessArgs {
    pub pid: u32,
    pub process_name: String,
    pub expected_image_path: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ProcessReducerModeStatus {
    pub enabled: bool,
    pub restore_pending: bool,
    pub services: Vec<String>,
    pub events: Vec<String>,
}

#[derive(Deserialize)]
struct SavedServiceState {
    name: String,
}

#[derive(Deserialize)]
struct SavedModeState {
    version: u32,
    enabled: bool,
    restore_pending: bool,
    services: Vec<SavedServiceState>,
}

struct Classification {
    can_close: bool,
    recommended: bool,
    background_mode_auto: bool,
    classification: &'static str,
    reason: &'static str,
}

fn is_protected_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    let mcafee_ui = lower.contains("webadvisor") || lower == "mcuicnt.exe";
    let mcafee_security_service =
        (lower.contains("mcafee") || lower.starts_with("mfe")) && !mcafee_ui;
    PROTECTED_PROCESS_NAMES.contains(&lower.as_str())
        || mcafee_security_service
        || lower.starts_with("fivem_")
        || lower.ends_with("_gtaprocess.exe")
        || lower.starts_with("easyanticheat")
}

fn normalize_path(path: &str) -> String {
    path.trim()
        .trim_start_matches(r"\\?\")
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn is_under_windows_directory(path: &str, windows_root: &str) -> bool {
    let path = normalize_path(path);
    let root = normalize_path(windows_root);
    !root.is_empty() && (path == root || path.starts_with(&(root + "\\")))
}

fn classify_process(
    name: &str,
    image_path: Option<&str>,
    windows_root: &str,
    foreground: bool,
) -> Classification {
    let lower_name = name.trim().to_ascii_lowercase();

    if foreground {
        return Classification {
            can_close: false,
            recommended: false,
            background_mode_auto: false,
            classification: "Foreground",
            reason: "This is the active foreground app. Switch away before closing it.",
        };
    }

    if is_protected_name(&lower_name) {
        return Classification {
            can_close: false,
            recommended: false,
            background_mode_auto: false,
            classification: "Protected",
            reason: "Windows, security, driver, game, or remote-support process is protected.",
        };
    }

    let Some(path) = image_path.filter(|path| !path.trim().is_empty()) else {
        return Classification {
            can_close: false,
            recommended: false,
            background_mode_auto: false,
            classification: "Unverified",
            reason: "Windows did not provide this process path, so Opti Gods will not close it.",
        };
    };

    // Notepad is a user-facing app, not a Windows worker. It may be closed
    // normally after the user confirms; it is never eligible for force-close.
    if lower_name != "notepad.exe" && is_under_windows_directory(path, windows_root) {
        return Classification {
            can_close: false,
            recommended: false,
            background_mode_auto: false,
            classification: "Protected",
            reason: "The executable is inside the Windows directory.",
        };
    }

    let name_is_recommended = RECOMMENDED_APP_NAMES.contains(&lower_name.as_str());
    let path_is_verified_for_app = has_expected_vendor_path(&lower_name, path);
    let asks_before_close = matches!(
        lower_name.as_str(),
        "discord.exe" | "obs64.exe" | "obs32.exe" | "streamlabs.exe" | "streamlabs obs.exe"
    );
    let recommended =
        name_is_recommended && path_is_verified_for_app && !asks_before_close;
    let background_mode_auto = recommended
        && !matches!(
            lower_name.as_str(),
            "notepad.exe"
                | "parsec.exe"
                | "parsecd.exe"
                | "obs64.exe"
                | "obs32.exe"
                | "streamlabs.exe"
                | "streamlabs obs.exe"
                | "discord.exe"
        );
    let reason = match lower_name.as_str() {
        "mcafeewebadvisor.exe" | "mcafee webadvisor.exe" => {
            "McAfee WebAdvisor is not the real-time scanner; closing it may disable its browser warnings."
        }
        "mcuicnt.exe" => {
            "McAfee interface only. The real-time scanning service remains protected."
        }
        "discord.exe" | "obs64.exe" | "obs32.exe" | "streamlabs.exe" | "streamlabs obs.exe" => {
            "Ask before closing: this may interrupt a call, live stream, or recording."
        }
        "parsec.exe" | "parsecd.exe" => {
            "Closing Parsec disconnects remote access. This is never closed automatically."
        }
        "notepad.exe" => {
            "Close only after saving any open notes. This app is never force-closed."
        }
        "qtwebengineprocess.exe" | "msedgewebview2.exe" | "crashpad_handler.exe" => {
            "This is an app-owned helper; close its parent app instead."
        }
        _ if recommended => {
            "Verified optional app. It can be closed while not in use."
        }
        _ if name_is_recommended => {
            "The name matches an optional app, but its vendor path was not verified; it will not be preselected."
        }
        _ => {
            "Not confidently identified. Review its name and file location before closing."
        }
    };
    Classification {
        can_close: true,
        recommended,
        background_mode_auto,
        classification: if recommended {
            "Optional app"
        } else if asks_before_close {
            "Ask first"
        } else {
            "Review"
        },
        reason,
    }
}

fn has_expected_vendor_path(name: &str, path: &str) -> bool {
    let path = normalize_path(path);
    let has = |fragment: &str| path.contains(fragment);
    match name {
        "auepmaster.exe" | "aueplauncher.exe" => has(r"\amd\"),
        "sursvc.exe" => has(r"\intel\sur\"),
        "dsatray.exe" | "dsauninstaller.exe" => {
            has(r"\intel\driver and support assistant\")
        }
        "lghub_updater.exe" => has(r"\lghub\"),
        "logioptionsplusupdater.exe" => has(r"\logioptionsplus\"),
        "medal.exe" | "medalencoder.exe" => has(r"\medal"),
        "overwolf.exe" | "overwolfbrowser.exe" => has(r"\overwolf"),
        "steelseriesgg.exe" | "steelseriesggclient.exe" | "steelseriesengine.exe" => {
            has(r"\steelseries")
        }
        "gamebar.exe" | "gamebarftserver.exe" => {
            has(r"\windowsapps\microsoft.xboxgamingoverlay")
        }
        "notepad.exe" => {
            has(r"\windows\system32\notepad.exe")
                || has(r"\windowsapps\microsoft.windowsnotepad")
        }
        "msedgewebview2.exe" | "msedgewebviewnssm.exe" => {
            has(r"\microsoft\edgewebview\application\")
        }
        "parsec.exe" | "parsecd.exe" => has(r"\parsec\"),
        "obs64.exe" | "obs32.exe" => has(r"\obs-studio\"),
        "streamlabs.exe" | "streamlabs obs.exe" => has(r"\streamlabs"),
        "discord.exe" => has(r"\discord"),
        "signalrgb.exe" => has(r"\signalrgb"),
        "mcafeewebadvisor.exe" | "mcafee webadvisor.exe" => has(r"\webadvisor"),
        "mcuicnt.exe" => has(r"\mcafee"),
        _ => false,
    }
}

fn is_force_close_helper(name: &str, path: &str) -> bool {
    matches!(name, "auepmaster.exe" | "aueplauncher.exe")
        && has_expected_vendor_path(name, path)
}

fn is_protected_parent_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    is_protected_name(&lower)
        || matches!(
            lower.as_str(),
            "opti gods.exe"
                | "parsec.exe"
                | "parsecd.exe"
                | "obs64.exe"
                | "obs32.exe"
                | "streamlabs.exe"
                | "streamlabs obs.exe"
                | "discord.exe"
                | "signalrgb.exe"
                | "lghub.exe"
                | "lghub_agent.exe"
                | "logioptionsplus.exe"
                | "logioptionsplus_agent.exe"
                | "logitune.exe"
        )
}

fn protect_children_of_active_apps(processes: &mut [ReducerProcess]) {
    use std::collections::HashMap;
    let parents: HashMap<u32, (u32, String)> = processes
        .iter()
        .map(|process| (process.pid, (process.parent_pid, process.name.clone())))
        .collect();
    for process in processes.iter_mut() {
        let mut parent_pid = process.parent_pid;
        for _ in 0..24 {
            let Some((next_parent, parent_name)) = parents.get(&parent_pid) else {
                break;
            };
            if is_protected_parent_name(parent_name) {
                process.can_close = false;
                process.recommended = false;
                process.background_mode_auto = false;
                process.classification = "Protected helper".into();
                process.reason =
                    "This process belongs to an active browser, device app, capture app, or Opti Gods.".into();
                break;
            }
            if *next_parent == parent_pid {
                break;
            }
            parent_pid = *next_parent;
        }
    }
}

fn apply_orphaned_webview_policy(processes: &mut [ReducerProcess]) {
    let live_pids: std::collections::HashSet<u32> =
        processes.iter().map(|process| process.pid).collect();
    for process in processes.iter_mut() {
        if !matches!(
            process.name.to_ascii_lowercase().as_str(),
            "msedgewebview2.exe" | "msedgewebviewnssm.exe"
        )
            || process.parent_pid == 0
            || live_pids.contains(&process.parent_pid)
            || !process
                .image_path
                .as_deref()
                .map(|path| has_expected_vendor_path(&process.name.to_ascii_lowercase(), path))
                .unwrap_or(false)
        {
            continue;
        }
        process.can_close = true;
        process.recommended = true;
        process.background_mode_auto = true;
        process.classification = "Orphaned WebView helper".into();
        process.reason =
            "Its parent process has exited; the Microsoft-signed WebView helper may be closed.".into();
    }
}

fn apply_signalrgb_duplicate_policy(processes: &mut [ReducerProcess]) {
    let mut groups: std::collections::HashMap<String, Vec<usize>> =
        std::collections::HashMap::new();
    for (index, process) in processes.iter().enumerate() {
        if process.name.eq_ignore_ascii_case("SignalRGB.exe") {
            if let Some(path) = process.image_path.as_deref() {
                if has_expected_vendor_path("signalrgb.exe", path) {
                    groups
                        .entry(normalize_path(path))
                        .or_default()
                        .push(index);
                }
            }
        }
    }
    for indices in groups.values_mut() {
        indices.sort_by_key(|index| processes[*index].pid);
        if indices.len() == 1 {
            let process = &mut processes[indices[0]];
            process.can_close = false;
            process.recommended = false;
            process.background_mode_auto = false;
            process.classification = "Device control".into();
            process.reason =
                "SignalRGB controls device lighting. One instance is kept open.".into();
            continue;
        }
        for index in indices.iter().skip(1) {
            let process = &mut processes[*index];
            if process.foreground {
                continue;
            }
            process.can_close = true;
            process.recommended = true;
            process.background_mode_auto = true;
            process.classification = "Duplicate app".into();
            process.reason =
                "An earlier SignalRGB instance is kept for lighting; this extra app instance may be closed.".into();
        }
    }
}

#[cfg(windows)]
fn windows_root() -> String {
    std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string())
}

#[cfg(windows)]
fn foreground_process_id() -> u32 {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let window = GetForegroundWindow();
        let mut pid = 0;
        if window.0.is_null() {
            return 0;
        }
        GetWindowThreadProcessId(window, Some(&mut pid));
        pid
    }
}

#[cfg(windows)]
struct OwnedHandle(windows::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
fn inspect_process(pid: u32) -> (Option<String>, u64) {
    use windows::core::PWSTR;
    use windows::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    let Ok(handle) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else {
        return (None, 0);
    };
    let handle = OwnedHandle(handle);

    let mut path_buffer = [0u16; 2048];
    let mut path_len = path_buffer.len() as u32;
    let image_path = unsafe {
        QueryFullProcessImageNameW(
            handle.0,
            PROCESS_NAME_WIN32,
            PWSTR(path_buffer.as_mut_ptr()),
            &mut path_len,
        )
        .ok()
    }
    .map(|_| String::from_utf16_lossy(&path_buffer[..path_len as usize]));

    let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    let mut counters = PROCESS_MEMORY_COUNTERS {
        cb: size,
        ..Default::default()
    };
    let working_set_bytes =
        if unsafe { K32GetProcessMemoryInfo(handle.0, &mut counters, size) }.as_bool() {
            counters.WorkingSetSize as u64
        } else {
            0
        };

    (image_path, working_set_bytes)
}

#[cfg(windows)]
fn scan_processes() -> Result<ReducerSnapshot, String> {
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }
        .map_err(|error| format!("Could not enumerate Windows processes: {}", error.message()))?;
    let snapshot = OwnedHandle(snapshot);

    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    let mut processes = Vec::new();
    let foreground_pid = foreground_process_id();
    if unsafe { Process32FirstW(snapshot.0, &mut entry) }.is_ok() {
        loop {
            let name_len = entry
                .szExeFile
                .iter()
                .position(|&character| character == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..name_len]);
            let pid = entry.th32ProcessID;
            let (image_path, working_set_bytes) = inspect_process(pid);
            let foreground = pid != 0 && pid == foreground_pid;
            let decision =
                classify_process(&name, image_path.as_deref(), &windows_root(), foreground);
            processes.push(ReducerProcess {
                name,
                pid,
                parent_pid: entry.th32ParentProcessID,
                working_set_bytes,
                image_path,
                foreground,
                can_close: decision.can_close,
                recommended: decision.recommended,
                background_mode_auto: decision.background_mode_auto,
                classification: decision.classification.to_string(),
                reason: decision.reason.to_string(),
            });

            if unsafe { Process32NextW(snapshot.0, &mut entry) }.is_err() {
                break;
            }
        }
    }

    protect_children_of_active_apps(&mut processes);
    apply_orphaned_webview_policy(&mut processes);
    apply_signalrgb_duplicate_policy(&mut processes);

    processes.sort_by(|a, b| {
        b.working_set_bytes
            .cmp(&a.working_set_bytes)
            .then(
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase()),
            )
            .then(a.pid.cmp(&b.pid))
    });

    let mut memory = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    let (available_physical_bytes, total_physical_bytes) =
        if unsafe { GlobalMemoryStatusEx(&mut memory) }.is_ok() {
            (memory.ullAvailPhys, memory.ullTotalPhys)
        } else {
            (0, 0)
        };

    Ok(ReducerSnapshot {
        processes,
        available_physical_bytes,
        total_physical_bytes,
    })
}

#[cfg(windows)]
fn expected_publisher(name: &str) -> Option<&'static str> {
    match name.trim().to_ascii_lowercase().as_str() {
        "auepmaster.exe" | "aueplauncher.exe" => Some("Advanced Micro Devices|AMD"),
        "sursvc.exe" => Some("Intel"),
        "parsec.exe" | "parsecd.exe" => Some("Parsec"),
        "dsatray.exe" | "dsauninstaller.exe" => Some("Intel"),
        "lghub_updater.exe" | "logioptionsplusupdater.exe" => Some("Logitech"),
        "medal.exe" | "medalencoder.exe" => Some("Medal"),
        "overwolf.exe" | "overwolfbrowser.exe" => Some("Overwolf"),
        "steelseriesgg.exe" | "steelseriesggclient.exe" | "steelseriesengine.exe" => Some("SteelSeries"),
        "gamebar.exe"
        | "gamebarftserver.exe"
        | "notepad.exe"
        | "msedgewebview2.exe"
        | "msedgewebviewnssm.exe" => {
            Some("Microsoft")
        }
        "obs64.exe" | "obs32.exe" => Some("OBS"),
        "streamlabs.exe" | "streamlabs obs.exe" => Some("Streamlabs"),
        "discord.exe" => Some("Discord"),
        "mcafeewebadvisor.exe" | "mcafee webadvisor.exe" | "mcuicnt.exe" => Some("McAfee"),
        "signalrgb.exe" => Some("SignalRGB|WhirlwindFX"),
        _ => None,
    }
}

#[cfg(windows)]
fn verify_process_publisher(name: &str, path: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Some(expected) = expected_publisher(name) else {
        return Ok(());
    };
    if !has_expected_vendor_path(&name.to_ascii_lowercase(), path) {
        return Err(format!(
            "{} is not in its reviewed vendor folder; it was not closed.",
            name
        ));
    }
    let output = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$s=Get-AuthenticodeSignature -LiteralPath $env:OG_PROCESS_PATH -ErrorAction Stop; if($s.Status -ne 'Valid' -or -not $s.SignerCertificate){exit 3}; $s.SignerCertificate.Subject",
        ])
        .env("OG_PROCESS_PATH", path)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|error| format!("Could not verify the publisher for {name}: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "Windows did not confirm a valid digital signature for {name}; it was not closed."
        ));
    }
    let subject = String::from_utf8_lossy(&output.stdout)
        .trim()
        .to_ascii_lowercase();
    let expected_match = expected
        .split('|')
        .any(|publisher| subject.contains(&publisher.to_ascii_lowercase()));
    if !expected_match {
        return Err(format!(
            "{name} has an unexpected signer ({subject}); it was not closed."
        ));
    }
    Ok(())
}

#[cfg(windows)]
fn process_is_still_same(pid: u32, expected_path: &str) -> bool {
    inspect_process(pid)
        .0
        .map(|actual| normalize_path(&actual) == normalize_path(expected_path))
        .unwrap_or(false)
}

#[cfg(windows)]
fn process_pid_is_listed(pid: u32) -> Option<bool> {
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }.ok()?;
    let snapshot = OwnedHandle(snapshot);
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snapshot.0, &mut entry) }.is_err() {
        return None;
    }
    loop {
        if entry.th32ProcessID == pid {
            return Some(true);
        }
        if unsafe { Process32NextW(snapshot.0, &mut entry) }.is_err() {
            return Some(false);
        }
    }
}

#[cfg(windows)]
fn wait_for_process_exit(pid: u32, expected_path: &str, seconds: u64) -> bool {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(seconds);
    while std::time::Instant::now() < deadline {
        match inspect_process(pid).0 {
            Some(actual_path) if normalize_path(&actual_path) != normalize_path(expected_path) => {
                return true;
            }
            Some(_) => {}
            None if process_pid_is_listed(pid) == Some(false) => return true,
            None => {}
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    match inspect_process(pid).0 {
        Some(actual_path) => normalize_path(&actual_path) != normalize_path(expected_path),
        None => process_pid_is_listed(pid) == Some(false),
    }
}

#[cfg(windows)]
fn updater_install_is_running() -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = std::process::Command::new("tasklist")
        .args(["/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(output) = output else {
        return true;
    };
    let active: Vec<String> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            line.trim_start_matches('"')
                .split('"')
                .next()
                .map(str::to_ascii_lowercase)
        })
        .collect();
    [
        "msiexec.exe",
        "dsa_installer.exe",
        "dsauninstaller.exe",
        "lghub_installer.exe",
        "logioptionsplus_installer.exe",
    ]
    .iter()
    .any(|installer| active.iter().any(|name| name == installer))
}

#[cfg(windows)]
fn is_updater_process(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "dsatray.exe"
            | "dsauninstaller.exe"
            | "lghub_updater.exe"
            | "logioptionsplusupdater.exe"
    )
}

#[tauri::command]
pub fn scan_process_reducer() -> Result<ReducerSnapshot, String> {
    #[cfg(windows)]
    {
        scan_processes()
    }
    #[cfg(not(windows))]
    {
        Err("Live process reduction is available in the Windows desktop app.".into())
    }
}

#[cfg(windows)]
fn process_reducer_mode_paths() -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
    let local = std::env::var_os("LOCALAPPDATA")
        .ok_or_else(|| "Windows did not provide the local application-data folder.".to_string())?;
    let root = std::path::PathBuf::from(local)
        .join("gg.optigods.desktop")
        .join("process-reducer");
    Ok((root.join("services.json"), root.join("events.json")))
}

#[cfg(windows)]
fn read_process_reducer_mode_status() -> Result<ProcessReducerModeStatus, String> {
    let (state_path, events_path) = process_reducer_mode_paths()?;
    let saved = if state_path.exists() {
        let bytes = std::fs::read(&state_path)
            .map_err(|error| format!("Could not read the saved service state: {error}"))?;
        let state: SavedModeState = serde_json::from_slice(&bytes)
            .map_err(|error| format!("Saved service state is invalid: {error}"))?;
        if state.version != 1 {
            return Err("Saved service state has an unsupported version.".into());
        }
        ProcessReducerModeStatus {
            enabled: state.enabled,
            restore_pending: state.restore_pending,
            services: state.services.into_iter().map(|service| service.name).collect(),
            events: Vec::new(),
        }
    } else {
        ProcessReducerModeStatus::default()
    };
    let mut saved = saved;
    if events_path.exists() {
        let bytes = std::fs::read(&events_path)
            .map_err(|error| format!("Could not read the process-reducer log: {error}"))?;
        saved.events = serde_json::from_slice(&bytes)
            .map_err(|error| format!("Process-reducer log is invalid: {error}"))?;
    }
    Ok(saved)
}

#[cfg(not(windows))]
fn read_process_reducer_mode_status() -> Result<ProcessReducerModeStatus, String> {
    Ok(ProcessReducerModeStatus::default())
}

#[cfg(windows)]
fn run_process_reducer_service_script(enabled: bool) -> Result<(), String> {
    use base64::Engine as _;
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mode = if enabled { "Enable" } else { "Disable" };
    let source = include_str!("process_reducer_services.ps1").replace("__MODE__", mode);
    let encoded = base64::engine::general_purpose::STANDARD.encode(
        source
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<u8>>(),
    );
    let already_elevated = crate::win32::elevation::is_elevated().unwrap_or(false);
    let output = if already_elevated {
        std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-EncodedCommand",
                &encoded,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    } else {
        let wrapper = format!(
            "$exe=Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'; \
             $arg='-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {encoded}'; \
             $p=Start-Process -FilePath $exe -Verb RunAs -ArgumentList $arg -WindowStyle Hidden -Wait -PassThru; \
             exit $p.ExitCode"
        );
        std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &wrapper])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
    }
    .map_err(|error| format!("Could not start the elevated service change: {error}"))?;

    // Exit 5 means at least one saved service could not be restored. The
    // backup remains on disk so the user can retry; return its details.
    if !output.status.success() && output.status.code() != Some(5) {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if detail.is_empty() {
            "Windows did not approve the service change or the operation failed. No forceful fallback was used.".into()
        } else {
            format!("Service change failed or UAC was cancelled: {detail}")
        });
    }
    Ok(())
}

#[tauri::command]
pub fn get_process_reducer_mode_status() -> Result<ProcessReducerModeStatus, String> {
    read_process_reducer_mode_status()
}

#[cfg(windows)]
#[tauri::command]
pub fn set_process_reducer_mode(enabled: bool) -> Result<ProcessReducerModeStatus, String> {
    run_process_reducer_service_script(enabled)?;
    read_process_reducer_mode_status()
}

#[cfg(not(windows))]
#[tauri::command]
pub fn set_process_reducer_mode(_enabled: bool) -> Result<ProcessReducerModeStatus, String> {
    Err("Background app control is available in the Windows desktop app.".into())
}

#[tauri::command]
pub fn request_process_close(args: CloseProcessArgs) -> ProcessCloseResult {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let name = args.process_name.trim();
        if args.pid == 0 || is_protected_name(name) {
            return ProcessCloseResult {
                ok: false,
                message: "This process is protected and cannot be closed here.".into(),
            };
        }

        let (actual_path, _) = inspect_process(args.pid);
        let Some(actual_path) = actual_path else {
            return ProcessCloseResult {
                ok: false,
                message: "The process ended or its executable identity could not be verified. Scan again.".into(),
            };
        };
        let actual_name = std::path::Path::new(&actual_path)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or_default();
        if !actual_name.eq_ignore_ascii_case(name) {
            return ProcessCloseResult {
                ok: false,
                message: "The process name no longer matches its executable path. Scan again.".into(),
            };
        }
        if normalize_path(&actual_path) != normalize_path(&args.expected_image_path) {
            return ProcessCloseResult {
                ok: false,
                message:
                    "The process identity changed since the scan. Scan again before closing it."
                        .into(),
            };
        }

        if foreground_process_id() == args.pid {
            return ProcessCloseResult {
                ok: false,
                message: "The process is now the foreground app. Switch away and scan again."
                    .into(),
            };
        }

        let fresh_snapshot = match scan_processes() {
            Ok(snapshot) => snapshot,
            Err(error) => {
                return ProcessCloseResult {
                    ok: false,
                    message: format!("Could not safely recheck the process before closing it: {error}"),
                }
            }
        };
        let Some(fresh_process) = fresh_snapshot.processes.iter().find(|process| process.pid == args.pid) else {
            return ProcessCloseResult {
                ok: false,
                message: "The process changed or ended since the scan. Scan again.".into(),
            };
        };
        if !fresh_process.name.eq_ignore_ascii_case(name)
            || !fresh_process.can_close
            || normalize_path(fresh_process.image_path.as_deref().unwrap_or_default())
                != normalize_path(&actual_path)
        {
            return ProcessCloseResult {
                ok: false,
                message: format!(
                    "{} is protected or no longer eligible: {}",
                    name, fresh_process.reason
                ),
            };
        }
        if expected_publisher(name).is_some() {
            if let Err(message) = verify_process_publisher(name, &actual_path) {
                return ProcessCloseResult { ok: false, message };
            }
        }
        if is_updater_process(name) && updater_install_is_running() {
            return ProcessCloseResult {
                ok: false,
                message: format!(
                    "An installer is active. {name} (PID {}) was left open to avoid interrupting it.",
                    args.pid
                ),
            };
        }

        let pid = args.pid.to_string();
        let normal_close = std::process::Command::new("taskkill")
            .args(["/PID", &pid])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let normal_detail = match normal_close {
            Ok(output) if output.status.success() => String::new(),
            Ok(output) => {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                if stderr.is_empty() {
                    String::from_utf8_lossy(&output.stdout).trim().to_string()
                } else {
                    stderr
                }
            }
            Err(error) => format!("Could not request a normal close: {error}"),
        };

        let force_helper = is_force_close_helper(name, &actual_path);
        if wait_for_process_exit(args.pid, &actual_path, if force_helper { 5 } else { 1 }) {
            return ProcessCloseResult {
                ok: true,
                message: format!("{} (PID {}) closed after the normal request.", name, args.pid),
            };
        }

        if !force_helper {
            return ProcessCloseResult {
                ok: false,
                message: if normal_detail.is_empty() {
                    format!(
                        "{} (PID {}) stayed open after the normal close request. It is not approved for force-close.",
                        name, args.pid
                    )
                } else {
                    format!(
                        "{} (PID {}) stayed open after the normal request: {}. It is not approved for force-close.",
                        name, args.pid, normal_detail
                    )
                },
            };
        }
        if updater_install_is_running() {
            return ProcessCloseResult {
                ok: false,
                message: format!(
                    "An installer or updater is running. {} (PID {}) was not force-closed.",
                    name, args.pid
                ),
            };
        }
        if foreground_process_id() == args.pid
            || !process_is_still_same(args.pid, &actual_path)
            || verify_process_publisher(name, &actual_path).is_err()
        {
            return ProcessCloseResult {
                ok: false,
                message: format!(
                    "{} (PID {}) changed state or failed signature verification; force-close was refused.",
                    name, args.pid
                ),
            };
        }

        match std::process::Command::new("taskkill")
            .args(["/PID", &pid, "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            Ok(output) if output.status.success() => {
                let gone = wait_for_process_exit(args.pid, &actual_path, 2);
                ProcessCloseResult {
                    ok: gone,
                    message: if gone {
                        format!(
                            "{} (PID {}) was force-closed after signature and path verification.",
                            name, args.pid
                        )
                    } else {
                        format!(
                            "Windows accepted the force-close for {} (PID {}), but the process is still present.",
                            name, args.pid
                        )
                    },
                }
            }
            Ok(output) => {
                let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
                ProcessCloseResult {
                    ok: false,
                    message: if detail.is_empty() {
                        format!("Windows could not force-close {} (PID {}).", name, args.pid)
                    } else {
                        format!(
                            "Windows could not force-close {} (PID {}): {}",
                            name, args.pid, detail
                        )
                    },
                }
            }
            Err(error) => ProcessCloseResult {
                ok: false,
                message: format!("Could not start the verified helper close for {name}: {error}"),
            },
        }
    }
    #[cfg(not(windows))]
    {
        let _ = args;
        ProcessCloseResult {
            ok: false,
            message: "Process closing is available in the Windows desktop app.".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::classify_process;

    #[test]
    fn windows_servicing_and_security_processes_are_protected() {
        for name in [
            "TiWorker.exe",
            "TrustedInstaller.exe",
            "MoUsoCoreWorker.exe",
            "UsoCoreWorker.exe",
            "MsMpEng.exe",
        ] {
            let result = classify_process(
                name,
                Some(r"C:\Program Files\Example\app.exe"),
                r"C:\Windows",
                false,
            );
            assert!(!result.can_close, "{name} must be protected");
            assert!(!result.recommended, "{name} must never be preselected");
        }
    }

    #[test]
    fn windows_directory_processes_are_protected_even_when_unfamiliar() {
        let result = classify_process(
            "UnknownWindowsWorker.exe",
            Some(r"C:\Windows\System32\UnknownWindowsWorker.exe"),
            r"C:\Windows",
            false,
        );
        assert!(!result.can_close);
        assert_eq!(result.classification, "Protected");
    }

    #[test]
    fn discord_requires_a_manual_choice_and_is_not_auto_selected() {
        let result = classify_process(
            "Discord.exe",
            Some(r"C:\Users\Player\AppData\Local\Discord\Discord.exe"),
            r"C:\Windows",
            false,
        );
        assert!(result.can_close);
        assert!(!result.recommended);
        assert!(!result.background_mode_auto);
    }

    #[test]
    fn browsers_are_protected_and_parsec_is_manual_only() {
        for browser in ["brave.exe", "chrome.exe", "msedge.exe"] {
            let result = classify_process(
                browser,
                Some(r"C:\Program Files\Browser\browser.exe"),
                r"C:\Windows",
                false,
            );
            assert!(!result.can_close, "{browser} must remain protected");
        }
        let parsec = classify_process(
            "parsec.exe",
            Some(r"C:\Program Files\Parsec\parsec.exe"),
            r"C:\Windows",
            false,
        );
        assert!(parsec.can_close);
        assert!(parsec.recommended);
        assert!(!parsec.background_mode_auto);
    }

    #[test]
    fn notepad_is_manual_only_and_verified_telemetry_can_be_automatic() {
        let notepad = classify_process(
            "notepad.exe",
            Some(r"C:\Windows\System32\notepad.exe"),
            r"C:\Windows",
            false,
        );
        assert!(notepad.can_close);
        assert!(notepad.recommended);
        assert!(!notepad.background_mode_auto);

        let telemetry = classify_process(
            "AUEPMaster.exe",
            Some(r"C:\Program Files\AMD\CNext\CNext\AUEPMaster.exe"),
            r"C:\Windows",
            false,
        );
        assert!(telemetry.recommended);
        assert!(telemetry.background_mode_auto);
    }

    #[test]
    fn duplicate_signalrgb_keeps_one_lighting_instance() {
        use super::{apply_signalrgb_duplicate_policy, ReducerProcess};
        let mut processes = vec![
            ReducerProcess {
                name: "SignalRGB.exe".into(),
                pid: 10,
                parent_pid: 1,
                working_set_bytes: 100,
                image_path: Some(r"C:\Program Files\SignalRGB\SignalRGB.exe".into()),
                foreground: false,
                can_close: false,
                recommended: false,
                background_mode_auto: false,
                classification: "Device control".into(),
                reason: "one".into(),
            },
            ReducerProcess {
                name: "SignalRGB.exe".into(),
                pid: 11,
                parent_pid: 1,
                working_set_bytes: 100,
                image_path: Some(r"C:\Program Files\SignalRGB\SignalRGB.exe".into()),
                foreground: false,
                can_close: false,
                recommended: false,
                background_mode_auto: false,
                classification: "Device control".into(),
                reason: "one".into(),
            },
        ];
        apply_signalrgb_duplicate_policy(&mut processes);
        assert!(!processes[0].can_close);
        assert!(processes[1].can_close);
        assert!(processes[1].background_mode_auto);
    }

    #[test]
    fn only_parentless_signed_path_webview_helpers_become_auto_candidates() {
        use super::{apply_orphaned_webview_policy, protect_children_of_active_apps, ReducerProcess};
        let orphan = ReducerProcess {
            name: "msedgewebview2.exe".into(),
            pid: 30,
            parent_pid: 99,
            working_set_bytes: 100,
            image_path: Some(r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\123\msedgewebview2.exe".into()),
            foreground: false,
            can_close: true,
            recommended: false,
            background_mode_auto: false,
            classification: "Review".into(),
            reason: "helper".into(),
        };
        let mut orphaned = vec![orphan.clone()];
        protect_children_of_active_apps(&mut orphaned);
        apply_orphaned_webview_policy(&mut orphaned);
        assert!(orphaned[0].recommended);
        assert!(orphaned[0].background_mode_auto);

        let parent = ReducerProcess {
            name: "Opti Gods.exe".into(),
            pid: 99,
            parent_pid: 1,
            working_set_bytes: 100,
            image_path: None,
            foreground: false,
            can_close: false,
            recommended: false,
            background_mode_auto: false,
            classification: "Protected".into(),
            reason: "active app".into(),
        };
        let mut active_child = vec![parent, orphan];
        protect_children_of_active_apps(&mut active_child);
        apply_orphaned_webview_policy(&mut active_child);
        assert!(!active_child[1].can_close);
        assert!(!active_child[1].background_mode_auto);
    }

    #[test]
    fn unknown_third_party_processes_require_review() {
        let result = classify_process(
            "VendorWorker.exe",
            Some(r"C:\Program Files\Vendor\worker.exe"),
            r"C:\Windows",
            false,
        );
        assert!(result.can_close);
        assert!(!result.recommended);
        assert_eq!(result.classification, "Review");
    }

    #[test]
    fn inaccessible_process_paths_cannot_be_closed() {
        let result = classify_process("Unverified.exe", None, r"C:\Windows", false);
        assert!(!result.can_close);
        assert_eq!(result.classification, "Unverified");
    }

    #[test]
    fn mcafee_security_services_are_protected_but_webadvisor_is_reviewable() {
        let engine = classify_process(
            "McAfeeAMCore.exe",
            Some(r"C:\Program Files\McAfee\AMCore\mcafeeamcore.exe"),
            r"C:\Windows",
            false,
        );
        assert!(!engine.can_close);

        let webadvisor = classify_process(
            "McAfeeWebAdvisor.exe",
            Some(r"C:\Program Files\McAfee\WebAdvisor\McAfeeWebAdvisor.exe"),
            r"C:\Windows",
            false,
        );
        assert!(webadvisor.can_close);
        assert!(webadvisor.recommended);
    }

    #[test]
    fn foreground_apps_are_not_selectable_even_if_they_are_optional() {
        let result = classify_process(
            "Discord.exe",
            Some(r"C:\Users\Player\AppData\Local\Discord\Discord.exe"),
            r"C:\Windows",
            true,
        );
        assert!(!result.can_close);
        assert!(!result.recommended);
        assert_eq!(result.classification, "Foreground");
    }
}
