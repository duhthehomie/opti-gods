// Copies of the tweak queue's memory ("can't apply on this PC" list and the latest run) in the app's
// AppData folder, so clearing WebView2 browsing data can never make the app forget them again.
use tauri::{AppHandle, Manager};

const MAX_BYTES: usize = 2 * 1024 * 1024;

fn state_path(app: &AppHandle, name: &str) -> Result<std::path::PathBuf, String> {
    // GTA 6 settings and locally saved presets must survive closing the app and clearing WebView data.
    if !matches!(
        name,
        "not-applicable" | "not-applicable-seen" | "run-state" | "gta6-settings" | "gta6-presets"
    ) {
        return Err("Unknown state name".into());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("state");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{name}.json")))
}

#[tauri::command]
pub fn og_state_save(app: AppHandle, name: String, json: String) -> Result<(), String> {
    if json.len() > MAX_BYTES {
        return Err("State too large".into());
    }
    let path = state_path(&app, &name)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn og_state_load(app: AppHandle, name: String) -> Result<Option<String>, String> {
    match std::fs::read_to_string(state_path(&app, &name)?) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
