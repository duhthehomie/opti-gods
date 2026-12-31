// Opti Gods desktop — Tauri 2.x entrypoint.

mod commands;
mod state;

#[cfg(windows)]
mod win32;

use tauri::{Manager, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Gaming Mode agent: started by its scheduled task, never opens a window.
    if commands::gaming_mode::agent_requested() {
        commands::gaming_mode::run_agent();
        return;
    }

    let _ = env_logger::Builder::from_env(
        env_logger::Env::default().default_filter_or("info,tauri=warn"),
    )
    .try_init();

    #[cfg(windows)]
    if let Err(error) = win32::restore::initialize_com_security() {
        // Keep the shell launchable so the UI can show the exact recovery
        // error; all native mutation commands remain blocked by the same
        // process-wide guard until COM security is valid.
        log::error!("[restore] COM security initialization failed: {error:#}");
    }

    // GTA 6 Uncapped mode must be decided before the first web view is made.
    commands::gta6_stream::decide_uncapped_at_startup();

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state::AppState::default())
        .setup(|app| {
            // The main window is made here (create: false in tauri.conf.json) so its browser arguments can
            // include GTA 6 Uncapped mode, which is chosen at startup.
            if let Some(cfg) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() {
                let mut cfg = cfg;
                cfg.create = true;
                cfg.additional_browser_args = Some(commands::gta6_stream::webview2_args());
                tauri::WebviewWindowBuilder::from_config(app.handle(), &cfg)?.build()?;
            }
            #[cfg(windows)]
            {
                // Gaming Mode on: pass instant music play/pause state to its agent.
                if commands::gaming_mode::data_dir().join("enabled").exists() {
                    commands::now_playing::ensure_started();
                }
                // NVIDIA Smooth Motion left on by a crash or a killed app last time: put the user's value back.
                std::thread::spawn(|| match commands::misc::smooth_motion_restore_blocking() {
                    Ok(Some(v)) => log::info!("[smooth_motion] restored the saved global value ({}) after an unclean exit", if v { "on" } else { "off" }),
                    Ok(None) => {}
                    Err(err) => log::error!("[smooth_motion] startup restore failed: {err}"),
                });
                // AMD Fluid Motion Frames left off by a crash during a GTA 6 stream: turn it back on.
                std::thread::spawn(|| match commands::amd_afmf::afmf_restore_blocking() {
                    Ok(Some(_)) => log::info!("[afmf] turned AFMF back on after an unclean exit"),
                    Ok(None) => {}
                    Err(err) => log::error!("[afmf] startup restore failed: {err}"),
                });
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(err) = commands::process_lasso::run_forever(handle).await {
                        log::error!("[process_lasso] worker exited: {err:#}");
                    }
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(windows)]
            if window.label() == "main" {
                match event {
                    WindowEvent::Focused(focused) => commands::performance::set_monitoring_focus(*focused),
                    WindowEvent::Destroyed => {
                        // App exit: put the global NVIDIA Smooth Motion value back if Opti Gods changed it.
                        if let Err(err) = commands::misc::smooth_motion_restore_blocking() { log::error!("[smooth_motion] exit restore failed: {err}"); }
                        if let Err(err) = commands::amd_afmf::afmf_restore_blocking() { log::error!("[afmf] exit restore failed: {err}"); }
                        commands::gta6_playstation::stop_player_blocking();
                        commands::performance::shutdown_diagnostics();
                        commands::performance::set_monitoring_focus(false);
                    }
                    _ => {}
                }
            }
            if let WindowEvent::CloseRequested { .. } = event {
                if window.label() == "main" {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::splash::finish_splash,
            commands::actions::run_fix,
            commands::actions::get_windows_process_count,
            commands::actions::run_restore_categories,
            commands::tweaks::apply_tweak,
            commands::tweaks::undo_tweak,
            commands::tweaks::undo_server_tweak,
            commands::tweaks::list_tweaks,
            commands::tweaks::detect_applied_tweaks,
            commands::tweaks::read_registry_values,
            commands::tweaks::get_recorded_applied_tweaks,
            commands::power::list_power_plans,
            commands::power::set_power_plan,
            commands::hardware::scan_hardware,
            commands::performance::read_live_performance,
            commands::performance::prepare_cpu_monitoring,
            commands::performance::save_performance_recording,
            commands::performance::start_fps_capture,
            commands::performance::stop_fps_capture,
            commands::performance::read_fps_capture,
            commands::performance::read_webview_presents,
            commands::og_state::og_state_save,
            commands::og_state::og_state_load,
            commands::performance::start_live_monitor,
            commands::performance::stop_live_monitor,
            commands::performance::read_live_monitor,
            commands::performance::start_performance_capture,
            commands::performance::stop_performance_capture,
            commands::performance::performance_capture_status,
            commands::restore::create_restore_point,
            commands::restore::restore_to_point,
            commands::restore::list_restore_points,
            commands::restore::startup_restore_checkpoint,
            commands::process_lasso::start_pro_balance,
            commands::process_lasso::stop_pro_balance,
            commands::process_lasso::pro_balance_status,
            commands::discord::discord_login,
            commands::discord::discord_logout,
            commands::discord::discord_cached_token,
            commands::gta6_stream::gta6_stream_open,
            commands::gta6_stream::gta6_uncapped_status,
            commands::gta6_stream::gta6_uncapped_restart,
            commands::gta6_stream::gta6_stream_bounds,
            commands::gta6_stream::gta6_stream_fullscreen,
            commands::gta6_stream::gta6_stream_close,
            commands::gta6_stream::gta6_stream_settings,
            commands::misc::nvidia_smooth_motion,
            commands::misc::nvidia_smooth_motion_restore,
            commands::amd_afmf::amd_afmf_off_for_stream,
            commands::amd_afmf::amd_afmf_restore,
            commands::gta6_stream::gta6_stream_start,
            commands::gta6_stream::gta6_stream_focus,
            commands::gta6_stream::gta6_stream_unfreeze,
            commands::gta6_stream::gta6_stream_hud_move,
            commands::gta6_stream::gta6_stream_reload,
            commands::gta6_stream::gta6_stream_signin,
            commands::gta6_stream::gta6_stream_signout,
            commands::gta6_stream::gta6_stream_controller,
            commands::updater::check_for_update,
            commands::updater::perform_update,
            commands::updater::download_and_run_installer,
            commands::env::env_info,
            commands::misc::open_downloads,
            commands::misc::save_diagnostic_log,
            commands::misc::repair_nvidia_control_panel,
            commands::misc::open_fivem_folder,
            commands::fivem_reshade::fivem_reshade_status,
            commands::fivem_reshade::fivem_reshade_install,
            commands::fivem_reshade::fivem_reshade_remove,
            commands::fivem_sky::fivem_sky_status,
            commands::fivem_sky::fivem_sky_read_base,
            commands::fivem_sky::fivem_sky_install,
            commands::fivem_sky::fivem_sky_restore,
            commands::misc::save_fivem_pack_zip,
            commands::misc::install_fivem_pack,
            commands::misc::uninstall_fivem_pack,
            commands::graphics::install_fivem_reshade,
            commands::graphics::install_fivem_reshade_assets,
            commands::graphics::install_realistic_sky_variant,
            commands::graphics::restore_realistic_sky,
            commands::graphics::install_realistic_cloud_contrail_pack,
            commands::graphics::restore_realistic_cloud_contrail_pack,
            commands::misc::read_text_file,
            commands::misc::read_fivem_log,
             commands::misc::open_msi_utility,
             commands::misc::import_nvidia_preset,
            commands::misc::reset_nvidia_preset_import_cancel,
            commands::misc::cancel_nvidia_preset_import,
            commands::misc::run_script_tweak,
            commands::misc::firmware_restart_info,
            commands::misc::restart_to_bios,
            commands::misc::cancel_restart_to_bios,
            commands::task_manager::scan_task_manager,
            commands::task_manager::kill_app,
            commands::task_manager::disable_startup_app,
            commands::task_manager::get_startup_value,
            commands::process_reducer::scan_process_reducer,
            commands::process_reducer::request_process_close,
            commands::process_reducer::get_process_reducer_mode_status,
            commands::process_reducer::set_process_reducer_mode,
            commands::game_detection::detect_installed_games,
            commands::gaming_mode::gaming_mode_status,
            commands::gaming_mode::foreground_app,
            commands::now_playing::read_now_playing,
            commands::now_playing::media_control,
            commands::gaming_mode::enable_gaming_mode,
            commands::gaming_mode::disable_gaming_mode,
            commands::fivem_session_profile::read_fivem_session_context,
            commands::sound::play_success_sound,
            commands::sound::play_error_sound,
            commands::gta6_stream::gta6_save_log,
            commands::gta6_playstation::gta6_ps_search,
            commands::gta6_playstation::gta6_ps_player_status,
            commands::gta6_playstation::gta6_ps_player_install,
            commands::gta6_playstation::gta6_ps_player_open,
            commands::gta6_playstation::gta6_ps_player_start,
            commands::gta6_playstation::gta6_ps_capture_start,
            commands::gta6_playstation::gta6_ps_capture_stop,
            commands::gta6_xbox_auth::gta6_xbox_code_start,
            commands::gta6_xbox_auth::gta6_xbox_status,
            commands::gta6_xbox_auth::gta6_xbox_signout,
            commands::gta6_xbox_auth::gta6_xhome_login,
            commands::gta6_xbox_auth::gta6_xhome_transfer_token,
            commands::gta6_xbox_auth::gta6_xhome_request,
            commands::gta6_playstation::gta6_gaming_focus,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Opti Gods");
}
