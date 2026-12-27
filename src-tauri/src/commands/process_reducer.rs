//! Live, per-PID process inventory and conservative app closing.
//!
//! The reducer deliberately does not force-kill processes or select unknown
//! processes automatically. It shows every Task Manager process, including
//! protected Windows processes, and lets the user review optional third-party
//! processes before asking Windows to close an exact PID.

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
    // Remote-control/support tools: keep a support session alive.
    "parsec.exe",
    "parsecd.exe",
    "anydesk.exe",
    "rustdesk.exe",
    "teamviewer.exe",
    "teamviewer_service.exe",
    "remoting_host.exe",
];

/// Apps that are commonly optional when the user is not actively using them.
/// These are only preselected after an explicit click; they are never closed
/// automatically and the UI asks for confirmation with the exact process list.
const RECOMMENDED_APP_NAMES: &[&str] = &[
    "chrome.exe",
    "msedge.exe",
    "brave.exe",
    "firefox.exe",
    "opera.exe",
    "discord.exe",
    "spotify.exe",
    "teams.exe",
    "ms-teams.exe",
    "slack.exe",
    "zoom.exe",
    "steam.exe",
    "steamwebhelper.exe",
    "epicgameslauncher.exe",
    "epicwebhelper.exe",
    "battle.net.exe",
    "eadesktop.exe",
    "upc.exe",
    "googledrivefs.exe",
    "onedrive.exe",
    "dropbox.exe",
    "googleplaygames.exe",
    "yourphone.exe",
    "phoneexperiencehost.exe",
    "xboxpcapp.exe",
    "mcafeewebadvisor.exe",
    "mcafee webadvisor.exe",
    "mcuicnt.exe",
];

#[derive(Serialize, Clone, Debug)]
pub struct ReducerProcess {
    pub name: String,
    pub pid: u32,
    pub working_set_bytes: u64,
    pub image_path: Option<String>,
    pub foreground: bool,
    pub can_close: bool,
    pub recommended: bool,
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

struct Classification {
    can_close: bool,
    recommended: bool,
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
            classification: "Foreground",
            reason: "This is the active foreground app. Switch away before closing it.",
        };
    }

    if is_protected_name(&lower_name) {
        return Classification {
            can_close: false,
            recommended: false,
            classification: "Protected",
            reason: "Windows, security, driver, game, or remote-support process is protected.",
        };
    }

    let Some(path) = image_path.filter(|path| !path.trim().is_empty()) else {
        return Classification {
            can_close: false,
            recommended: false,
            classification: "Unverified",
            reason: "Windows did not provide this process path, so Opti Gods will not close it.",
        };
    };

    if is_under_windows_directory(path, windows_root) {
        return Classification {
            can_close: false,
            recommended: false,
            classification: "Protected",
            reason: "The executable is inside the Windows directory.",
        };
    }

    let recommended = RECOMMENDED_APP_NAMES.contains(&lower_name.as_str());
    let reason = match lower_name.as_str() {
        "mcafeewebadvisor.exe" | "mcafee webadvisor.exe" => {
            "McAfee WebAdvisor is not the real-time scanner; closing it may disable its browser warnings."
        }
        "mcuicnt.exe" => {
            "McAfee interface only. The real-time scanning service remains protected."
        }
        _ if recommended => {
            "Recognized optional app. Close only when you are not using it."
        }
        _ => {
            "Not confidently identified. Review its name and file location before closing."
        }
    };
    Classification {
        can_close: true,
        recommended,
        classification: if recommended {
            "Optional app"
        } else {
            "Review"
        },
        reason,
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
                working_set_bytes,
                image_path,
                foreground,
                can_close: decision.can_close,
                recommended: decision.recommended,
                classification: decision.classification.to_string(),
                reason: decision.reason.to_string(),
            });

            if unsafe { Process32NextW(snapshot.0, &mut entry) }.is_err() {
                break;
            }
        }
    }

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

        let decision = classify_process(name, Some(&actual_path), &windows_root(), false);
        if !decision.can_close {
            return ProcessCloseResult {
                ok: false,
                message: decision.reason.into(),
            };
        }

        let pid = args.pid.to_string();
        match std::process::Command::new("taskkill")
            .args(["/PID", &pid])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            Ok(output) if output.status.success() => ProcessCloseResult {
                ok: true,
                message: format!(
                    "Windows received a non-forced close request for {} (PID {}).",
                    name, args.pid
                ),
            },
            Ok(output) => {
                let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
                ProcessCloseResult {
                    ok: false,
                    message: if detail.is_empty() {
                        format!(
                            "Windows did not close {} (PID {}). It may be busy or protected.",
                            name, args.pid
                        )
                    } else {
                        detail
                    },
                }
            }
            Err(error) => ProcessCloseResult {
                ok: false,
                message: format!("Could not request a normal close: {error}"),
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
    fn known_optional_apps_are_recommended_but_not_automatically_selected() {
        let result = classify_process(
            "Discord.exe",
            Some(r"C:\Users\Player\AppData\Local\Discord\Discord.exe"),
            r"C:\Windows",
            false,
        );
        assert!(result.can_close);
        assert!(result.recommended);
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
