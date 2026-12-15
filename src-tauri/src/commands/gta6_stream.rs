// GTA 6 tab: Microsoft's own Xbox web player in an embedded view inside the
// Opti Gods window, with our upscale/frame-multiplier layer injected.
// Sign-in, console list, Wake and Refresh are Microsoft's pages.
//
// The injected layer talks back through a navigation to og-cmd.invalid, which
// is intercepted here and cancelled (the remote page has no IPC access).

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::webview::{PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl};

/// Same as the main window's additionalBrowserArgs in tauri.conf.json (keep the two in step).
const WEBVIEW2_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --force_high_performance_gpu --auto-select-desktop-capture-source=hiaki";
/// GTA 6 Uncapped mode: screen sync and the frame-rate limit off, so frames beyond the monitor's refresh
/// rate are really sent to the screen (with possible tearing). Only works when set at startup.
const UNCAPPED_ARGS: &str = " --disable-gpu-vsync --disable-frame-rate-limit";
static UNCAPPED_ACTIVE: AtomicBool = AtomicBool::new(false);

fn uncapped_dir() -> std::path::PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir);
    base.join("OptiGods")
}
fn uncapped_flag() -> std::path::PathBuf { uncapped_dir().join("gta6-uncapped") }
/// Exists while an Uncapped start has not reached the dashboard yet. If it is still there at the next start,
/// that Uncapped start failed, so Opti Gods starts normally instead of failing again.
fn uncapped_boot_marker() -> std::path::PathBuf { uncapped_dir().join("gta6-uncapped-starting") }

/// Called once before any window is made: decides whether this run uses Uncapped mode.
pub fn decide_uncapped_at_startup() {
    let flag = uncapped_flag();
    if !flag.exists() { let _ = std::fs::remove_file(uncapped_boot_marker()); return; }
    if uncapped_boot_marker().exists() {
        log::error!("[gta6] the last Uncapped start never reached the dashboard; starting normally and turning Uncapped mode off");
        let _ = std::fs::remove_file(&flag);
        let _ = std::fs::remove_file(uncapped_boot_marker());
        return;
    }
    let _ = std::fs::write(uncapped_boot_marker(), b"1");
    UNCAPPED_ACTIVE.store(true, Ordering::SeqCst);
    log::info!("[gta6] starting in Uncapped mode (screen sync off)");
}

/// The dashboard loaded: an Uncapped start worked.
pub fn uncapped_boot_ok() { let _ = std::fs::remove_file(uncapped_boot_marker()); }

/// Browser arguments for every web view in this run (main window and the Xbox page must match).
pub fn webview2_args() -> String {
    if UNCAPPED_ACTIVE.load(Ordering::SeqCst) { format!("{WEBVIEW2_ARGS}{UNCAPPED_ARGS}") } else { WEBVIEW2_ARGS.to_string() }
}

#[derive(serde::Serialize)]
pub struct UncappedStatus { pub active: bool, pub wanted: bool }

#[tauri::command]
pub fn gta6_uncapped_status() -> UncappedStatus {
    UncappedStatus { active: UNCAPPED_ACTIVE.load(Ordering::SeqCst), wanted: uncapped_flag().exists() }
}

/// Saves the choice and restarts Opti Gods so the new screen-sync setting takes effect.
#[tauri::command]
pub async fn gta6_uncapped_restart(app: AppHandle, on: bool) -> Result<(), String> {
    std::fs::create_dir_all(uncapped_dir()).map_err(|e| format!("Could not prepare the Opti Gods folder: {e}"))?;
    if on { std::fs::write(uncapped_flag(), b"1").map_err(|e| format!("Could not save Uncapped mode: {e}"))?; }
    else { match std::fs::remove_file(uncapped_flag()) { Ok(()) => {}, Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}, Err(e) => return Err(format!("Could not turn Uncapped mode off: {e}")) } }
    let _ = std::fs::remove_file(uncapped_boot_marker());
    // Put NVIDIA Smooth Motion back before the restart (the normal exit path may not run).
    #[cfg(windows)]
    if let Err(err) = tauri::async_runtime::spawn_blocking(crate::commands::misc::smooth_motion_restore_blocking).await.map_err(|e| e.to_string())? {
        log::error!("[smooth_motion] restore before restart failed: {err}");
    }
    #[cfg(windows)]
    if let Err(err) = tauri::async_runtime::spawn_blocking(crate::commands::amd_afmf::afmf_restore_blocking).await.map_err(|e| e.to_string())? {
        log::error!("[afmf] restore before restart failed: {err}");
    }
    log::info!("[gta6] restarting for Uncapped mode {}", if on { "on" } else { "off" });
    let app2 = app.clone();
    // Let the reply reach the page first so its "Restarting" screen stays up.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        app2.restart();
    });
    Ok(())
}

const LABEL: &str = "gta6-stream";
const XBOX_URL: &str = "https://www.xbox.com/play/consoles/remote-play";
const LAYER_JS: &str = include_str!("gta6_stream.js");
static FULLSCREEN: AtomicBool = AtomicBool::new(false);
static DENIED_RESETS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
/// In fullscreen the Xbox view leaves this strip at the top uncovered, so Opti Gods can always show an exit button.
const FS_STRIP: f64 = 38.0;

fn fit_to_window(app: &AppHandle) -> Result<(), String> {
    let window = app.get_window("main").ok_or("Main window not found")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    if let Some(v) = app.get_webview(LABEL) {
        v.set_position(LogicalPosition::new(0.0, FS_STRIP)).map_err(|e| e.to_string())?;
        v.set_size(LogicalSize::new(size.width as f64 / scale, (size.height as f64 / scale - FS_STRIP).max(1.0))).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn set_fullscreen(app: &AppHandle, on: bool) -> Result<(), String> {
    let window = app.get_window("main").ok_or("Main window not found")?;
    FULLSCREEN.store(on, Ordering::SeqCst);
    window.set_fullscreen(on).map_err(|e| e.to_string())?;
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        if on { let _ = fit_to_window(&app2); }
        if let Some(v) = app2.get_webview(LABEL) {
            let _ = v.eval(&format!("window.__ogGta6&&(window.__ogGta6.fs={on});"));
        }
        let _ = app2.emit("optigods:gta6-fullscreen", on);
    });
    Ok(())
}

#[tauri::command]
pub async fn gta6_stream_open(app: AppHandle, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    if let Some(existing) = app.get_webview(LABEL) {
        existing.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
        existing.set_size(LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
        existing.show().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let window = app.get_window("main").ok_or("Main window not found")?;
    let url = XBOX_URL.parse().map_err(|e| format!("bad url: {e}"))?;
    let app_nav = app.clone();
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(url))
        // Must match the main window's additionalBrowserArgs (tauri.conf.json): WebView2 refuses to open a
        // second view on the same profile with different browser arguments.
        .additional_browser_args(&webview2_args())
        .initialization_script(LAYER_JS)
        .on_navigation(move |u| {
            if u.host_str() != Some("og-cmd.invalid") { return true; }
            let cmd = u.path().trim_start_matches('/').to_string();
            let msg = u.query_pairs().find(|(k, _)| k == "m").map(|(_, v)| v.to_string()).unwrap_or_default();
            let app = app_nav.clone();
            tauri::async_runtime::spawn(async move {
                match cmd.as_str() {
                    "fs-on" => { let _ = set_fullscreen(&app, true); }
                    "fs-off" => { let _ = set_fullscreen(&app, false); }
                    "reload" => { if let Some(v) = app.get_webview(LABEL) { let _ = v.eval(&format!("location.href={:?};", XBOX_URL)); } }
                    "denied" => {
                        if DENIED_RESETS.fetch_add(1, Ordering::SeqCst) < 3 {
                            if let Some(v) = app.get_webview(LABEL) {
                                let _ = clear_xbox_login(&v);
                                let _ = v.eval(&format!("location.href={:?};", XBOX_URL));
                            }
                        }
                    }
                    "user" => { let _ = app.emit("optigods:gta6-layer-user", msg); }
                    "err" => { let _ = app.emit("optigods:gta6-layer-error", msg); }
                    "log" => { let _ = app.emit("optigods:gta6-layer-log", msg); }
                    _ => {}
                }
            });
            false
        })
        .on_page_load(|_, payload| { if matches!(payload.event(), PageLoadEvent::Finished) { log::info!("[gta6] page loaded"); } });
    window
        .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w, h))
        .map_err(|e| format!("Could not open the Xbox view: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn gta6_stream_bounds(app: AppHandle, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    if FULLSCREEN.load(Ordering::SeqCst) { return Ok(()); }
    if let Some(v) = app.get_webview(LABEL) {
        v.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
        v.set_size(LogicalSize::new(w.max(1.0), h.max(1.0))).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn gta6_stream_fullscreen(app: AppHandle, on: bool) -> Result<(), String> { set_fullscreen(&app, on) }

#[tauri::command]
pub async fn gta6_stream_close(app: AppHandle) -> Result<(), String> {
    if FULLSCREEN.load(Ordering::SeqCst) { let _ = set_fullscreen(&app, false); }
    if let Some(v) = app.get_webview(LABEL) { v.close().map_err(|e| e.to_string())?; }
    Ok(())
}

/// method: 0 blend, 1 motion-aware. Layer reads these; the layer also keeps its own copy.
#[tauri::command]
pub async fn gta6_stream_settings(app: AppHandle, enabled: bool, mult: u32, method: u32, sharpen: f64, scale: f64, hud: bool, auto_limit: bool) -> Result<(), String> {
    let v = app.get_webview(LABEL).ok_or("The Xbox view is not open.")?;
    let js = format!(
        "if(window.__ogGta6){{Object.assign(window.__ogGta6,{{enabled:{},mult:{},method:{},sharpen:{},scale:{},hud:{},autoLimit:{}}});window.__ogGta6.save&&window.__ogGta6.save();}}",
        enabled, mult.clamp(1, 8), method.min(1), sharpen.clamp(0.0, 1.0), scale.clamp(0.5, 2.0), hud, auto_limit
    );
    v.eval(&js).map_err(|e| e.to_string())
}

/// Clicks Microsoft's own "Remote play" button on the console page, then gives the stream view keyboard/controller focus.
#[tauri::command]
pub async fn gta6_stream_start(app: AppHandle) -> Result<(), String> {
    let v = app.get_webview(LABEL).ok_or("The Xbox view is not open.")?;
    v.eval("window.__ogGta6&&window.__ogGta6.startStream&&window.__ogGta6.startStream();").map_err(|e| e.to_string())?;
    v.set_focus().map_err(|e| e.to_string())
}

/// Gives the stream view focus so the browser sends controller input to it.
#[tauri::command]
pub async fn gta6_stream_focus(app: AppHandle) -> Result<(), String> {
    let v = app.get_webview(LABEL).ok_or("The Xbox view is not open.")?;
    v.set_focus().map_err(|e| e.to_string())
}

/// Saves the tab's error log in Downloads and shows it in Explorer.
#[tauri::command]
pub fn gta6_save_log(app: AppHandle, filename: String, content: String) -> Result<String, String> {
    #[cfg(windows)]
    {
        let name = std::path::Path::new(&filename).file_name().and_then(|n| n.to_str())
            .filter(|n| n.starts_with("optigods-gta6-log-") && n.ends_with(".txt") && !n.contains(".."))
            .ok_or_else(|| "Invalid log filename.".to_string())?;
        let downloads = app.path().download_dir().map_err(|e| format!("Windows Downloads folder is unavailable: {e}"))?;
        std::fs::create_dir_all(&downloads).map_err(|e| format!("Could not create the Downloads folder: {e}"))?;
        let path = downloads.join(name);
        std::fs::write(&path, content.as_bytes()).map_err(|e| format!("Could not save the log: {e}"))?;
        std::process::Command::new("explorer.exe").arg(format!("/select,{}", path.display())).spawn()
            .map_err(|e| format!("The log was saved, but Explorer could not open it: {e}"))?;
        Ok(path.to_string_lossy().into_owned())
    }
    #[cfg(not(windows))]
    { let _ = (app, filename, content); Err("Saving the log is available in the Windows app.".to_string()) }
}

/// Reloads Microsoft's Remote Play page (fixes the "Access Denied" page after tabbing out).
#[tauri::command]
pub async fn gta6_stream_reload(app: AppHandle) -> Result<(), String> {
    let v = app.get_webview(LABEL).ok_or("The Xbox view is not open.")?;
    v.eval(&format!("location.href={:?};", XBOX_URL)).map_err(|e| e.to_string())
}

/// Controller switch for Xbox and PlayStation controllers: off hides them from the page, on re-announces them.
#[tauri::command]
pub async fn gta6_stream_controller(app: AppHandle, on: bool) -> Result<(), String> {
    let v = app.get_webview(LABEL).ok_or("The Xbox view is not open.")?;
    v.eval(&format!("window.__ogGta6&&window.__ogGta6.setPad&&window.__ogGta6.setPad({on});")).map_err(|e| e.to_string())?;
    if on { v.set_focus().map_err(|e| e.to_string())?; }
    Ok(())
}

/// Clears only the Microsoft/Xbox login. The Xbox view shares the app's WebView2 profile, so
/// clear_all_browsing_data() also wiped the app's own saved data (tweak history, the "can't apply on this
/// PC" list, settings): 5.2.157 log re-queued 21 tweaks that had already been reported as impossible.
/// Cookies of the app itself (localhost / tauri.localhost) are kept. Must run off the main thread (async
/// command or spawned task): reading cookies from a synchronous handler deadlocks WebView2.
fn clear_xbox_login<R: tauri::Runtime>(v: &tauri::Webview<R>) -> Result<(), String> {
    let cookies = v.cookies().map_err(|e| format!("Could not read the saved login: {e}"))?;
    let mut n = 0u32;
    for c in cookies {
        let d = c.domain().unwrap_or("").trim_start_matches('.').to_ascii_lowercase();
        if d.is_empty() || d == "localhost" || d.ends_with("tauri.localhost") { continue; }
        if v.delete_cookie(c).is_ok() { n += 1; }
    }
    // Storage of the Xbox page itself (only that site's origin; the app's own storage is untouched).
    let _ = v.eval("try{localStorage.clear();sessionStorage.clear();}catch(e){}");
    log::info!("[gta6] cleared {n} Microsoft/Xbox login cookies");
    Ok(())
}

/// Opens Microsoft's sign-in (the Remote Play page shows it when signed out) and focuses the view.
#[tauri::command]
pub async fn gta6_stream_signin(app: AppHandle) -> Result<(), String> {
    let v = app.get_webview(LABEL).ok_or("The Xbox view is not open.")?;
    v.eval("if(window.__ogGta6&&window.__ogGta6.signIn){window.__ogGta6.signIn();}else{location.href='https://login.live.com/login.srf?wa=wsignin1.0&rpsnv=13&wreply=https%3A%2F%2Fwww.xbox.com%2Fplay%2Fconsoles%2Fremote-play';}").map_err(|e| e.to_string())?;
    v.set_focus().map_err(|e| e.to_string())
}

/// Signs out by clearing this view's saved Microsoft login, then reloads the page.
#[tauri::command]
pub async fn gta6_stream_signout(app: AppHandle) -> Result<(), String> {
    let v = app.get_webview(LABEL).ok_or("The Xbox view is not open.")?;
    clear_xbox_login(&v)?;
    v.eval(&format!("location.href={:?};", XBOX_URL)).map_err(|e| e.to_string())
}

/// Unfreezes the stream view: turns the Opti Gods layer off, resumes any paused video, refits the view and gives it focus.
#[tauri::command]
pub async fn gta6_stream_unfreeze(app: AppHandle) -> Result<(), String> {
    let v = app.get_webview(LABEL).ok_or("The Xbox view is not open.")?;
    v.eval("try{if(window.__ogGta6){window.__ogGta6.enabled=false;window.__ogGta6.mult=1;window.__ogGta6.save&&window.__ogGta6.save();}document.querySelectorAll('video').forEach(function(x){try{if(x.paused)x.play();}catch(e){}});document.querySelectorAll('audio').forEach(function(x){try{if(x.paused)x.play();}catch(e){}});}catch(e){}").map_err(|e| e.to_string())?;
    if FULLSCREEN.load(Ordering::SeqCst) { let _ = fit_to_window(&app); }
    v.hide().map_err(|e| e.to_string())?;
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    v.show().map_err(|e| e.to_string())?;
    v.set_focus().map_err(|e| e.to_string())
}

/// Lets the FPS counter be dragged (on) or locks it where it is (off).
#[tauri::command]
pub async fn gta6_stream_hud_move(app: AppHandle, on: bool) -> Result<(), String> {
    let v = app.get_webview(LABEL).ok_or("The Xbox view is not open.")?;
    v.eval(&format!("window.__ogGta6&&(window.__ogGta6.hudMove={on});")).map_err(|e| e.to_string())
}
