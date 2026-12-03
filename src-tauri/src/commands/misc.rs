// Miscellaneous utility commands for the Opti Gods desktop shell.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};

#[path = "nvidia_display.rs"]
mod nvidia_display;
#[cfg(windows)]
#[path = "script_tweak_diagnostics.rs"]
mod script_tweak_diagnostics;
#[cfg(windows)]
#[path = "nvidia_profile.rs"]
mod nvidia_profile;

const MSI_UTILITY_SHA256: &str = "695800afad96f858a3f291b7df21c16649528f13d39b63fb7c233e5676c8df6f";
const PROFILE_INSPECTOR_SHA256: &str = "1ebd8129b3c564bf226291fb3344819fd59668066f0c5e03334a69a04a62859e";
const PROFILE_REFERENCE_SHA256: &str = "0ea7b055aee5c543047243d2dd7abdd1b8c6d96f5d2b7bb5fe17be8130e005ef";
const PROFILE_CONFIG_SHA256: &str = "051099983b896673909e01a1f631b6652abb88da95c9f06f3efef4be033091fa";
const PROFILE_PRESET_SHA256: &str = "4fb0dee44642bf9fe23e147096d876974c22c30e556bb8309d35f80fbbb172bb";
const BASE_PROD: &str = "https://optigods.com";
const MSI_TWEAK_ID: &str = "OpenMsiUtilityPro";
const PRESET_TWEAK_ID: &str = "ImportNvidiaPresetPro";
static NVIDIA_PRESET_IMPORT_CANCELLED: AtomicBool = AtomicBool::new(false);

#[derive(Deserialize)]
pub struct ProToolArgs {
    pub ticket: String,
    pub native_auth: String,
    pub control_step: Option<String>,
}

#[derive(Deserialize)]
pub struct ScriptTweakArgs {
    pub id: String,
    pub native_auth: Option<String>,
    pub pro_session: Option<String>,
    pub device_id: Option<String>,
}

fn verify_sha256(path: &std::path::Path, expected: &str) -> Result<(), String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Read bundled tool failed: {e}"))?;
    let digest = format!("{:x}", Sha256::digest(&bytes));
    if digest != expected {
        return Err(format!("Bundled tool hash mismatch; expected {expected}, got {digest}."));
    }
    Ok(())
}

fn verify_nvidia_bundle(dir: &std::path::Path) -> Result<(), String> {
    verify_sha256(&dir.join("nvidiaProfileInspector.exe"), PROFILE_INSPECTOR_SHA256)?;
    verify_sha256(&dir.join("nvidiaProfileInspector.exe.config"), PROFILE_CONFIG_SHA256)?;
    verify_sha256(&dir.join("Reference.xml"), PROFILE_REFERENCE_SHA256)?;
    verify_sha256(&dir.join("OptiGods-Global-utf8.nip"), PROFILE_PRESET_SHA256)?;
    Ok(())
}



fn nip_tag_value<'a>(section: &'a str, tag: &str) -> Option<&'a str> {
    let opening = format!("<{tag}>");
    let closing = format!("</{tag}>");
    let start = section.find(&opening)? + opening.len();
    let relative_end = section[start..].find(&closing)?;
    Some(section[start..start + relative_end].trim())
}

fn nip_numeric_value(raw: &str) -> Result<u64, String> {
    let value = raw.trim();
    if let Some(hex) = value.strip_prefix("0x").or_else(|| value.strip_prefix("0X")) {
        u64::from_str_radix(hex, 16).map_err(|error| format!("invalid NVIDIA profile value {value}: {error}"))
    } else {
        value.parse::<u64>().map_err(|error| format!("invalid NVIDIA profile value {value}: {error}"))
    }
}

#[derive(Debug, PartialEq, Eq)]
enum NipValue {
    Numeric(u64),
    Text { kind: String, value: String },
}

impl std::fmt::Display for NipValue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Numeric(value) => write!(f, "{value}"),
            Self::Text { kind, value } => write!(f, "{kind}({value})"),
        }
    }
}

fn xml_escape(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
        .replace('"', "&quot;").replace('\'', "&apos;")
}

fn xml_unescape(value: &str) -> String {
    value.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
        .replace("&apos;", "'").replace("&amp;", "&")
}

fn preset_with_explicit_gpu(xml: &str, value: &str) -> Result<String, String> {
    if parse_global_nip_settings(xml)?.len() != 14 || value.trim().is_empty()
        || value.eq_ignore_ascii_case("autoselect") {
        return Err("Explicit NVIDIA GPU selection was not resolved; no settings were changed.".into());
    }
    let setting = format!(
        "<ProfileSetting><SettingNameInfo>OpenGL rendering GPU</SettingNameInfo><SettingID>550564838</SettingID><SettingValue>{}</SettingValue><ValueType>String</ValueType></ProfileSetting></Settings>",
        xml_escape(value),
    );
    let expanded = xml.replacen("</Settings>", &setting, 1);
    if parse_global_nip_settings(&expanded)?.len() != 15 {
        return Err("The complete NVIDIA preset must contain 15 settings.".into());
    }
    Ok(expanded)
}

fn parse_global_nip_settings(xml: &str) -> Result<std::collections::HashMap<u32, NipValue>, String> {
    for profile_chunk in xml.split("<Profile>").skip(1) {
        let profile = profile_chunk.split("</Profile>").next().unwrap_or(profile_chunk);
        if nip_tag_value(profile, "ProfileName") != Some("_GLOBAL_DRIVER_PROFILE") {
            continue;
        }
        let mut settings = std::collections::HashMap::new();
        for setting_chunk in profile.split("<ProfileSetting>").skip(1) {
            let setting = setting_chunk.split("</ProfileSetting>").next().unwrap_or(setting_chunk);
            let (Some(id_text), Some(value_text)) = (nip_tag_value(setting, "SettingID"), nip_tag_value(setting, "SettingValue")) else {
                continue;
            };
            let id = id_text.parse::<u32>().map_err(|error| format!("invalid NVIDIA setting ID {id_text}: {error}"))?;
            let kind = nip_tag_value(setting, "ValueType").unwrap_or("Dword");
            let value = if matches!(kind, "String" | "AnsiString" | "Binary") {
                NipValue::Text { kind: kind.into(), value: xml_unescape(value_text) }
            } else {
                NipValue::Numeric(nip_numeric_value(value_text)?)
            };
            if settings.insert(id, value).is_some() {
                return Err(format!("NVIDIA export contains duplicate global setting ID {id}."));
            }
        }
        return Ok(settings);
    }
    Err("NVIDIA export did not contain the global driver profile.".into())
}

fn global_profile_backup_xml(xml: &str) -> Option<String> {
    for chunk in xml.split("<Profile>").skip(1) {
        let profile = chunk.split("</Profile>").next()?;
        if nip_tag_value(profile, "ProfileName") == Some("_GLOBAL_DRIVER_PROFILE") {
            return Some(format!("<?xml version=\"1.0\" encoding=\"utf-8\"?><ArrayOfProfile><Profile>{profile}</Profile></ArrayOfProfile>"));
        }
    }
    None
}

fn verify_global_nip_settings(expected_xml: &str, exported_xml: &str) -> Result<usize, String> {
    let expected = parse_global_nip_settings(expected_xml)?;
    let exported = parse_global_nip_settings(exported_xml)?;
    let mut ids: Vec<u32> = expected.keys().copied().collect();
    ids.sort_unstable();
    let mut mismatches = Vec::new();
    for id in ids {
        let expected_value = &expected[&id];
        match exported.get(&id) {
            Some(actual_value) if actual_value == expected_value => {}
            Some(actual_value) => mismatches.push(format!("{id} was {actual_value}, expected {expected_value}")),
            None => mismatches.push(format!("{id} was missing")),
        }
    }
    let mut unexpected_ids: Vec<u32> = exported.keys().copied().filter(|id| !expected.contains_key(id)).collect();
    unexpected_ids.sort_unstable();
    if !unexpected_ids.is_empty() {
        mismatches.push(format!("unexpected customized global setting IDs: {}", unexpected_ids.iter().take(8).map(u32::to_string).collect::<Vec<_>>().join(", ")));
    }
    if !mismatches.is_empty() {
        return Err(format!("global-profile readback mismatch: {}", mismatches.into_iter().take(4).collect::<Vec<_>>().join("; ")));
    }
    Ok(expected.len())
}

#[cfg(test)]
mod nvidia_profile_readback_tests {
    use super::{global_profile_backup_xml, verify_global_nip_settings, preset_with_explicit_gpu, parse_global_nip_settings, NipValue};

    const EXPECTED: &str = r#"<ArrayOfProfile><Profile><ProfileName>_GLOBAL_DRIVER_PROFILE</ProfileName><Settings><ProfileSetting><SettingID>1</SettingID><SettingValue>10</SettingValue></ProfileSetting><ProfileSetting><SettingID>2</SettingID><SettingValue>0</SettingValue></ProfileSetting></Settings></Profile></ArrayOfProfile>"#;

    #[test]
    fn compares_values_from_global_profile_and_normalizes_hex() {
        let exported = r#"<ArrayOfProfile><Profile><ProfileName>_GLOBAL_DRIVER_PROFILE</ProfileName><Settings><ProfileSetting><SettingID>1</SettingID><SettingValue>0xA</SettingValue></ProfileSetting><ProfileSetting><SettingID>2</SettingID><SettingValue>0</SettingValue></ProfileSetting></Settings></Profile><Profile><ProfileName>GameProfile</ProfileName><Settings><ProfileSetting><SettingID>1</SettingID><SettingValue>99</SettingValue></ProfileSetting></Settings></Profile></ArrayOfProfile>"#;
        assert_eq!(verify_global_nip_settings(EXPECTED, exported).unwrap(), 2);
    }

    #[test]
    fn rejects_unlisted_global_customizations_after_driver_default_reset() {
        let exported = r#"<ArrayOfProfile><Profile><ProfileName>_GLOBAL_DRIVER_PROFILE</ProfileName><Settings><ProfileSetting><SettingID>1</SettingID><SettingValue>10</SettingValue></ProfileSetting><ProfileSetting><SettingID>2</SettingID><SettingValue>0</SettingValue></ProfileSetting><ProfileSetting><SettingID>3</SettingID><SettingValue>99</SettingValue></ProfileSetting></Settings></Profile></ArrayOfProfile>"#;
        assert!(verify_global_nip_settings(EXPECTED, exported).unwrap_err().contains("unexpected customized global setting IDs: 3"));
    }

    #[test]
    fn rejects_values_that_did_not_persist() {
        let exported = r#"<ArrayOfProfile><Profile><ProfileName>_GLOBAL_DRIVER_PROFILE</ProfileName><Settings><ProfileSetting><SettingID>1</SettingID><SettingValue>10</SettingValue></ProfileSetting><ProfileSetting><SettingID>2</SettingID><SettingValue>1</SettingValue></ProfileSetting></Settings></Profile></ArrayOfProfile>"#;
        assert!(verify_global_nip_settings(EXPECTED, exported).unwrap_err().contains("2 was 1, expected 0"));
    }

    #[test]
    fn rollback_snapshot_excludes_application_profiles() {
        let source = format!("{EXPECTED}<Profile><ProfileName>GameProfile</ProfileName></Profile>");
        let backup = global_profile_backup_xml(&source).unwrap();
        assert!(!backup.contains("GameProfile"));
        assert_eq!(verify_global_nip_settings(EXPECTED, &backup).unwrap(), 2);
    }

    #[test]
    fn complete_preset_includes_refresh_fixed_refresh_and_explicit_gpu() {
        let static_xml = include_str!("../../resources/nvidia-profile-inspector/OptiGods-Global-utf8.nip");
        let complete = preset_with_explicit_gpu(static_xml, "driver-GPU<&>value").unwrap();
        let settings = parse_global_nip_settings(&complete).unwrap();
        assert_eq!(settings.len(), 15);
        assert_eq!(settings[&0x0064b541], NipValue::Numeric(1));
        assert_eq!(settings[&0x10a879cf], NipValue::Numeric(4));
        assert_eq!(settings[&0x20d0f3e6], NipValue::Text { kind: "String".into(), value: "driver-GPU<&>value".into() });
        assert_eq!(verify_global_nip_settings(&complete, &complete).unwrap(), 15);
        assert!(preset_with_explicit_gpu(static_xml, "autoselect").is_err());
    }

    #[test]
    fn verifies_gpu_string_and_rejects_different_affinity() {
        let expected = "<Profile><ProfileName>_GLOBAL_DRIVER_PROFILE</ProfileName><Settings><ProfileSetting><SettingID>550564838</SettingID><SettingValue>driver-GPU-A</SettingValue><ValueType>String</ValueType></ProfileSetting></Settings></Profile>";
        assert_eq!(verify_global_nip_settings(expected, expected).unwrap(), 1);
        assert!(verify_global_nip_settings(expected, &expected.replace("driver-GPU-A", "autoselect")).is_err());
    }
}

#[cfg(windows)]
async fn export_customized_nvidia_profile(inspector_dir: &std::path::Path) -> Result<String, String> {
    export_customized_nvidia_profile_with_cancel(inspector_dir, true).await
}

#[cfg(windows)]
async fn export_customized_nvidia_profile_with_cancel(inspector_dir: &std::path::Path, allow_cancel: bool) -> Result<String, String> {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let scratch = std::env::temp_dir().join(format!("OptiGods-Nvidia-Readback-{}-{nonce}", std::process::id()));
    std::fs::create_dir(&scratch).map_err(|error| format!("Could not create NVIDIA readback workspace: {error}"))?;
    let result = async {
        for name in ["nvidiaProfileInspector.exe", "nvidiaProfileInspector.exe.config", "Reference.xml"] {
            std::fs::copy(inspector_dir.join(name), scratch.join(name))
                .map_err(|error| format!("Could not stage NVIDIA Profile Inspector for readback: {error}"))?;
        }
        let executable = scratch.join("nvidiaProfileInspector.exe");
        let mut child = tokio::process::Command::new(&executable)
            .arg("-exportCustomized")
            .current_dir(&scratch)
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Could not start NVIDIA profile readback: {error}"))?;
        let started = std::time::Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {}
                Err(error) => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return Err(format!("Could not check NVIDIA profile readback: {error}"));
                }
            }
            if allow_cancel && NVIDIA_PRESET_IMPORT_CANCELLED.load(Ordering::SeqCst) {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err("NVIDIA profile readback was cancelled.".into());
            }
            if started.elapsed() >= std::time::Duration::from_secs(20) {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err("NVIDIA Profile Inspector did not export the customized profile within 20 seconds.".into());
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        };
        if !status.success() {
            return Err(format!("NVIDIA Profile Inspector export exited with {status}."));
        }
        let mut candidates = Vec::new();
        let entries = std::fs::read_dir(&scratch).map_err(|error| format!("Could not read NVIDIA export workspace: {error}"))?;
        for entry in entries {
            let entry = entry.map_err(|error| format!("Could not inspect NVIDIA export workspace: {error}"))?;
            let path = entry.path();
            if path.extension().and_then(std::ffi::OsStr::to_str).is_some_and(|extension| extension.eq_ignore_ascii_case("nip")) {
                candidates.push(path);
            }
        }
        candidates.sort_by_key(|path| std::fs::metadata(path).and_then(|metadata| metadata.modified()).ok());
        let exported = candidates.pop().ok_or_else(|| "NVIDIA Profile Inspector exited successfully but wrote no customized .nip export.".to_string())?;
        std::fs::read_to_string(exported).map_err(|error| format!("Could not read NVIDIA customized-profile export: {error}"))
    }.await;
    let _ = std::fs::remove_dir_all(&scratch);
    result
}

#[cfg(windows)]
async fn restore_nvidia_global_profile_backup(inspector_dir: &std::path::Path, backup_xml: &str) -> Result<(), String> {
    reset_global_nvidia_profile_to_driver_defaults()?;
    let Some(global_backup) = global_profile_backup_xml(backup_xml) else {
        let exported = export_customized_nvidia_profile_with_cancel(inspector_dir, false).await?;
        if let Some(global) = global_profile_backup_xml(&exported) {
            if !parse_global_nip_settings(&global)?.is_empty() {
                return Err("Global NVIDIA rollback left unexpected customized settings.".into());
            }
        }
        return Ok(());
    };
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let backup_path = std::env::temp_dir().join(format!("OptiGods-Nvidia-Rollback-{}-{nonce}.nip", std::process::id()));
    std::fs::write(&backup_path, &global_backup).map_err(|error| format!("Could not stage the saved NVIDIA profile for rollback: {error}"))?;
    let result = async {
        let executable = inspector_dir.join("nvidiaProfileInspector.exe");
        let mut child = tokio::process::Command::new(&executable)
            .arg("-silentImport")
            .arg(&backup_path)
            .current_dir(inspector_dir)
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Could not start NVIDIA profile rollback: {error}"))?;
        let started = std::time::Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {}
                Err(error) => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return Err(format!("Could not check NVIDIA profile rollback: {error}"));
                }
            }
            if started.elapsed() >= std::time::Duration::from_secs(60) {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err("NVIDIA profile rollback exceeded 60 seconds.".into());
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        };
        if !status.success() { return Err(format!("NVIDIA profile rollback import exited with {status}.")); }
        let exported = export_customized_nvidia_profile_with_cancel(inspector_dir, false).await?;
        verify_global_nip_settings(&global_backup, &exported)?;
        Ok(())
    }.await;
    let _ = std::fs::remove_file(&backup_path);
    result
}

fn dvc_level_for_percent(min_level: i32, default_level: i32, max_level: i32, percent: u32) -> Result<i32, String> {
    if min_level >= max_level || default_level < min_level || default_level > max_level || percent > 100 {
        return Err("NVIDIA display reported an invalid Digital Vibrance range.".into());
    }
    // Control Panel percent is normalized over the reported full range.
    // defaultLevel is a driver default, not necessarily the 50% midpoint.
    let level = i64::from(min_level)
        + ((i64::from(max_level) - i64::from(min_level)) * i64::from(percent) + 50) / 100;
    Ok(level as i32)
}

#[cfg(test)]
mod digital_vibrance_tests {
    use super::dvc_level_for_percent;

    #[test]
    fn maps_85_percent_to_the_reported_driver_range() {
        assert_eq!(dvc_level_for_percent(0, 50, 100, 85).unwrap(), 85);
        assert_eq!(dvc_level_for_percent(0, 0, 63, 85).unwrap(), 54);
        assert_eq!(dvc_level_for_percent(-100, 0, 100, 85).unwrap(), 70);
        assert_eq!(dvc_level_for_percent(-63, 0, 63, 50).unwrap(), 0);
        assert_eq!(dvc_level_for_percent(-63, 0, 63, 0).unwrap(), -63);
        assert_eq!(dvc_level_for_percent(-63, 0, 63, 100).unwrap(), 63);
    }

    #[test]
    fn rejects_invalid_driver_ranges() {
        assert!(dvc_level_for_percent(10, 10, 10, 85).is_err());
        assert!(dvc_level_for_percent(20, 15, 10, 85).is_err());
        assert!(dvc_level_for_percent(0, 101, 100, 85).is_err());
        assert!(dvc_level_for_percent(0, 50, 100, 101).is_err());
    }
}

#[cfg(windows)]
type NvApiQueryInterfaceFn = unsafe extern "C" fn(u32) -> *mut std::ffi::c_void;
#[cfg(windows)]
type NvApiStatusFn = unsafe extern "C" fn() -> i32;
#[cfg(windows)]
type NvApiEnumDisplayHandleFn = unsafe extern "C" fn(u32, *mut *mut std::ffi::c_void) -> i32;
#[cfg(windows)]
type NvApiGetDvcInfoFn = unsafe extern "C" fn(*mut std::ffi::c_void, u32, *mut NvDisplayDvcInfo) -> i32;
#[cfg(windows)]
type NvApiSetDvcLevelFn = unsafe extern "C" fn(*mut std::ffi::c_void, u32, *mut NvDisplayDvcInfo) -> i32;
#[cfg(windows)]
type NvApiDrsCreateSessionFn = unsafe extern "C" fn(*mut *mut std::ffi::c_void) -> i32;
#[cfg(windows)]
type NvApiDrsSessionFn = unsafe extern "C" fn(*mut std::ffi::c_void) -> i32;
#[cfg(windows)]
type NvApiDrsGetBaseProfileFn = unsafe extern "C" fn(*mut std::ffi::c_void, *mut *mut std::ffi::c_void) -> i32;
#[cfg(windows)]
type NvApiDrsProfileFn = unsafe extern "C" fn(*mut std::ffi::c_void, *mut std::ffi::c_void) -> i32;

#[cfg(windows)]
#[repr(C)]
struct NvDisplayDvcInfo {
    version: u32,
    current_level: i32,
    min_level: i32,
    max_level: i32,
    default_level: i32,
}

#[cfg(windows)]
pub(super) struct NvApiLibrary {
    module: *mut std::ffi::c_void,
    query: NvApiQueryInterfaceFn,
    // Serialize initialize/use/unload across telemetry and profile mutations.
    _guard: std::sync::MutexGuard<'static, ()>,
}

#[cfg(windows)]
static NVAPI_SESSION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryExW(name: *const u16, file: *mut std::ffi::c_void, flags: u32) -> *mut std::ffi::c_void;
    fn GetProcAddress(module: *mut std::ffi::c_void, name: *const u8) -> *mut std::ffi::c_void;
    fn FreeLibrary(module: *mut std::ffi::c_void) -> i32;
}

#[cfg(windows)]
impl NvApiLibrary {
    pub(super) fn load() -> Result<Self, String> {
        let guard = NVAPI_SESSION_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        Self::load_with_guard(guard)
    }

    pub(super) fn try_load() -> Option<Self> {
        Self::load_with_guard(NVAPI_SESSION_LOCK.try_lock().ok()?).ok()
    }

    fn load_with_guard(guard: std::sync::MutexGuard<'static, ()>) -> Result<Self, String> {
        let dll_name = if cfg!(target_pointer_width = "64") { "nvapi64.dll" } else { "nvapi.dll" };
        let wide_name: Vec<u16> = dll_name.encode_utf16().chain(std::iter::once(0)).collect();
        let module = unsafe { LoadLibraryExW(wide_name.as_ptr(), std::ptr::null_mut(), 0x0000_0800) };
        if module.is_null() {
            return Err("NVIDIA driver API is unavailable. Verify that the NVIDIA display driver is installed.".into());
        }
        let export = unsafe { GetProcAddress(module, b"nvapi_QueryInterface\0".as_ptr()) };
        if export.is_null() {
            unsafe { FreeLibrary(module); }
            return Err("NVIDIA driver API is missing nvapi_QueryInterface.".into());
        }
        let query: NvApiQueryInterfaceFn = unsafe { std::mem::transmute(export) };
        let initialize_ptr = unsafe { query(0x0150_E828) };
        if initialize_ptr.is_null() {
            unsafe { FreeLibrary(module); }
            return Err("NVIDIA driver API initialization entry point is unavailable.".into());
        }
        let initialize: NvApiStatusFn = unsafe { std::mem::transmute(initialize_ptr) };
        let status = unsafe { initialize() };
        if status != 0 {
            unsafe { FreeLibrary(module); }
            return Err(format!("NVIDIA driver API initialization failed (status {status})."));
        }
        Ok(Self { module, query, _guard: guard })
    }

    pub(super) fn resolve(&self, id: u32, name: &str) -> Result<*mut std::ffi::c_void, String> {
        let function = unsafe { (self.query)(id) };
        if function.is_null() {
            return Err(format!("NVIDIA driver API function {name} is unavailable."));
        }
        Ok(function)
    }
}

#[cfg(windows)]
impl Drop for NvApiLibrary {
    fn drop(&mut self) {
        unsafe {
            let unload_ptr = (self.query)(0xD22B_DD7E);
            if !unload_ptr.is_null() {
                let unload: NvApiStatusFn = std::mem::transmute(unload_ptr);
                let _ = unload();
            }
            if !self.module.is_null() {
                let _ = FreeLibrary(self.module);
            }
        }
    }
}

#[cfg(windows)]
fn reset_global_nvidia_profile_to_driver_defaults() -> Result<(), String> {
    let api = NvApiLibrary::load()?;
    let create_ptr = api.resolve(0x0694_D52E, "DRS session creation")?;
    let destroy_ptr = api.resolve(0xDAD9_CFF8, "DRS session cleanup")?;
    let load_ptr = api.resolve(0x375D_BD6B, "DRS settings load")?;
    let get_base_ptr = api.resolve(0xDA84_66A0, "global NVIDIA profile lookup")?;
    let restore_ptr = api.resolve(0xFA5F_6134, "global NVIDIA profile reset")?;
    let save_ptr = api.resolve(0xFCBC_7E14, "DRS settings save")?;
    let create_session: NvApiDrsCreateSessionFn = unsafe { std::mem::transmute(create_ptr) };
    let destroy_session: NvApiDrsSessionFn = unsafe { std::mem::transmute(destroy_ptr) };
    let load_settings: NvApiDrsSessionFn = unsafe { std::mem::transmute(load_ptr) };
    let get_base_profile: NvApiDrsGetBaseProfileFn = unsafe { std::mem::transmute(get_base_ptr) };
    let restore_profile: NvApiDrsProfileFn = unsafe { std::mem::transmute(restore_ptr) };
    let save_settings: NvApiDrsSessionFn = unsafe { std::mem::transmute(save_ptr) };

    let mut session = std::ptr::null_mut();
    let create_status = unsafe { create_session(&mut session) };
    if create_status != 0 || session.is_null() {
        if !session.is_null() { let _ = unsafe { destroy_session(session) }; }
        return Err(format!("Could not create an NVIDIA DRS session (NVAPI status {create_status})."));
    }
    let result = (|| {
        let load_status = unsafe { load_settings(session) };
        if load_status != 0 { return Err(format!("Could not load NVIDIA driver profiles (NVAPI status {load_status}).")); }
        let mut profile = std::ptr::null_mut();
        let profile_status = unsafe { get_base_profile(session, &mut profile) };
        if profile_status != 0 || profile.is_null() {
            return Err(format!("Could not locate the NVIDIA global driver profile (NVAPI status {profile_status})."));
        }
        let reset_status = unsafe { restore_profile(session, profile) };
        if reset_status != 0 { return Err(format!("Could not reset unlisted NVIDIA global settings to driver defaults (NVAPI status {reset_status}).")); }
        let save_status = unsafe { save_settings(session) };
        if save_status != 0 { return Err(format!("Could not save NVIDIA global driver defaults (NVAPI status {save_status}).")); }
        Ok(())
    })();
    let destroy_status = unsafe { destroy_session(session) };
    match result {
        Err(error) => Err(error),
        Ok(()) if destroy_status == 0 => Ok(()),
        Ok(()) => Err(format!("NVIDIA DRS session cleanup failed (NVAPI status {destroy_status}).")),
    }
}

#[cfg(windows)]
#[derive(Clone)]
struct NvidiaDvcPreviousValue {
    display_index: u32,
    display_id: u32,
    output_id: u32,
    level: i32,
}

#[cfg(windows)]
struct NvidiaDvcApplySummary {
    supported_display_count: usize,
    unsupported_display_count: usize,
    previous_values: Vec<NvidiaDvcPreviousValue>,
    verified_levels: Vec<(u32, i32, i32, i32)>,
}

#[cfg(windows)]
struct NvidiaDvcDisplay {
    display_index: u32,
    display_id: u32,
    output_id: u32,
    handle: *mut std::ffi::c_void,
    current_level: i32,
    target_level: i32,
}

#[cfg(windows)]
const NVAPI_END_ENUMERATION: i32 = -7;
#[cfg(windows)]
const NVAPI_NOT_SUPPORTED: i32 = -104;

#[cfg(windows)]
fn dvc_info_version() -> u32 {
    (std::mem::size_of::<NvDisplayDvcInfo>() as u32) | (1 << 16)
}

#[cfg(windows)]
fn dvc_info(level: i32) -> NvDisplayDvcInfo {
    NvDisplayDvcInfo { version: dvc_info_version(), current_level: level, min_level: 0, max_level: 0, default_level: 0 }
}

#[cfg(windows)]
fn rollback_dvc_with_handles(
    set_dvc: NvApiSetDvcLevelFn,
    get_dvc: NvApiGetDvcInfoFn,
    changes: &[(u32, *mut std::ffi::c_void, u32, i32)],
) -> Vec<String> {
    let mut failures = Vec::new();
    for (display_index, handle, output_id, previous_level) in changes.iter().rev() {
        let mut restored = dvc_info(*previous_level);
        let set_status = unsafe { set_dvc(*handle, *output_id, &mut restored) };
        if set_status != 0 {
            failures.push(format!("display {} set status {}", display_index + 1, set_status));
            continue;
        }
        let mut info = dvc_info(0);
        let get_status = unsafe { get_dvc(*handle, *output_id, &mut info) };
        if get_status != 0 || info.current_level != *previous_level {
            failures.push(format!("display {} readback status {}", display_index + 1, get_status));
        }
    }
    failures
}

#[cfg(windows)]
fn apply_verified_nvidia_cpl_controls(gpu_name: &str) -> Result<(), String> {
    verify_nvidia_cpl_controls(gpu_name, false, false)
}

#[cfg(windows)]
fn verify_nvidia_cpl_controls(gpu_name: &str, preflight: bool, verify_only: bool) -> Result<(), String> {
    run_nvidia_cpl_controls(gpu_name, preflight, verify_only, None)
}

#[cfg(windows)]
fn run_nvidia_cpl_controls(gpu_name: &str, preflight: bool, verify_only: bool, step: Option<&str>) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    let mut command = Command::new(crate::commands::windows_powershell_executable());
    command.args(["-NoProfile", "-NonInteractive", "-Sta", "-Command", nvidia_cpl_process::BOOTSTRAP])
        .env_remove("PSModulePath")
        .env("OPTI_GPU_NAME", gpu_name)
        .env("OPTI_CPL_PREFLIGHT", if preflight { "1" } else { "0" })
        .env("OPTI_CPL_VERIFY_ONLY", if verify_only { "1" } else { "0" })
        .env("OPTI_CPL_STEP", step.unwrap_or(""))
        .creation_flags(0x0800_0000);
    let output = nvidia_cpl_process::run(&mut command, include_str!("nvidia-cpl-settings.ps1"),
        &NVIDIA_PRESET_IMPORT_CANCELLED, std::time::Duration::from_secs(40))?;
    let marker = if step == Some("open") { "NVIDIA Control Panel window verified." }
        else if step == Some("preview") { "Preview Performance and advanced 3D mode verified." }
        else if step == Some("physx") { "PhysX GPU selection verified." }
        else if preflight { "NVIDIA Control Panel navigation verified." }
        else { "PhysX GPU and preview Performance verified." };
    if !output.status.success()
        || !String::from_utf8_lossy(&output.stdout).contains(marker) {
        return Err(format!("NVIDIA Control Panel settings were not verified: {}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(())
}

#[cfg(windows)]
#[path = "nvidia_cpl_process.rs"]
mod nvidia_cpl_process;

#[cfg(windows)]
static NVIDIA_PRESET_IMPORT_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(windows)]
struct NvidiaMutationGuard;
#[cfg(windows)]
impl Drop for NvidiaMutationGuard {
    fn drop(&mut self) { NVIDIA_PRESET_IMPORT_BUSY.store(false, Ordering::SeqCst); }
}
#[cfg(windows)]
fn acquire_nvidia_mutation() -> Result<NvidiaMutationGuard, String> {
    NVIDIA_PRESET_IMPORT_BUSY.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "Another NVIDIA action is still running; retry after it finishes.".to_string())?;
    Ok(NvidiaMutationGuard)
}

#[cfg(windows)]
fn nvidia_driver_fingerprint(api: &NvApiLibrary) -> Result<String, String> {
    type GetDriver = unsafe extern "C" fn(*mut u32, *mut i8) -> i32;
    let pointer = api.resolve(0x2926_AAAD, "NVIDIA driver version")?;
    let get_driver: GetDriver = unsafe { std::mem::transmute(pointer) };
    let mut version = 0;
    let mut branch = [0i8; 64];
    let status = unsafe { get_driver(&mut version, branch.as_mut_ptr()) };
    if status != 0 { return Err(format!("NVIDIA driver version read failed ({status}).")); }
    let branch = branch.iter().take_while(|c| **c != 0).map(|c| *c as u8).collect::<Vec<_>>();
    Ok(format!("{version}:{}", String::from_utf8_lossy(&branch)))
}

/// Why the saved NVIDIA preset no longer counts, or why it could not be checked.
#[cfg(windows)]
enum NvidiaPresetCheck {
    Current,
    /// Proven different: driver changed, a setting differs, or vibrance is not 85%.
    Changed(String),
    /// NVIDIA could not be read right now (driver starting, session busy).
    /// Never shown as Missing; the saved result stays until a real readback.
    Unknown(String),
}

#[cfg(windows)]
fn check_nvidia_preset_once() -> NvidiaPresetCheck {
    use NvidiaPresetCheck::*;
    let api = match NvApiLibrary::load() { Ok(api) => api, Err(e) => return Unknown(e) };
    let fingerprint = match nvidia_driver_fingerprint(&api) { Ok(f) => f, Err(e) => return Unknown(e) };
    use crate::win32::registry::{read_value, Hive, RegValue};
    match read_value(Hive::CurrentUser, r"Software\OptiGods", "NvidiaPresetDriver") {
        Ok(RegValue::Sz(saved)) if saved == format!("global-profile-v4:{fingerprint}") => {}
        _ => return Changed("NVIDIA driver changed or has no verified receipt.".into()),
    }
    let targets = match nvidia_display::runtime::active_targets(&api) { Ok(t) => t, Err(e) => return Unknown(e) };
    if targets.is_empty() { return Unknown("No active NVIDIA display yet.".into()); }
    let gpu_value = match nvidia_display::runtime::explicit_gpu_value(&api, &targets) { Ok((_, v)) => v, Err(e) => return Unknown(e) };
    let expected = match preset_with_explicit_gpu(include_str!("../../resources/nvidia-profile-inspector/OptiGods-Global-utf8.nip"), &gpu_value)
        .and_then(|text| parse_global_nip_settings(&text)) { Ok(e) => e, Err(e) => return Unknown(e) };
    // Session::open acquires NVAPI_SESSION_LOCK. Do not retain an API
    // guard while entering a separate DRS session (non-reentrant mutex).
    drop(api);
    if let Err(error) = nvidia_profile::verify(&expected) {
        // Only a successful readback that differs proves the preset changed.
        return if error.contains("did not match") || error.contains("unexpected customized") { Changed(error) } else { Unknown(error) };
    }
    let api = match NvApiLibrary::load() { Ok(api) => api, Err(e) => return Unknown(e) };
    let get: NvApiGetDvcInfoFn = match api.resolve(0x0E45_002D, "Digital Vibrance readback") {
        Ok(pointer) => unsafe { std::mem::transmute(pointer) },
        Err(e) => return Unknown(e),
    };
    for target in targets {
        let mut info = dvc_info(0);
        let status = unsafe { get(target.handle as *mut std::ffi::c_void, target.output_id, &mut info) };
        if status != 0 { return Unknown(format!("Digital Vibrance readback failed (NVAPI status {status}).")); }
        match dvc_level_for_percent(info.min_level, info.default_level, info.max_level, 85) {
            Ok(level) if level == info.current_level => {}
            Ok(_) => return Changed(format!("NVIDIA monitor {} is no longer at 85% vibrance.", target.display_id)),
            Err(e) => return Unknown(e),
        }
    }
    Current
}

/// Read-only: driver changes or clean-install resets invalidate old receipts.
/// Returns None when NVIDIA could not be read, so a slow driver start (for
/// example the first launch after installing an update) never flips the
/// preset to Missing. The last reason is kept for support diagnosis.
#[cfg(windows)]
pub(crate) fn nvidia_preset_is_current() -> Option<bool> {
    if NVIDIA_PRESET_IMPORT_BUSY.load(std::sync::atomic::Ordering::SeqCst) { return None; }
    let mut result = check_nvidia_preset_once();
    if !matches!(result, NvidiaPresetCheck::Current) {
        // One confirmation pass: displays and the driver can settle late.
        std::thread::sleep(std::time::Duration::from_millis(1200));
        if NVIDIA_PRESET_IMPORT_BUSY.load(std::sync::atomic::Ordering::SeqCst) { return None; }
        result = check_nvidia_preset_once();
    }
    let (answer, note) = match &result {
        NvidiaPresetCheck::Current => (Some(true), "current".to_string()),
        NvidiaPresetCheck::Changed(reason) => (Some(false), format!("changed: {reason}")),
        NvidiaPresetCheck::Unknown(reason) => (None, format!("not checked: {reason}")),
    };
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let _ = crate::win32::registry::write_sz(
        crate::win32::registry::Hive::CurrentUser, r"Software\OptiGods", "NvidiaPresetLastCheck", &format!("{stamp} {note}"),
    );
    answer
}

#[cfg(windows)]
fn set_nvidia_digital_vibrance_85(expected_display_ids: &[u32]) -> Result<NvidiaDvcApplySummary, String> {
    let api = NvApiLibrary::load()?;
    let get_ptr = api.resolve(0x0E45_002D, "extended Digital Vibrance read")?;
    let set_ptr = api.resolve(0x4A82_C2B1, "extended Digital Vibrance write")?;
    let get_dvc: NvApiGetDvcInfoFn = unsafe { std::mem::transmute(get_ptr) };
    let set_dvc: NvApiSetDvcLevelFn = unsafe { std::mem::transmute(set_ptr) };

    let mut displays = Vec::new();
    let targets = nvidia_display::runtime::active_targets(&api)?;
    let actual_ids: std::collections::HashSet<u32> = targets.iter().map(|t| t.display_id).collect();
    let expected_ids: std::collections::HashSet<u32> = expected_display_ids.iter().copied().collect();
    if actual_ids != expected_ids { return Err("Active NVIDIA monitors changed during preset preparation. No display was changed; retry after the display topology is stable.".into()); }
    for (index, target) in targets.iter().enumerate() {
        let display_index = index as u32;
        let handle = target.handle as *mut std::ffi::c_void;
        let output_id = target.output_id;
        let mut info = dvc_info(0);
        let get_status = unsafe { get_dvc(handle, output_id, &mut info) };
        if get_status == NVAPI_NOT_SUPPORTED {
            return Err(format!("Active NVIDIA monitor {} does not support Digital Vibrance control. No monitors were changed; success requires every active NVIDIA monitor.", target.display_id));
        }
        if get_status != 0 {
            return Err(format!("Could not read Digital Vibrance on NVIDIA display {} (NVAPI status {get_status}). No display was changed.", display_index + 1));
        }
        let target_level = dvc_level_for_percent(info.min_level, info.default_level, info.max_level, 85)?;
        if info.current_level < info.min_level || info.current_level > info.max_level {
            return Err(format!("NVIDIA display {} returned an out-of-range Digital Vibrance value. No display was changed.", display_index + 1));
        }
        displays.push(NvidiaDvcDisplay { display_index, display_id: target.display_id, output_id, handle, current_level: info.current_level, target_level });
    }
    if displays.is_empty() {
        return Err("No active NVIDIA display supports Digital Vibrance control. No NVIDIA profile was imported.".into());
    }

    let mut rollback_targets: Vec<(u32, *mut std::ffi::c_void, u32, i32)> = Vec::with_capacity(displays.len());
    let mut verified_levels = Vec::with_capacity(displays.len());
    for display in &displays {
        rollback_targets.push((display.display_index, display.handle, display.output_id, display.current_level));
        if display.current_level != display.target_level {
            let mut target_info = dvc_info(display.target_level);
            let set_status = unsafe { set_dvc(display.handle, display.output_id, &mut target_info) };
            if set_status != 0 {
                let rollback = rollback_dvc_with_handles(set_dvc, get_dvc, &rollback_targets);
                let suffix = if rollback.is_empty() { " Previous values were restored.".to_string() } else { format!(" Rollback was incomplete: {}.", rollback.join(", ")) };
                return Err(format!("Could not set Digital Vibrance to 85% on NVIDIA display {} (NVAPI status {set_status}).{suffix}", display.display_index + 1));
            }
        }
        let mut verify = dvc_info(0);
        let verify_status = unsafe { get_dvc(display.handle, display.output_id, &mut verify) };
        let verified_target = dvc_level_for_percent(verify.min_level, verify.default_level, verify.max_level, 85).ok();
        if verify_status != 0 || verify.current_level != display.target_level || verified_target != Some(display.target_level) {
            let rollback = rollback_dvc_with_handles(set_dvc, get_dvc, &rollback_targets);
            let suffix = if rollback.is_empty() { " Previous values were restored.".to_string() } else { format!(" Rollback was incomplete: {}.", rollback.join(", ")) };
            return Err(format!("Digital Vibrance 85% readback failed on NVIDIA display {} (reported level {} in range {}-{}, NVAPI status {verify_status}).{suffix}", display.display_index + 1, verify.current_level, verify.min_level, verify.max_level));
        }
        verified_levels.push((display.display_index, verify.current_level, verify.min_level, verify.max_level));
    }

    Ok(NvidiaDvcApplySummary {
        supported_display_count: displays.len(),
        unsupported_display_count: 0,
        previous_values: displays.iter().map(|display| NvidiaDvcPreviousValue { display_index: display.display_index, display_id: display.display_id, output_id: display.output_id, level: display.current_level }).collect(),
        verified_levels,
    })
}

#[cfg(windows)]
fn restore_nvidia_digital_vibrance(previous_values: &[NvidiaDvcPreviousValue]) -> Result<(), String> {
    let api = NvApiLibrary::load()?;
    let get_ptr = api.resolve(0x0E45_002D, "extended Digital Vibrance read")?;
    let set_ptr = api.resolve(0x4A82_C2B1, "extended Digital Vibrance restore")?;
    let get_dvc: NvApiGetDvcInfoFn = unsafe { std::mem::transmute(get_ptr) };
    let set_dvc: NvApiSetDvcLevelFn = unsafe { std::mem::transmute(set_ptr) };
    let mut failures = Vec::new();

    let targets = nvidia_display::runtime::active_targets(&api)?;
    for previous in previous_values {
        let Some(target) = targets.iter().find(|t| t.display_id == previous.display_id && t.output_id == previous.output_id) else {
            failures.push(format!("display {} could not be found", previous.display_index + 1));
            continue;
        };
        let handle = target.handle as *mut std::ffi::c_void;
        let mut restored = dvc_info(previous.level);
        let set_status = unsafe { set_dvc(handle, previous.output_id, &mut restored) };
        let mut verify = dvc_info(0);
        let get_status = unsafe { get_dvc(handle, previous.output_id, &mut verify) };
        if set_status != 0 || get_status != 0 || verify.current_level != previous.level {
            failures.push(format!("display {} restore status {set_status}, readback status {get_status}", previous.display_index + 1));
        }
    }
    if failures.is_empty() { Ok(()) } else { Err(failures.join(", ")) }
}

async fn consume_pro_ticket(args: &ProToolArgs, id: &str) -> Result<(String, String), String> {
    let base = if cfg!(debug_assertions) { "http://127.0.0.1:5000" } else { BASE_PROD };
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Authorization client failed: {e}"))?;
    let mut request = client.post(format!("{base}/api/performance-allowance/native-ticket/consume"));
    request = if let Some(device_id) = args.native_auth.strip_prefix("device:") {
        request.header("X-Device-ID", device_id)
    } else if let Some(pro_session) = args.native_auth.strip_prefix("pro:") {
        request.header("X-Pro-Session", pro_session)
    } else {
        request.header("X-Native-Auth", &args.native_auth)
    };
    let response = request
        .json(&serde_json::json!({ "ticket": args.ticket, "tweakId": id }))
        .send()
        .await
        .map_err(|_| "Pro authorization ticket could not be verified.".to_string())?;
    if !response.status().is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(serde_json::from_str::<serde_json::Value>(&detail)
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_owned))
            .unwrap_or_else(|| "Pro authorization ticket was rejected or expired.".to_string()));
    }
    let body: serde_json::Value = response.json().await.map_err(|_| "Invalid authorization response.".to_string())?;
    let secret = body.get("resultSecret").and_then(|v| v.as_str()).ok_or_else(|| "Authorization response omitted result secret.".to_string())?;
    Ok((base.to_string(), secret.to_string()))
}

async fn finalize_pro_ticket(base: &str, args: &ProToolArgs, secret: &str, id: &str, success: bool, message: &str) {
    let client = reqwest::Client::new();
    let mut request = client.post(format!("{base}/api/performance-allowance/native-ticket/result"));
    request = if let Some(device_id) = args.native_auth.strip_prefix("device:") {
        request.header("X-Device-ID", device_id)
    } else if let Some(pro_session) = args.native_auth.strip_prefix("pro:") {
        request.header("X-Pro-Session", pro_session)
    } else {
        request.header("X-Native-Auth", &args.native_auth)
    };
    let _ = request
        .json(&serde_json::json!({
            "ticket": args.ticket,
            "resultSecret": secret,
            "success": success,
            "tweakId": id,
            "message": message,
        }))
        .send()
        .await;
}

#[tauri::command]
pub async fn open_msi_utility(app: tauri::AppHandle, args: ProToolArgs) -> Result<String, String> {
    #[cfg(windows)]
    {
        let (base, secret) = consume_pro_ticket(&args, MSI_TWEAK_ID).await?;
        let result = (|| {
            let path = app.path().resource_dir().map_err(|e| format!("Resource directory unavailable: {e}"))?
                .join("resources").join("msi-utility").join("MSI_util_v3.exe");
            verify_sha256(&path, MSI_UTILITY_SHA256)?;
            std::process::Command::new(&path).spawn().map_err(|e| format!("Could not launch MSI Utility v3: {e}"))?;
            Ok::<String, String>("MSI Utility v3 launched. Select only the active NVIDIA display adapter, check MSI, choose High, then press Apply. Windows resets this after a driver update.".into())
        })();
        match &result {
            Ok(message) => finalize_pro_ticket(&base, &args, &secret, MSI_TWEAK_ID, true, message).await,
            Err(error) => finalize_pro_ticket(&base, &args, &secret, MSI_TWEAK_ID, false, error).await,
        }
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (app, args);
        Err("MSI Utility v3 is available only in the Windows Pro app.".into())
    }
}

/// NVIDIA Smooth Motion (driver frame generation, driver 571.86+), global profile setting
/// "Smooth Motion - Enable" from NVIDIA Profile Inspector's Reference.xml: 0 off, 1 on.
const SMOOTH_MOTION_ID: u32 = 0xB0D3_84C0;

/// Smooth Motion is a global NVIDIA setting (it affects every game), so Opti Gods saves the value it had
/// before turning it on, to disk at the moment of the change, and puts it back when streaming stops, the
/// GTA 6 tab is left, the app exits, or (after a crash) the next launch. "none" = the setting was not set.
#[cfg(windows)]
fn smooth_motion_saved_path() -> Option<std::path::PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|d| std::path::PathBuf::from(d).join("gg.optigods.desktop").join("smooth-motion-restore.txt"))
}

/// Puts back the saved pre-Opti Gods Smooth Motion value, then deletes the saved value.
/// Ok(None) = nothing was saved (nothing to restore).
#[cfg(windows)]
pub fn smooth_motion_restore_blocking() -> Result<Option<bool>, String> {
    let Some(path) = smooth_motion_saved_path() else { return Ok(None) };
    let Ok(text) = std::fs::read_to_string(&path) else { return Ok(None) };
    let before = text.trim().parse::<u32>().unwrap_or(0); // "none" (not set) = the driver default, off
    let _busy = acquire_nvidia_mutation()?;
    let got = nvidia_profile::global_dword(SMOOTH_MOTION_ID, Some(before))
        .map_err(|e| format!("Could not put NVIDIA Smooth Motion back to how it was ({e}). Set it in the NVIDIA app: Graphics, Global settings, Smooth Motion."))?;
    if got.map(|v| (v != 0) != (before != 0)).unwrap_or(false) {
        return Err("The NVIDIA driver did not keep the Smooth Motion restore. Set it in the NVIDIA app: Graphics, Global settings, Smooth Motion.".into());
    }
    let _ = std::fs::remove_file(&path);
    Ok(Some(before != 0))
}

/// Restores the global Smooth Motion value Opti Gods changed (stream ended, tab left, or a crash last time).
#[tauri::command]
pub async fn nvidia_smooth_motion_restore() -> Result<Option<bool>, String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(smooth_motion_restore_blocking).await.map_err(|error| format!("Smooth Motion restore failed: {error}"))?
    }
    #[cfg(not(windows))]
    { Ok(None) }
}

/// on = None reads the current state. Returns None when the driver has no Smooth Motion setting.
/// Turning it on first saves the previous global value to disk; turning it off puts that value back.
#[tauri::command]
pub async fn nvidia_smooth_motion(on: Option<bool>) -> Result<Option<bool>, String> {
    #[cfg(windows)]
    {
        if on == Some(false) {
            if let Some(path) = smooth_motion_saved_path() {
                if path.exists() {
                    return tokio::task::spawn_blocking(move || {
                        let before = smooth_motion_restore_blocking()?;
                        // The value from before was also on: turn it off as asked (nothing left to restore).
                        if before == Some(true) {
                            let _busy = acquire_nvidia_mutation()?;
                            return nvidia_profile::global_dword(SMOOTH_MOTION_ID, Some(0)).map(|g| g.map(|v| v != 0));
                        }
                        Ok(Some(false))
                    }).await.map_err(|error| format!("Smooth Motion task failed: {error}"))?;
                }
            }
        }
        tokio::task::spawn_blocking(move || {
            let _busy = match on { Some(_) => Some(acquire_nvidia_mutation()?), None => None };
            if on == Some(true) {
                if let Some(path) = smooth_motion_saved_path() {
                    if !path.exists() {
                        let before = nvidia_profile::global_dword(SMOOTH_MOTION_ID, None)?;
                        if let Some(dir) = path.parent() { let _ = std::fs::create_dir_all(dir); }
                        std::fs::write(&path, before.map(|v| v.to_string()).unwrap_or_else(|| "none".into()))
                            .map_err(|e| format!("Could not save the current Smooth Motion value, so it was not changed: {e}"))?;
                    }
                }
            }
            let got = nvidia_profile::global_dword(SMOOTH_MOTION_ID, on.map(u32::from))?;
            if let (Some(want), Some(value)) = (on, got) {
                if (value != 0) != want {
                    return Err("The NVIDIA driver did not keep the Smooth Motion change. It needs driver 571.86 or newer and a card that supports it.".into());
                }
            }
            Ok(got.map(|value| value != 0))
        }).await.map_err(|error| format!("Smooth Motion task failed: {error}"))?
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err("NVIDIA Smooth Motion needs the Windows app.".into())
    }
}

#[tauri::command]
pub fn reset_nvidia_preset_import_cancel() {
    NVIDIA_PRESET_IMPORT_CANCELLED.store(false, Ordering::SeqCst);
}

#[tauri::command]
pub fn cancel_nvidia_preset_import() {
    NVIDIA_PRESET_IMPORT_CANCELLED.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn import_nvidia_preset(app: tauri::AppHandle, args: ProToolArgs) -> Result<String, String> {
    if args.control_step.is_some() {
        return Err("Separate NVIDIA tweaks have been retired. Run the complete Opti Gods NVIDIA Preset; PhysX is left unchanged.".into());
    }
    #[cfg(windows)]
    {
        use tauri::Emitter;
        let phase = std::sync::Arc::new(std::sync::Mutex::new("Checking NVIDIA preset authorization".to_string()));
        let progress_app = app.clone();
        let progress_phase = phase.clone();
        let started = std::time::Instant::now();
        let heartbeat = tauri::async_runtime::spawn(async move {
            loop {
                let message = progress_phase.lock().unwrap_or_else(|error| error.into_inner()).clone();
                let _ = progress_app.emit("optigods:script-tweak-progress", serde_json::json!({
                    "id": "NvidiaControlPanelSettings",
                    "message": format!("{message} · {}s elapsed", started.elapsed().as_secs()),
                    "stream": "stdout"
                }));
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
        });
        struct ProgressHeartbeat(tauri::async_runtime::JoinHandle<()>);
        impl Drop for ProgressHeartbeat { fn drop(&mut self) { self.0.abort(); } }
        let _heartbeat = ProgressHeartbeat(heartbeat);
        let report = |message: &str| {
            *phase.lock().unwrap_or_else(|error| error.into_inner()) = message.to_string();
        };
        let (base, secret) = consume_pro_ticket(&args, PRESET_TWEAK_ID).await?;
        let worker_phase = phase.clone();
        let mut result = tokio::task::spawn_blocking(move || {
            let _busy = acquire_nvidia_mutation()?;
            let report = |message: &str| {
                *worker_phase.lock().unwrap_or_else(|error| error.into_inner()) = message.to_string();
            };
            report("Checking the restore point and verified NVIDIA resources");
            crate::commands::restore::require_verified_checkpoint()?;
            let dir = app.path().resource_dir().map_err(|e| format!("Resource directory unavailable: {e}"))?;
            let inspector_dir = dir.join("resources").join("nvidia-profile-inspector");
            let preset = inspector_dir.join("OptiGods-Global-utf8.nip");
            verify_nvidia_bundle(&inspector_dir)?;
            let static_expected = std::fs::read_to_string(&preset)
                .map_err(|error| format!("Could not read the verified NVIDIA preset: {error}"))?;
            let (gpu_name, gpu_value, active_display_ids) = {
                report("Reading the active NVIDIA display and OpenGL GPU");
                let api = NvApiLibrary::load()?;
                let targets = nvidia_display::runtime::active_targets(&api)?;
                let (name, value) = nvidia_display::runtime::explicit_gpu_value(&api, &targets)?;
                (name, value, targets.iter().map(|t| t.display_id).collect::<Vec<_>>())
            };
            let expected = preset_with_explicit_gpu(&static_expected, &gpu_value)?;
            let settings = parse_global_nip_settings(&expected)?;
            let original_profile = nvidia_profile::snapshot()?;
            report("Applying preview Performance before the verified Manage 3D preset");
            let preview_result = run_nvidia_cpl_controls(&gpu_name, false, false, Some("preview"));
            // Keep the working blue-button driver path even if preview fails.
            // Partial completion must never be reported as full preset success.
            if let Err(error) = nvidia_profile::apply(&settings, &report) {
                let rollback = nvidia_profile::restore(&original_profile);
                return Err(format!("{error} Preview result: {:?}. Original profile restore: {rollback:?}. No complete preset success was recorded.", preview_result.as_ref().err()));
            }
            report("Applying and verifying Digital Vibrance");
            let dvc_result = if NVIDIA_PRESET_IMPORT_CANCELLED.load(Ordering::SeqCst) {
                Err("NVIDIA preset was stopped before changing Digital Vibrance.".to_string())
            } else { set_nvidia_digital_vibrance_85(&active_display_ids) };
            let dvc = match dvc_result {
                Ok(dvc) => dvc,
                Err(error) => {
                    report("Restoring the global profile after Digital Vibrance failed");
                    let profile_note = match nvidia_profile::restore(&original_profile) {
                        Ok(()) => " Original NVIDIA global settings were restored.".to_string(),
                        Err(rollback) => format!(" WARNING: NVIDIA global rollback was incomplete: {rollback}."),
                    };
                    return Err(format!("{error} No preset success was recorded.{profile_note}"));
                }
            };
            let preview_check = preview_result.and_then(|_| {
                report("Read-only verification of preview Performance and advanced 3D mode");
                run_nvidia_cpl_controls(&gpu_name, false, true, Some("preview"))
            });
            report("Final readback of all 15 persisted global settings");
            let final_check = if NVIDIA_PRESET_IMPORT_CANCELLED.load(Ordering::SeqCst) {
                Err("NVIDIA preset was stopped by the user.".to_string())
            } else {
                nvidia_profile::verify(&settings)
            };
            if let Err(error) = final_check {
                report("Restoring the original profile and Digital Vibrance");
                let profile_note = match nvidia_profile::restore(&original_profile) {
                    Ok(()) => " Original NVIDIA global settings were restored.".to_string(),
                    Err(rollback) => format!(" WARNING: NVIDIA global rollback was incomplete: {rollback}."),
                };
                let dvc_note = match restore_nvidia_digital_vibrance(&dvc.previous_values) {
                    Ok(()) => " Previous Digital Vibrance values were restored.".to_string(),
                    Err(rollback) => format!(" WARNING: Digital Vibrance rollback was incomplete: {rollback}."),
                };
                return Err(format!("{error} No preset success was recorded.{profile_note}{dvc_note}"));
            }
            let verified_setting_count = settings.len();
            let unsupported_note = if dvc.unsupported_display_count > 0 {
                format!(" {} NVIDIA display(s) do not support Digital Vibrance and were left unchanged.", dvc.unsupported_display_count)
            } else {
                String::new()
            };
            let dvc_readback = dvc.verified_levels.iter()
                .map(|(index, level, min, max)| format!("display {} raw level {} (range {}-{})", index + 1, level, min, max))
                .collect::<Vec<_>>()
                .join(", ");
            let vibrance_message = nvidia_display::vibrance_success(dvc.supported_display_count);
            if let Err(error) = preview_check {
                return Err(format!("{vibrance_message}. Verified {verified_setting_count}/15 global settings using the driver preset. Preview Performance was not verified: {error}. Manage 3D and Vibrance remain applied, but no complete NVIDIA preset success was recorded. PhysX was not changed."));
            }
            let fingerprint = nvidia_driver_fingerprint(&NvApiLibrary::load()?)?;
            crate::win32::registry::write_sz(
                crate::win32::registry::Hive::CurrentUser, r"Software\OptiGods",
                "NvidiaPresetDriver", &format!("global-profile-v4:{fingerprint}"),
            ).map_err(|error| format!("Could not save verified NVIDIA driver receipt: {error}"))?;
            Ok::<String, String>(format!(
                "{vibrance_message}. Verified {verified_setting_count}/15 current global settings: Highest available refresh rate, Fixed Refresh, explicit OpenGL GPU {gpu_name}, V-Sync Off and OpenGL GDI Prefer performance, plus the remaining approved settings. Preview Performance and advanced 3D mode verified. PhysX was left unchanged. Per-monitor readback: [{dvc_readback}].{unsupported_note} Unlisted global settings were reset to NVIDIA defaults.",
            ))
        }).await.map_err(|error| format!("NVIDIA preset worker failed: {error}")).and_then(|result| result);
        if let Ok(message) = &mut result {
            let timestamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            if timestamp > 0 {
                if let Err(error) = crate::win32::registry::write_qword(
                    crate::win32::registry::Hive::CurrentUser,
                    r"Software\OptiGods\AppliedTweaks",
                    "NvidiaControlPanelSettings",
                    timestamp,
                ) {
                    eprintln!("[applied-history] Could not save NVIDIA preset submission history: {error:#}");
                    message.push_str(" The submission succeeded, but its local history marker could not be saved.");
                }
            }
        }
        report("Finalizing the verified NVIDIA result");
        match &result {
            Ok(message) => finalize_pro_ticket(&base, &args, &secret, PRESET_TWEAK_ID, true, message).await,
            Err(error) => finalize_pro_ticket(&base, &args, &secret, PRESET_TWEAK_ID, false, error).await,
        }
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (app, args);
        Err("NVIDIA Profile Inspector is available only in the Windows Pro app.".into())
    }
}

/// Uses the existing native-only Pro ticket scope, but records each UI result
/// independently. Preview saves can rewrite DRS: always restore the snapshot
/// afterward, even when UI verification fails. Never undo the driver preset.
async fn apply_nvidia_control_step(app: tauri::AppHandle, args: ProToolArgs, step: String) -> Result<String, String> {
    if step != "preview" && step != "physx" {
        return Err("Unknown NVIDIA Control Panel step; no settings were changed.".into());
    }
    #[cfg(windows)]
    {
        use tauri::Emitter;
        let (base, secret) = consume_pro_ticket(&args, PRESET_TWEAK_ID).await?;
        let id = if step == "preview" { "NvidiaPreviewPerformance" } else { "NvidiaPhysxGpu" };
        let _ = app.emit("optigods:script-tweak-progress", serde_json::json!({
            "id": id, "message": format!("Applying and verifying separate NVIDIA {step} controls"), "stream": "stdout"
        }));
        let result = tokio::task::spawn_blocking(move || {
            let _busy = acquire_nvidia_mutation()?;
            if NVIDIA_PRESET_IMPORT_CANCELLED.load(Ordering::SeqCst) {
                return Err("NVIDIA UI step was stopped before changing settings.".into());
            }
            crate::commands::restore::require_verified_checkpoint()?;
            let api = NvApiLibrary::load()?;
            let targets = nvidia_display::runtime::active_targets(&api)?;
            let (gpu, _) = nvidia_display::runtime::explicit_gpu_value(&api, &targets)?;
            let fingerprint = nvidia_driver_fingerprint(&api)?;
            // Snapshot/restore open their own non-reentrant NVAPI session.
            drop(api);
            let backup = if step == "preview" { Some(nvidia_profile::snapshot()?) } else { None };
            let applied = run_nvidia_cpl_controls(&gpu, false, false, Some(&step));
            if let Some(backup) = backup {
                nvidia_profile::restore(&backup).map_err(|error| format!(
                    "NVIDIA preview finished with {:?}, but restoring the preserved Manage 3D settings failed: {error}. No preview success was recorded.",
                    applied.as_ref().err()
                ))?;
            }
            applied?;
            if step == "preview" {
                // Restoring DRS must not silently undo the remembered preview
                // controls. Recheck them without changing the driver profile.
                run_nvidia_cpl_controls(&gpu, false, true, Some("preview"))?;
            }
            let current = nvidia_driver_fingerprint(&NvApiLibrary::load()?)?;
            if current != fingerprint { return Err("NVIDIA driver changed during UI verification; no UI success was recorded.".into()); }
            let timestamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_millis() as u64).unwrap_or(0);
            crate::win32::registry::write_qword(crate::win32::registry::Hive::CurrentUser,
                r"Software\OptiGods\AppliedTweaks", id, timestamp)
                .map_err(|error| format!("The separate NVIDIA UI step verified, but its history could not be saved: {error}"))?;
            Ok::<String, String>(if step == "preview" {
                "Preview Performance and advanced 3D mode verified. Previous Manage 3D settings preserved.".into()
            } else {
                format!("PhysX GPU selection verified: {gpu}. Manage 3D and Digital Vibrance were not changed.")
            })
        }).await.map_err(|error| format!("NVIDIA UI worker failed: {error}")).and_then(|result| result);
        match &result {
            Ok(message) => finalize_pro_ticket(&base, &args, &secret, PRESET_TWEAK_ID, true, message).await,
            Err(error) => finalize_pro_ticket(&base, &args, &secret, PRESET_TWEAK_ID, false, error).await,
        }
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (app, args);
        Err("NVIDIA UI steps are available only in the Windows Pro app.".into())
    }
}

#[cfg(windows)]
async fn fetch_trusted_tweak_script(app: &AppHandle, args: &ScriptTweakArgs) -> Result<String, String> {
    if args.id.is_empty()
        || args.id.len() > 64
        || !args.id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    {
        return Err("Invalid script-only tweak ID.".into());
    }
    let base = if cfg!(debug_assertions) { "http://127.0.0.1:5000" } else { BASE_PROD };
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let client = CLIENT.get_or_init(reqwest::Client::new);
    // Bundled scripts remove a delivery dependency, never Pro authorization.
    let mut entitlement = client.get(format!("{base}/api/performance-allowance"));
    for (name, value) in [
        ("X-Native-Auth", args.native_auth.as_deref()),
        ("X-Pro-Session", args.pro_session.as_deref()),
        ("X-Device-ID", args.device_id.as_deref()),
    ] {
        if let Some(value) = value.filter(|value| !value.is_empty() && value.len() <= 8192) {
            entitlement = entitlement.header(name, value);
        }
    }
    // Network-adapter configuration can temporarily drop the connection.
    // Recheck LIVE entitlement before executing anything; never cache Pro.
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(45);
    let authorized = loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err("OG-NET-RECOVERY · Live Pro verification could not reconnect within 45 seconds. No script was run; reconnect before retrying.".into());
        }
        let request = entitlement.try_clone()
            .ok_or_else(|| "Could not prepare live Pro verification.".to_string())?
            .timeout(remaining.min(std::time::Duration::from_secs(8)));
        match request.send().await {
            Ok(response) if !response.status().is_server_error() && response.status().as_u16() != 429 => break response,
            Ok(_) | Err(_) => {
                let _ = app.emit("optigods:script-tweak-progress", serde_json::json!({
                    "id": args.id.as_str(),
                    "message": "Reconnecting to verify Pro after a network interruption. No script has run.",
                    "stream": "status",
                }));
                tokio::time::sleep(std::time::Duration::from_secs(2).min(
                    deadline.saturating_duration_since(tokio::time::Instant::now()),
                )).await;
            }
        }
    };
    if !authorized.status().is_success() {
        return Err(format!("Pro authorization failed (HTTP {}). No script was run.", authorized.status()));
    }
    let authorization: serde_json::Value = authorized.json().await
        .map_err(|_| "Pro authorization returned an invalid response. No script was run.".to_string())?;
    if authorization.get("pro").and_then(|value| value.as_bool()) != Some(true) {
        return Err("An active Pro entitlement is required to run this script.".into());
    }
    let bundled: std::collections::HashMap<String, String> =
        serde_json::from_str(include_str!("../../resources/native-tweak-scripts.json"))
            .map_err(|_| "The signed installer contains an invalid script bundle.".to_string())?;
    if let Some(script) = bundled.get(&args.id) {
        if script.len() <= 1_000_000 && script.contains("__OG_RESULT:APPLIED") && script.contains("__OG_RESULT:SKIPPED") {
            return Ok(script.clone());
        }
        return Err("The bundled script did not pass integrity checks. No script was run.".into());
    }
    let mut request = client.post(format!("{base}/api/script/native-tweak"));
    for (name, value) in [
        ("X-Native-Auth", args.native_auth.as_deref()),
        ("X-Pro-Session", args.pro_session.as_deref()),
        ("X-Device-ID", args.device_id.as_deref()),
    ] {
        if let Some(value) = value.filter(|value| !value.is_empty() && value.len() <= 8192) {
            request = request.header(name, value);
        }
    }
    let response = request
        .timeout(std::time::Duration::from_secs(30))
        .json(&serde_json::json!({ "id": args.id.as_str() }))
        .send()
        .await
        .map_err(|_| "Opti Gods could not retrieve the trusted PowerShell script.".to_string())?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let message = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|value| value.get("message").or_else(|| value.get("error"))?.as_str().map(str::to_owned))
            .unwrap_or_else(|| format!("Script request was rejected (HTTP {status})."));
        return Err(message);
    }
    if body.trim_start().starts_with('<') {
        return Err("The live website returned HTML instead of a trusted script. This action is not included in this installer's reviewed script bundle; no script was run.".into());
    }
    let value: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| "The trusted script response was not valid JSON.".to_string())?;
    let script = value.get("script").and_then(|script| script.as_str())
        .ok_or_else(|| "The server did not provide a trusted PowerShell script.".to_string())?;
    if script.len() > 1_000_000
        || !script.contains("__OG_RESULT:APPLIED")
        || !script.contains("__OG_RESULT:SKIPPED")
    {
        return Err("The server returned an incomplete or oversized PowerShell script.".into());
    }
    Ok(script.to_string())
}

#[cfg(windows)]
async fn read_script_output<R>(
    stream: R,
    app: AppHandle,
    id: String,
    channel: &'static str,
) -> Vec<String>
where
    R: tokio::io::AsyncRead + Unpin,
{
    use tokio::io::AsyncBufReadExt;
    let mut reader = tokio::io::BufReader::new(stream);
    let mut bytes = Vec::new();
    let mut lines = Vec::new();
    loop {
        bytes.clear();
        match reader.read_until(b'\n', &mut bytes).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&bytes).trim().to_string();
                if line.is_empty() {
                    continue;
                }
                let visible: String = line.chars().take(400).collect();
                let _ = app.emit(
                    "optigods:script-tweak-progress",
                    serde_json::json!({ "id": id.as_str(), "message": visible, "stream": channel }),
                );
                if lines.len() == 100 {
                    lines.remove(0);
                }
                lines.push(line);
            }
        }
    }
    lines
}

#[tauri::command]
pub async fn run_script_tweak(app: AppHandle, args: ScriptTweakArgs) -> Result<String, String> {
    #[cfg(windows)]
    {
        use std::io::Write;
        use std::os::windows::process::CommandExt;
        use std::process::Stdio;
        use tokio::process::Command;

        if !crate::win32::elevation::is_elevated()
            .map_err(|error| format!("Could not verify Windows elevation: {error:#}"))? {
            return Err("OG-ELEVATION · Windows did not grant elevation to this app. Open the installed Opti Gods app normally and approve its Windows consent prompt. No script was run.".into());
        }
        let script = fetch_trusted_tweak_script(&app, &args).await?;
        crate::win32::restore::ensure_session_checkpoint("OptiGods — Before Script Tweaks")
            .map_err(|error| format!("A verified restore point is required before this script: {error:#}"))?;

        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!(
            "OptiGods-Script-{}-{nonce}.ps1",
            std::process::id(),
        ));
        let mut bytes = b"\xEF\xBB\xBF".to_vec();
        bytes.extend_from_slice(script.as_bytes());
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|error| format!("Could not prepare the trusted script: {error}"))?;
        if let Err(error) = file.write_all(&bytes) {
            let _ = std::fs::remove_file(&path);
            return Err(format!("Could not write the trusted script: {error}"));
        }
        drop(file);

        let mut child = match Command::new(crate::commands::windows_powershell_executable())
            .env_remove("PSModulePath")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(&path)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(0x0800_0000)
            .kill_on_drop(true)
            .spawn()
        {
            Ok(child) => child,
            Err(error) => {
                let _ = std::fs::remove_file(&path);
                return Err(format!("Could not start the Windows script runner: {error}"));
            }
        };
        let stdout = child.stdout.take().ok_or_else(|| "PowerShell output was unavailable.".to_string())?;
        let stderr = child.stderr.take().ok_or_else(|| "PowerShell error output was unavailable.".to_string())?;
        let stdout_task = tauri::async_runtime::spawn(read_script_output(
            stdout, app.clone(), args.id.clone(), "stdout",
        ));
        let stderr_task = tauri::async_runtime::spawn(read_script_output(
            stderr, app.clone(), args.id.clone(), "stderr",
        ));

        let wait_result = tokio::time::timeout(std::time::Duration::from_secs(180), child.wait()).await;
        let status = match wait_result {
            Ok(Ok(status)) => Some(status),
            Ok(Err(error)) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                let _ = std::fs::remove_file(&path);
                let _ = stdout_task.await;
                let _ = stderr_task.await;
                return Err(format!("Could not read the PowerShell result: {error}"));
            }
            Err(_) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                None
            }
        };
        let stdout_lines = stdout_task.await.unwrap_or_default();
        let stderr_lines = stderr_task.await.unwrap_or_default();
        let _ = std::fs::remove_file(&path);

        if stdout_lines.iter().any(|line| line.contains("__OG_RESULT:SKIPPED")) {
            let reason = stdout_lines.iter()
                .find(|line| line.contains("[SKIP]"))
                .map(String::as_str)
                .unwrap_or("Windows reported that this tweak does not apply to this PC.");
            return Err(format!("Skipped: {reason} No success was recorded."));
        }
        let applied_marker = stdout_lines.iter().any(|line| line.contains("__OG_RESULT:APPLIED"));
        if status.as_ref().map(|value| value.success()).unwrap_or(false) && applied_marker {
            let timestamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            crate::win32::registry::write_qword(
                crate::win32::registry::Hive::CurrentUser,
                r"Software\OptiGods\AppliedTweaks",
                &args.id,
                timestamp,
            ).map_err(|error| format!("Windows confirmed the change, but saving its applied history failed: {error:#}. Recheck this tweak before retrying."))?;
            let detail = stdout_lines.iter().rev()
                .find(|line| !line.contains("__OG_RESULT:") && !line.starts_with("[Opti Gods]"))
                .map(String::as_str)
                .unwrap_or("The trusted script completed successfully.");
            // The app's green success popup tells the user to restart Windows once
            // per run, so results only add a note when a game must be restarted.
            return Ok(match args.id.as_str() {
                "FiveM1650VRAMBudget" => format!("{detail} Restart the game to reload its configuration; this check does not verify in-game consumption."),
                _ => detail.to_string(),
            });
        }
        let details = script_tweak_diagnostics::failure_details(
            &stderr_lines, &stdout_lines, status.as_ref().and_then(|value| value.code()),
        );
        if status.is_none() {
            return Err(format!("The script exceeded the 3-minute limit and was stopped. No success was recorded. {details}"));
        }
        Err(if details.is_empty() {
            "PowerShell did not report a confirmed success. The tweak was not marked applied.".into()
        } else {
            format!("PowerShell did not confirm success: {details}")
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (app, args);
        Err("Script-only tweaks can run only in the Opti Gods Windows app.".into())
    }
}

/// Opens the user's Downloads folder in Windows Explorer.
/// Safe: no user-supplied paths — always opens the well-known shell folder.
#[tauri::command]
pub fn open_downloads() {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer.exe")
            .arg("shell:Downloads")
            .spawn();
    }
}

#[derive(Deserialize)]
pub struct DiagnosticLogArgs {
    pub filename: String,
    pub content: String,
}

#[path = "diagnostic_filename.rs"]
mod diagnostic_filename;

/// Persist the native runner diagnostic log in the real Windows Downloads
/// folder. Browser Blob downloads are not reliable inside WebView2, so the
/// desktop shell owns this write and opens Explorer with the file selected.
#[tauri::command]
pub fn save_diagnostic_log(app: AppHandle, args: DiagnosticLogArgs) -> Result<String, String> {
    #[cfg(windows)]
    {
        if !diagnostic_filename::allowed(&args.filename) {
            return Err("Invalid diagnostic log filename.".to_string());
        }
        let filename = &args.filename;
        let save_in = |directory: std::path::PathBuf| -> Result<std::path::PathBuf, String> {
            std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
            let path = directory.join(filename);
            std::fs::write(&path, args.content.as_bytes()).map_err(|error| error.to_string())?;
            Ok(path)
        };
        let downloads_result = app.path().download_dir()
            .map_err(|error| error.to_string()).and_then(&save_in);
        let path = match downloads_result {
            Ok(path) => path,
            Err(downloads_error) => {
                if !filename.starts_with("OptiGods-Windows-Repair-Diagnostics-") {
                    return Err(format!("Could not save the diagnostic log to Downloads: {downloads_error}"));
                }
                app.path().app_local_data_dir()
                    .map_err(|error| error.to_string())
                    .and_then(|directory| save_in(directory.join("RepairLogs")))
                    .map_err(|error| format!("Could not save diagnostic log. Downloads: {downloads_error}; local app logs: {error}"))?
            }
        };
        // Opening Explorer is a convenience, not evidence that the file write failed.
        let _ = std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", path.display()))
            .spawn();
        Ok(path.to_string_lossy().into_owned())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, args);
        Err("Diagnostic log saving is available in the Windows app.".to_string())
    }
}

/// Repair the common NVIDIA Control Panel launch failure without claiming
/// success unless the installed executable actually starts.
#[tauri::command]
pub fn is_nvidia_control_panel_installed() -> Result<bool, String> {
    #[cfg(windows)]
    {
        let script = r#"
$ErrorActionPreference = 'Stop'
$candidates = @()
foreach ($root in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) {
  if ($root) {
    $candidate = Join-Path $root 'NVIDIA Corporation\Control Panel Client\nvcplui.exe'
    if (Test-Path -LiteralPath $candidate) { $candidates += $candidate }
  }
}
$exe = $candidates | Select-Object -First 1
if (-not $exe) {
  $package = @(Get-AppxPackage -Name '*NVIDIAControlPanel*' -ErrorAction SilentlyContinue; Get-AppxPackage -AllUsers -Name '*NVIDIAControlPanel*' -ErrorAction SilentlyContinue) | Select-Object -First 1
  if ($package) {
    $candidate = Join-Path $package.InstallLocation 'nvcplui.exe'
    if (Test-Path -LiteralPath $candidate) { $exe = $candidate }
  }
}
if ($exe -or $package) { 'true' } else { 'false' }
"#;
        let output = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
            .output()
            .map_err(|error| format!("Could not check NVIDIA Control Panel installation: {error}"))?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if detail.is_empty() {
                "Could not check NVIDIA Control Panel installation.".to_string()
            } else {
                detail
            });
        }
        match String::from_utf8_lossy(&output.stdout).trim().to_ascii_lowercase().as_str() {
            "true" => Ok(true),
            "false" => Ok(false),
            _ => Err("Windows returned an invalid NVIDIA Control Panel installation status.".into()),
        }
    }
    #[cfg(not(windows))]
    {
        Ok(false)
    }
}

#[tauri::command]
pub async fn repair_nvidia_control_panel() -> Result<String, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| {
            let _guard = acquire_nvidia_mutation()?;
            NVIDIA_PRESET_IMPORT_CANCELLED.store(false, Ordering::SeqCst);
            run_nvidia_cpl_controls("", false, false, Some("open"))?;
            Ok("NVIDIA Control Panel window verified.".to_string())
        }).await.map_err(|error| format!("NVIDIA Control Panel repair worker failed: {error}"))?
    }
    #[cfg(not(windows))]
    {
        Err("NVIDIA Control Panel repair is available in the Windows app.".to_string())
    }
}
/// Opens FiveM Application Data directly in Explorer.
/// Safe: the path is derived only from LOCALAPPDATA; the renderer supplies no path.
#[tauri::command]
pub fn open_fivem_folder() -> Result<(), String> {
    #[cfg(windows)]
    {
        let local = std::env::var("LOCALAPPDATA").map_err(|_| "LOCALAPPDATA is unavailable".to_string())?;
        let candidates = [
            std::path::PathBuf::from(&local).join("FiveM").join("FiveM Application Data"),
            std::path::PathBuf::from(&local).join("FiveM").join("FiveM.app"),
        ];
        let path = candidates.iter().find(|p| p.exists())
            .ok_or_else(|| "FiveM Application Data was not found. Launch FiveM once, then try again.".to_string())?;
        std::process::Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Could not open FiveM folder: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("FiveM folders are only available on Windows.".to_string())
    }
}

#[derive(Deserialize)]
pub struct SaveFivemPackZipArgs {
    pub pack_name: String,
    pub zip_bytes: Vec<u8>,
}

fn fivem_pack_zip_slug(name: &str) -> String {
    let mut slug = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            if slug.len() < 48 {
                slug.push(ch.to_ascii_lowercase());
            }
        } else if !slug.is_empty() && !slug.ends_with('-') && slug.len() < 48 {
            slug.push('-');
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.is_empty() { "graphics-pack".to_string() } else { slug }
}

/// Save the generated ZIP in the user's Downloads folder before any game files are installed.
#[tauri::command]
pub fn save_fivem_pack_zip(app: AppHandle, args: SaveFivemPackZipArgs) -> Result<String, String> {
    #[cfg(windows)]
    {
        const MAX_ZIP_BYTES: usize = 25 * 1024 * 1024;
        let has_zip_signature = args.zip_bytes.starts_with(b"PK\x03\x04")
            || args.zip_bytes.starts_with(b"PK\x05\x06")
            || args.zip_bytes.starts_with(b"PK\x07\x08");
        if args.zip_bytes.len() < 4 || args.zip_bytes.len() > MAX_ZIP_BYTES || !has_zip_signature {
            return Err("The generated FiveM ZIP is empty, invalid, or too large to save. No game files were changed.".to_string());
        }
        let downloads = app.path().download_dir()
            .map_err(|e| format!("Could not locate the Windows Downloads folder: {e}"))?;
        std::fs::create_dir_all(&downloads)
            .map_err(|e| format!("Could not prepare the Downloads folder: {e}"))?;
        let slug = fivem_pack_zip_slug(&args.pack_name);
        let stem = format!("optigods-fivem-{slug}");
        for suffix in 1..=1000 {
            let file_name = if suffix == 1 {
                format!("{stem}.zip")
            } else {
                format!("{stem}-{suffix}.zip")
            };
            let path = downloads.join(&file_name);
            let mut file = match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(format!("Could not save the FiveM ZIP to Downloads: {error}")),
            };
            let write_result = std::io::Write::write_all(&mut file, &args.zip_bytes)
                .and_then(|_| file.sync_all());
            if let Err(error) = write_result {
                drop(file);
                let _ = std::fs::remove_file(&path);
                return Err(format!("Could not finish saving the FiveM ZIP to Downloads: {error}"));
            }
            return Ok(file_name);
        }
        Err("Could not find an unused filename for the FiveM ZIP in Downloads.".to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, args);
        Err("Saving FiveM graphics ZIPs to Downloads is available only in the Windows app.".to_string())
    }
}

const FIVEM_PACK_PATHS: [&str; 2] = [
    "citizen/platform/data/tune/timecycle_mods_1.xml",
    "citizen/common/data/weather.xml",
];

#[derive(Deserialize)]
pub struct FivemPackFile {
    pub path: String,
    pub content: String,
}

#[derive(Deserialize)]
pub struct InstallFivemPackArgs {
    pub pack_name: String,
    pub files: Vec<FivemPackFile>,
}

#[derive(Serialize, Deserialize)]
struct FivemBackupEntry {
    path: String,
    existed: bool,
}

#[derive(Serialize, Deserialize)]
struct FivemBackupManifest {
    install_id: String,
    pack_name: String,
    files: Vec<FivemBackupEntry>,
}

#[derive(Serialize)]
pub struct FivemPackResult {
    pub ok: bool,
    pub install_id: String,
    pub message: String,
    pub installed_files: Vec<String>,
}

fn fivem_data_dir() -> Result<std::path::PathBuf, String> {
    let local = std::env::var("LOCALAPPDATA")
        .map_err(|_| "LOCALAPPDATA is unavailable.".to_string())?;
    let candidates = [
        std::path::PathBuf::from(&local).join("FiveM").join("FiveM Application Data"),
        std::path::PathBuf::from(&local).join("FiveM").join("FiveM.app"),
    ];
    candidates.into_iter().find(|path| path.is_dir())
        .ok_or_else(|| "FiveM Application Data was not found. Launch FiveM once, then try again.".to_string())
}

fn validate_pack_file(file: &FivemPackFile) -> Result<(), String> {
    if !FIVEM_PACK_PATHS.contains(&file.path.as_str()) {
        return Err(format!("Pack contains a path that Opti Gods will not install: {}", file.path));
    }
    if file.content.is_empty() || file.content.len() > 2_000_000 {
        return Err(format!("{} is empty or exceeds the 2 MB safety limit.", file.path));
    }
    if file.content.contains('\0') || file.content.contains("NaN") || file.content.contains("Infinity") {
        return Err(format!("{} contains invalid content.", file.path));
    }
    let valid_xml = if file.path.ends_with("timecycle_mods_1.xml") {
        file.content.starts_with("<?xml")
            && file.content.contains("<timecycle_mods_file>")
            && file.content.contains("</timecycle_mods_file>")
    } else {
        file.content.starts_with("<?xml")
            && file.content.contains("<CWeatherTypeList>")
            && file.content.contains("</CWeatherTypeList>")
    };
    if !valid_xml {
        return Err(format!("{} failed XML validation.", file.path));
    }
    Ok(())
}

#[cfg(test)]
mod fivem_pack_validation_tests {
    use super::{validate_pack_file, FivemPackFile, FIVEM_PACK_PATHS};

    #[test]
    fn accepts_the_timecycle_root_generated_by_graphics_studio() {
        let file = FivemPackFile {
            path: FIVEM_PACK_PATHS[0].to_string(),
            content: "<?xml version=\"1.0\" encoding=\"UTF-8\"?><timecycle_mods_file></timecycle_mods_file>".to_string(),
        };
        assert!(validate_pack_file(&file).is_ok());
    }

    #[test]
    fn rejects_a_different_timecycle_root() {
        let file = FivemPackFile {
            path: FIVEM_PACK_PATHS[0].to_string(),
            content: "<?xml version=\"1.0\" encoding=\"UTF-8\"?><CTimeCycleModifierList></CTimeCycleModifierList>".to_string(),
        };
        assert!(validate_pack_file(&file).is_err());
    }
}

fn restore_fivem_manifest(
    root: &std::path::Path,
    backup_dir: &std::path::Path,
    manifest: &FivemBackupManifest,
) -> Result<(), String> {
    let mut failures = Vec::new();
    for entry in manifest.files.iter().rev() {
        let destination = root.join(&entry.path);
        let result = if entry.existed {
            let backup = backup_dir.join("files").join(&entry.path);
            if let Some(parent) = destination.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| format!("Could not recreate {}: {error}", parent.display()))?;
            }
            std::fs::copy(&backup, &destination).map(|_| ())
        } else if destination.exists() {
            std::fs::remove_file(&destination)
        } else {
            Ok(())
        };
        if let Err(error) = result {
            failures.push(format!("{}: {error}", entry.path));
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!("Rollback could not restore every file: {}", failures.join("; ")))
    }
}

#[tauri::command]
pub fn install_fivem_pack(args: InstallFivemPackArgs) -> Result<FivemPackResult, String> {
    #[cfg(windows)]
    {
        if args.files.len() != FIVEM_PACK_PATHS.len() {
            return Err("The generated pack is incomplete or contains extra files.".to_string());
        }
        for expected in FIVEM_PACK_PATHS {
            if args.files.iter().filter(|file| file.path == expected).count() != 1 {
                return Err(format!("The generated pack must contain exactly one {expected}."));
            }
        }
        for file in &args.files {
            validate_pack_file(file)?;
        }

        let root = fivem_data_dir()?;
        let install_id = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "System clock is invalid.".to_string())?
            .as_millis()
            .to_string();
        let backups_root = root.join(".optigods-backups");
        let backup_dir = backups_root.join(&install_id);
        std::fs::create_dir_all(backup_dir.join("files"))
            .map_err(|error| format!("Could not create the rollback backup: {error}"))?;

        let manifest = FivemBackupManifest {
            install_id: install_id.clone(),
            pack_name: args.pack_name.chars().take(100).collect(),
            files: args.files.iter().map(|file| FivemBackupEntry {
                path: file.path.clone(),
                existed: root.join(&file.path).is_file(),
            }).collect(),
        };

        for entry in &manifest.files {
            if entry.existed {
                let source = root.join(&entry.path);
                let backup = backup_dir.join("files").join(&entry.path);
                if let Some(parent) = backup.parent() {
                    std::fs::create_dir_all(parent)
                        .map_err(|error| format!("Could not prepare backup for {}: {error}", entry.path))?;
                }
                std::fs::copy(&source, &backup)
                    .map_err(|error| format!("Could not back up {}. Nothing was installed: {error}", entry.path))?;
            }
        }
        let manifest_bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|error| format!("Could not create rollback manifest: {error}"))?;
        std::fs::write(backup_dir.join("manifest.json"), manifest_bytes)
            .map_err(|error| format!("Could not save rollback manifest: {error}"))?;

        let mut installed = Vec::new();
        for file in &args.files {
            let destination = root.join(&file.path);
            let result = (|| {
                let parent = destination.parent()
                    .ok_or_else(|| format!("Invalid destination for {}.", file.path))?;
                std::fs::create_dir_all(parent)
                    .map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
                let temporary = destination.with_extension("optigods-installing");
                std::fs::write(&temporary, file.content.as_bytes())
                    .map_err(|error| format!("Could not write {}: {error}", file.path))?;
                if destination.exists() {
                    std::fs::remove_file(&destination)
                        .map_err(|error| format!("Could not replace {}: {error}", file.path))?;
                }
                std::fs::rename(&temporary, &destination)
                    .map_err(|error| format!("Could not finish copying {}: {error}", file.path))?;
                let written = std::fs::read(&destination)
                    .map_err(|error| format!("Could not verify {}: {error}", file.path))?;
                if Sha256::digest(&written) != Sha256::digest(file.content.as_bytes()) {
                    return Err(format!("Verification failed after copying {}.", file.path));
                }
                Ok(())
            })();
            if let Err(error) = result {
                let rollback = restore_fivem_manifest(&root, &backup_dir, &manifest);
                return Err(match rollback {
                    Ok(()) => format!("{error} The partial install was rolled back."),
                    Err(rollback_error) => format!("{error} {rollback_error}"),
                });
            }
            installed.push(file.path.clone());
        }

        if let Err(error) = std::fs::write(backups_root.join("latest"), install_id.as_bytes()) {
            let rollback = restore_fivem_manifest(&root, &backup_dir, &manifest);
            return Err(match rollback {
                Ok(()) => format!(
                    "The rollback index could not be saved, so the installation was safely reversed: {error}"
                ),
                Err(rollback_error) => format!(
                    "The rollback index could not be saved: {error}. {rollback_error}"
                ),
            });
        }
        Ok(FivemPackResult {
            ok: true,
            install_id,
            message: format!("Installed and verified {} files. Existing files were backed up for one-click rollback.", installed.len()),
            installed_files: installed,
        })
    }
    #[cfg(not(windows))]
    {
        let _ = args;
        Err("FiveM pack installation is available only in the Windows app.".to_string())
    }
}

#[tauri::command]
pub fn uninstall_fivem_pack() -> Result<FivemPackResult, String> {
    #[cfg(windows)]
    {
        let root = fivem_data_dir()?;
        let backups_root = root.join(".optigods-backups");
        let install_id = std::fs::read_to_string(backups_root.join("latest"))
            .map_err(|_| "No Opti Gods graphics pack rollback was found.".to_string())?;
        let install_id = install_id.trim().to_string();
        if install_id.is_empty() || !install_id.chars().all(|c| c.is_ascii_digit()) {
            return Err("The rollback index is invalid.".to_string());
        }
        let backup_dir = backups_root.join(&install_id);
        let manifest: FivemBackupManifest = serde_json::from_slice(
            &std::fs::read(backup_dir.join("manifest.json"))
                .map_err(|error| format!("Could not read rollback manifest: {error}"))?
        ).map_err(|error| format!("Rollback manifest is invalid: {error}"))?;
        if manifest.install_id != install_id {
            return Err("Rollback manifest does not match the selected installation.".to_string());
        }
        restore_fivem_manifest(&root, &backup_dir, &manifest)?;
        std::fs::remove_file(backups_root.join("latest"))
            .map_err(|error| format!("Files were restored, but rollback status could not be cleared: {error}"))?;
        Ok(FivemPackResult {
            ok: true,
            install_id,
            message: format!("Removed {} and restored every file from its backup.", manifest.pack_name),
            installed_files: manifest.files.into_iter().map(|entry| entry.path).collect(),
        })
    }
    #[cfg(not(windows))]
    {
        Err("FiveM pack rollback is available only in the Windows app.".to_string())
    }
}

/// Read a text file from an absolute path on disk.
/// Used by the HW Monitor drop zone: Tauri intercepts OS file drops and
/// delivers a file path; the frontend then calls this to get the content.
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("read_text_file({path}): {e}"))
}

/// Read the FiveM CitizenFX.log (tail 400 lines) to detect the current/last
/// connected server. Returns empty string if FiveM is not installed or log
/// is missing. Used by the dashboard to auto-add and auto-mark active servers.
#[tauri::command]
pub fn read_fivem_log() -> String {
    #[cfg(windows)]
    {
        let localappdata = match std::env::var("LOCALAPPDATA") {
            Ok(v) => v,
            Err(_) => return String::new(),
        };
        let log_path = format!(r"{}\FiveM\FiveM.app\logs\CitizenFX.log", localappdata);
        match std::fs::read_to_string(&log_path) {
            Ok(content) => {
                let lines: Vec<&str> = content.lines().collect();
                let start = lines.len().saturating_sub(400);
                lines[start..].join("\n")
            }
            Err(_) => String::new(),
        }
    }
    #[cfg(not(windows))]
    {
        String::new()
    }
}

/// Restart straight into the motherboard's BIOS/UEFI setup (same as Windows
/// Advanced startup → UEFI Firmware Settings). Only UEFI firmware supports this;
/// older Legacy BIOS PCs are told to press the setup key while booting instead.
#[derive(Serialize)]
pub struct FirmwareRestartInfo {
    pub supported: bool,
    pub firmware: String,
}

#[cfg(windows)]
fn firmware_is_uefi() -> Result<bool, String> {
    use windows::Win32::System::SystemInformation::{GetFirmwareType, FirmwareTypeUefi, FIRMWARE_TYPE};
    let mut kind = FIRMWARE_TYPE::default();
    unsafe { GetFirmwareType(&mut kind) }.map_err(|error| format!("Windows could not report the firmware type: {error}"))?;
    Ok(kind == FirmwareTypeUefi)
}

#[tauri::command]
pub fn firmware_restart_info() -> Result<FirmwareRestartInfo, String> {
    #[cfg(windows)]
    {
        let uefi = firmware_is_uefi()?;
        Ok(FirmwareRestartInfo { supported: uefi, firmware: if uefi { "UEFI".into() } else { "Legacy BIOS".into() } })
    }
    #[cfg(not(windows))]
    {
        Ok(FirmwareRestartInfo { supported: false, firmware: "unknown".into() })
    }
}

#[cfg(windows)]
fn run_shutdown(args: &[&str]) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = std::process::Command::new("shutdown.exe")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|error| format!("Could not start shutdown.exe: {error}"))?;
    if output.status.success() { return Ok(()); }
    let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let detail = if detail.is_empty() { String::from_utf8_lossy(&output.stdout).trim().to_string() } else { detail };
    Err(if detail.is_empty() { format!("shutdown.exe failed (exit code {:?}).", output.status.code()) } else { detail })
}

/// Restarts into BIOS after a 10 second countdown. Windows closes open apps
/// when the countdown ends, so the app asks the user to save work first.
#[tauri::command]
pub fn restart_to_bios() -> Result<String, String> {
    #[cfg(windows)]
    {
        if !firmware_is_uefi()? {
            return Err("This PC uses Legacy BIOS, which Windows can't restart into directly. Restart and press Delete (or F2) while the logo shows.".into());
        }
        match run_shutdown(&["/r", "/fw", "/t", "10", "/c", "Opti Gods: restarting into BIOS in 10 seconds. Save your work."]) {
            Ok(()) => Ok("Restarting into BIOS in 10 seconds.".into()),
            // Some boards (error 203, "environment option not found") do not expose the
            // firmware restart flag. Windows' blue Advanced startup menu still opens.
            Err(message) if message.contains("203") || message.to_ascii_lowercase().contains("environment option") => {
                run_shutdown(&["/r", "/o", "/t", "10", "/c", "Opti Gods: restarting to the Advanced startup menu in 10 seconds. Save your work."])?;
                Ok("This board does not allow a direct BIOS restart. Restarting in 10 seconds to the blue Advanced startup menu: choose Troubleshoot, then Advanced options, then UEFI Firmware Settings, then Restart. If UEFI Firmware Settings is not listed, restart and tap Delete while the MSI logo shows.".into())
            }
            Err(message) => Err(message),
        }
    }
    #[cfg(not(windows))]
    {
        Err("Restarting into BIOS is available in the Windows app.".into())
    }
}

/// Cancels a pending restart started by restart_to_bios.
#[tauri::command]
pub fn cancel_restart_to_bios() -> Result<String, String> {
    #[cfg(windows)]
    {
        run_shutdown(&["/a"])?;
        Ok("Restart cancelled.".into())
    }
    #[cfg(not(windows))]
    {
        Err("Restarting into BIOS is available in the Windows app.".into())
    }
}
