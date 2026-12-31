// Tauri command surface — every #[tauri::command] the React app can call.
// Each module is self-contained and returns serde-serialisable results.

pub mod amd_afmf;
pub mod discord;
pub mod env;
pub mod frame_metrics;
pub mod game_detection;
pub mod gta6_playstation;
pub mod gta6_xbox_auth;
pub mod gta6_stream;
pub mod gaming_mode;
pub mod gaming_mode_fivem;
pub mod now_playing;
pub mod og_state;
pub mod stream_watch;
pub mod fivem_reshade;
pub mod fivem_sky;
pub mod fivem_sky_store;
pub mod graphics;
pub mod fivem_session_profile;
pub mod sound;
pub mod hardware;
pub mod performance;
pub mod actions;
pub mod misc;
pub mod process_lasso;
pub mod process_reducer;
pub mod power;
pub mod restore;
pub mod splash;
pub mod task_manager;
pub mod tweaks;
pub mod updater;

#[cfg(windows)]
pub(crate) fn windows_powershell_executable() -> std::path::PathBuf {
    let windows_dir = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let system_directory = if std::env::var_os("PROCESSOR_ARCHITEW6432").is_some() {
        "Sysnative"
    } else {
        "System32"
    };
    std::path::PathBuf::from(windows_dir)
        .join(system_directory)
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe")
}
