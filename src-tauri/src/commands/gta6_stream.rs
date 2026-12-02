// GTA 6 tab: Microsoft's own Xbox web player in an embedded view inside the
// Opti Gods window, with our upscale/frame-multiplier layer injected.
// Sign-in, console list, Wake and Refresh are Microsoft's pages.
//
// The injected layer talks back through a navigation to og-cmd.invalid, which
// is intercepted here and cancelled (the remote page has no IPC access).

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::webview::{PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl};

const LABEL: &str = "gta6-stream";
const XBOX_URL: &str = "https://www.xbox.com/play/consoles/remote-play";
const LAYER_JS: &str = include_str!("gta6_stream.js");
static FULLSCREEN: AtomicBool = AtomicBool::new(false);

fn fit_to_window(app: &AppHandle) -> Result<(), String> {
    let window = app.get_window("main").ok_or("Main window not found")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    if let Some(v) = app.get_webview(LABEL) {
        v.set_position(LogicalPosition::new(0.0, 0.0)).map_err(|e| e.to_string())?;
        v.set_size(LogicalSize::new(size.width as f64 / scale, size.height as f64 / scale)).map_err(|e| e.to_string())?;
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
                    "err" => { let _ = app.emit("optigods:gta6-layer-error", msg); }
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
