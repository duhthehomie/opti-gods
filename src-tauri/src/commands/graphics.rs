use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Emitter};

const OFFICIAL_RESHADE_PAGE: &str = "https://reshade.me/";
const MAX_INSTALLER_BYTES: u64 = 100 * 1024 * 1024;
const MAX_SKY_XML_BYTES: usize = 2_000_000;
const CLOUDS_XML_SIZE: usize = 12_151;
const CLOUD_KEYFRAMES_XML_SIZE: usize = 95_654;
const CONTRAILS_RPF_SIZE: usize = 49_356_800;
const CLOUDS_XML_SHA256: &str = "e403cfae123bcba438807812d9cef71d2da39347bc4bea56c14454e228bcf0b8";
const CLOUD_KEYFRAMES_XML_SHA256: &str = "616a136b50684f79502212d32da28aaf125bc66dec2d0aa589838f6384610cb4";
const CONTRAILS_RPF_SHA256: &str = "de66a77e28e6886b84b0bf1ab4d0b15cc57e4818d2431a9b92faef4810ef2040";

#[derive(Clone, Serialize)]
pub struct ReShadeInstallProgress {
    pub stage: String,
    pub percent: u8,
}

#[derive(Serialize)]
pub struct ReShadeInstallResult {
    pub ok: bool,
    pub version: String,
    pub message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReShadeInstallSettings {
    pub logo_color: String,
    pub text_color: String,
    pub spin: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReShadeAssetPayload {
    pub relative_path: String,
    pub bytes: Vec<u8>,
}

#[derive(Serialize)]
pub struct ReShadeAssetInstallResult {
    pub ok: bool,
    pub files_installed: usize,
    pub message: String,
}

#[derive(Serialize)]
pub struct RealisticSkyResult {
    pub ok: bool,
    pub variant: String,
    pub message: String,
}

#[derive(Clone, Serialize)]
pub struct GraphicsPackInstallProgress {
    pub stage: String,
    pub percent: u8,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RealisticCloudPackResult {
    pub ok: bool,
    pub files_installed: usize,
    pub message: String,
}

#[derive(Deserialize, Serialize)]
struct SkyBackupManifest {
    original_sha256: String,
    installed_sha256: String,
    variant: String,
}

#[derive(Deserialize, Serialize)]
struct CloudPackBackupManifest {
    files: Vec<CloudPackBackupEntry>,
}

#[derive(Deserialize, Serialize)]
struct CloudPackBackupEntry {
    relative_path: String,
    original_sha256: Option<String>,
    backup_name: Option<String>,
    installed_sha256: String,
}

struct TempDirectory(PathBuf);

impl Drop for TempDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn emit_progress(app: &AppHandle, stage: &str, percent: u8) {
    let _ = app.emit(
        "reshade-install-progress",
        ReShadeInstallProgress {
            stage: stage.to_string(),
            percent: percent.min(100),
        },
    );
}

fn emit_graphics_pack_progress(app: &AppHandle, stage: &str, percent: u8) {
    let _ = app.emit(
        "realistic-cloud-pack-progress",
        GraphicsPackInstallProgress {
            stage: stage.to_string(),
            percent: percent.min(100),
        },
    );
}

fn five_m_app_dir() -> Result<PathBuf, String> {
    let local = std::env::var("LOCALAPPDATA")
        .map_err(|_| "Windows did not provide the local app-data folder.".to_string())?;
    let app_dir = PathBuf::from(local).join("FiveM").join("FiveM.app");
    if !app_dir.join("FiveM.exe").is_file() {
        return Err("FiveM was not found. Launch FiveM once, then try again.".to_string());
    }
    Ok(app_dir)
}

fn ensure_fivem_closed() -> Result<(), String> {
    #[cfg(windows)]
    {
        let output = std::process::Command::new("tasklist.exe")
            .args(["/FO", "CSV", "/NH"])
            .output()
            .map_err(|_| "Could not confirm whether FiveM is closed.".to_string())?;
        if !output.status.success() {
            return Err("Could not confirm whether FiveM is closed.".to_string());
        }
        let process_list = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
        let running = process_list.lines().any(|line| {
            let image_name = line.split(',').next().unwrap_or("").trim_matches('"');
            image_name == "fivem.exe"
                || image_name == "gta5.exe"
                || (image_name.starts_with("fivem_") && image_name.ends_with("gtaprocess.exe"))
        });
        if running {
            return Err("Close FiveM completely, then try again. No files were changed.".to_string());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("FiveM graphics installation is available in the Windows app.".to_string())
    }
}

fn version_tuple(version: &str) -> Option<(u32, u32, u32)> {
    let mut parts = version.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

fn official_setup_from_page(html: &str) -> Result<(String, String), String> {
    let mut versions: Vec<(String, (u32, u32, u32))> = Vec::new();
    for (index, _) in html.match_indices("ReShade_Setup_") {
        let start = index + "ReShade_Setup_".len();
        let tail = &html[start..];
        let Some(end) = tail.find(".exe") else { continue };
        let version = &tail[..end];
        if version.len() > 24 || !version.bytes().all(|byte| byte.is_ascii_digit() || byte == b'.') {
            continue;
        }
        if let Some(parsed) = version_tuple(version) {
            versions.push((version.to_string(), parsed));
        }
    }
    versions.sort_by_key(|(_, version)| *version);
    let version = versions
        .last()
        .map(|(version, _)| version.clone())
        .ok_or_else(|| "The official ReShade page did not show a current installer link.".to_string())?;
    Ok((
        version.clone(),
        format!("https://reshade.me/downloads/ReShade_Setup_{version}.exe"),
    ))
}

fn plugin_folder_has_reshade_or_conflicts(plugins: &Path) -> Result<bool, String> {
    if !plugins.is_dir() {
        return Ok(false);
    }
    let known = [
        "dxgi.dll",
        "d3d11.dll",
        "d3d12.dll",
        "opengl32.dll",
        "reshade64.dll",
        "reshade.ini",
        "reshadepreset.ini",
        "reshade.log",
        "reshade-shaders",
        "optigodsoverlay.fx",
    ];
    for entry in std::fs::read_dir(plugins)
        .map_err(|_| "Could not inspect FiveM's plug-in folder. No files were changed.".to_string())?
    {
        let entry = entry.map_err(|_| "Could not inspect FiveM's plug-in folder.".to_string())?;
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if known.contains(&name.as_str()) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn copy_dir(source: &Path, destination: &Path) -> Result<(), String> {
    std::fs::create_dir_all(destination)
        .map_err(|_| "Could not prepare the ReShade shader folder.".to_string())?;
    for entry in std::fs::read_dir(source)
        .map_err(|_| "The official installer did not create a readable shader folder.".to_string())?
    {
        let entry = entry.map_err(|_| "Could not read the official shader package.".to_string())?;
        let file_type = entry
            .file_type()
            .map_err(|_| "Could not inspect a ReShade shader file.".to_string())?;
        let target = destination.join(entry.file_name());
        if file_type.is_symlink() {
            return Err("The ReShade shader package contains an unexpected link.".to_string());
        }
        if file_type.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else if file_type.is_file() {
            std::fs::copy(entry.path(), target)
                .map_err(|_| "Could not stage an official ReShade shader file.".to_string())?;
        }
    }
    Ok(())
}

fn color_to_fx(value: &str) -> Result<String, String> {
    let hex = value.strip_prefix('#').unwrap_or(value);
    if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Choose valid six-digit logo and text colors.".to_string());
    }
    let red = u8::from_str_radix(&hex[0..2], 16).map_err(|_| "The selected color is invalid.".to_string())?;
    let green = u8::from_str_radix(&hex[2..4], 16).map_err(|_| "The selected color is invalid.".to_string())?;
    let blue = u8::from_str_radix(&hex[4..6], 16).map_err(|_| "The selected color is invalid.".to_string())?;
    Ok(format!(
        "{:.6},{:.6},{:.6}",
        red as f32 / 255.0,
        green as f32 / 255.0,
        blue as f32 / 255.0
    ))
}

fn write_staged_plugin_files(
    stage: &Path,
    official_stage: &Path,
    settings: &ReShadeInstallSettings,
) -> Result<Vec<&'static str>, String> {
    let source_dll = ["dxgi.dll", "d3d11.dll", "ReShade64.dll"]
        .iter()
        .map(|name| official_stage.join(name))
        .find(|path| path.is_file())
        .ok_or_else(|| "The official installer did not produce its DirectX plug-in.".to_string())?;
    let dll_bytes = std::fs::read(source_dll)
        .map_err(|_| "Could not read the ReShade plug-in created in the safe staging folder.".to_string())?;
    if dll_bytes.len() < 500_000 || dll_bytes.get(0..2) != Some(b"MZ") {
        return Err("The official ReShade plug-in failed its file check. Nothing was installed.".to_string());
    }

    let shaders_source = official_stage.join("reshade-shaders");
    if !shaders_source.is_dir() {
        return Err("The official installer did not create its shader package.".to_string());
    }
    let shaders = stage.join("reshade-shaders");
    copy_dir(&shaders_source, &shaders)?;
    std::fs::create_dir_all(shaders.join("Shaders"))
        .map_err(|_| "Could not prepare the Opti Gods shader folder.".to_string())?;
    std::fs::create_dir_all(shaders.join("Textures"))
        .map_err(|_| "Could not prepare the Opti Gods texture folder.".to_string())?;
    std::fs::write(
        shaders.join("Shaders").join("OptiGodsOverlay.fx"),
        include_bytes!("../../../public/reshade-presets/OptiGodsOverlay.fx"),
    )
    .map_err(|_| "Could not stage the Opti Gods overlay shader.".to_string())?;
    std::fs::write(
        shaders.join("Textures").join("OptiGodsLogo3D.png"),
        include_bytes!("../../../public/reshade-presets/OptiGodsLogo3D.png"),
    )
    .map_err(|_| "Could not stage the Opti Gods logo texture.".to_string())?;
    std::fs::write(
        shaders.join("Textures").join("OptiGodsTagline.png"),
        include_bytes!("../../../public/reshade-presets/OptiGodsTagline.png"),
    )
    .map_err(|_| "Could not stage the Opti Gods tagline texture.".to_string())?;

    std::fs::write(stage.join("dxgi.dll"), dll_bytes)
        .map_err(|_| "Could not stage the ReShade DirectX plug-in.".to_string())?;
    std::fs::write(
        stage.join("ReShade.ini"),
        "[GENERAL]\r\nEffectSearchPaths=.\u{5c}reshade-shaders\u{5c}Shaders\u{5c}**\r\nTextureSearchPaths=.\u{5c}reshade-shaders\u{5c}Textures\u{5c}**\r\nPresetPath=.\u{5c}ReShadePreset.ini\r\nPerformanceMode=0\r\n\r\n[INPUT]\r\nKeyOverlay=36,0,0,0\r\n",
    )
    .map_err(|_| "Could not stage the ReShade configuration.".to_string())?;
    let logo_color = color_to_fx(&settings.logo_color)?;
    let text_color = color_to_fx(&settings.text_color)?;
    let preset = format!(
        "Techniques=OptiGodsOverlay@OptiGodsOverlay.fx\r\nTechniqueSorting=OptiGodsOverlay@OptiGodsOverlay.fx\r\n\r\n[OptiGodsOverlay.fx]\r\nfLogoColor={logo_color}\r\nfTextColor={text_color}\r\nbSpin={}\r\n",
        u8::from(settings.spin)
    );
    std::fs::write(stage.join("ReShadePreset.ini"), preset)
    .map_err(|_| "Could not stage the Opti Gods overlay preset.".to_string())?;

    Ok(vec!["dxgi.dll", "ReShade.ini", "ReShadePreset.ini", "reshade-shaders"])
}

#[tauri::command]
pub async fn install_fivem_reshade(
    app: AppHandle,
    settings: ReShadeInstallSettings,
) -> Result<ReShadeInstallResult, String> {
    #[cfg(not(windows))]
    {
        let _ = app;
        let _ = settings;
        return Err("One-click ReShade installation is available in the Windows app.".to_string());
    }
    #[cfg(windows)]
    {
        let _ = color_to_fx(&settings.logo_color)?;
        let _ = color_to_fx(&settings.text_color)?;
        emit_progress(&app, "Checking FiveM", 2);
        ensure_fivem_closed()?;
        let app_dir = five_m_app_dir()?;
        let plugins = app_dir.join("plugins");
        if plugin_folder_has_reshade_or_conflicts(&plugins)? {
            return Err(
                "A ReShade install or conflicting plug-in already exists. Nothing was changed, so your existing files stay untouched."
                    .to_string(),
            );
        }

        let id = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| "The system clock is invalid.".to_string())?
            .as_millis();
        let work = std::env::temp_dir().join(format!("OptiGods-ReShade-{id}"));
        std::fs::create_dir(&work)
            .map_err(|_| "Could not create a temporary ReShade download folder.".to_string())?;
        let _cleanup = TempDirectory(work.clone());
        let official_stage = work.join("target");
        std::fs::create_dir(&official_stage)
            .map_err(|_| "Could not prepare a safe ReShade staging folder.".to_string())?;
        std::fs::copy(app_dir.join("FiveM.exe"), official_stage.join("FiveM.exe"))
            .map_err(|_| "Could not stage FiveM safely for the official installer.".to_string())?;

        emit_progress(&app, "Checking reshade.me for the latest release", 5);
        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .timeout(std::time::Duration::from_secs(180))
            .build()
            .map_err(|_| "Could not prepare a secure connection to reshade.me.".to_string())?;
        let page = client
            .get(OFFICIAL_RESHADE_PAGE)
            .send()
            .await
            .map_err(|_| "Could not reach reshade.me. Check your connection and try again.".to_string())?
            .error_for_status()
            .map_err(|_| "reshade.me did not return its download page.".to_string())?
            .text()
            .await
            .map_err(|_| "Could not read the official ReShade download page.".to_string())?;
        let (version, installer_url) = official_setup_from_page(&page)?;
        emit_progress(&app, &format!("Downloading official ReShade {version}"), 8);
        let response = client
            .get(&installer_url)
            .send()
            .await
            .map_err(|_| "Could not download the installer from reshade.me.".to_string())?;
        if response.url().host_str() != Some("reshade.me") {
            return Err("The ReShade download redirected away from reshade.me. No files were changed.".to_string());
        }
        if let Some(length) = response.content_length() {
            if length == 0 || length > MAX_INSTALLER_BYTES {
                return Err("The official installer size did not pass its safety check.".to_string());
            }
        }
        let total = response.content_length().unwrap_or(0);
        let mut response = response;
        let installer_path = work.join("ReShadeSetup.exe");
        let mut file = tokio::fs::File::create(&installer_path)
            .await
            .map_err(|_| "Could not save the official ReShade installer.".to_string())?;
        let mut downloaded = 0u64;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "The official ReShade download ended unexpectedly.".to_string())?
        {
            downloaded += chunk.len() as u64;
            if downloaded > MAX_INSTALLER_BYTES {
                return Err("The official ReShade download exceeded the size limit.".to_string());
            }
            tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
                .await
                .map_err(|_| "Could not write the ReShade installer to disk.".to_string())?;
            let percent = if total > 0 {
                8 + ((downloaded.saturating_mul(52) / total).min(52) as u8)
            } else {
                8
            };
            emit_progress(&app, "Downloading the official installer", percent);
        }
        tokio::io::AsyncWriteExt::flush(&mut file)
            .await
            .map_err(|_| "Could not finish saving the ReShade installer.".to_string())?;
        drop(file);
        let installer = std::fs::read(&installer_path)
            .map_err(|_| "Could not verify the downloaded ReShade installer.".to_string())?;
        if installer.len() < 500_000 || installer.get(0..2) != Some(b"MZ") {
            return Err("The official ReShade download failed its executable check. No FiveM files were changed.".to_string());
        }

        emit_progress(&app, "Running the official installer in a temporary folder", 64);
        let output = tokio::process::Command::new(&installer_path)
            .arg(official_stage.join("FiveM.exe"))
            .args(["--api", "dxgi", "--headless"])
            .current_dir(&official_stage)
            .output()
            .await
            .map_err(|_| "The official ReShade setup could not start. No FiveM files were changed.".to_string())?;
        if !output.status.success() {
            return Err("The official ReShade installer could not complete in staging. No FiveM files were changed.".to_string());
        }
        emit_progress(&app, "Preparing ReShade and the Opti Gods overlay", 78);

        let plugin_stage = if plugins.exists() {
            plugins.join(".optigods-reshade-staging")
        } else {
            std::fs::create_dir(&plugins)
                .map_err(|_| "Could not create FiveM's plug-in folder.".to_string())?;
            plugins.join(".optigods-reshade-staging")
        };
        if plugin_stage.exists() {
            return Err("A previous ReShade staging folder exists. Nothing was changed; review it before trying again.".to_string());
        }
        std::fs::create_dir(&plugin_stage)
            .map_err(|_| "Could not create the final ReShade staging folder.".to_string())?;
        let staged_files = match write_staged_plugin_files(&plugin_stage, &official_stage, &settings) {
            Ok(files) => files,
            Err(error) => {
                let _ = std::fs::remove_dir_all(&plugin_stage);
                return Err(error);
            }
        };
        if staged_files.iter().any(|name| plugins.join(name).exists()) {
            let _ = std::fs::remove_dir_all(&plugin_stage);
            return Err("A destination file appeared during setup. Existing files were preserved; retry after checking FiveM's plug-in folder.".to_string());
        }

        emit_progress(&app, "Installing and verifying files", 90);
        let mut installed: Vec<&str> = Vec::new();
        for name in &staged_files {
            let from = plugin_stage.join(name);
            let to = plugins.join(name);
            if let Err(error) = std::fs::rename(&from, &to) {
                for installed_name in installed {
                    let _ = std::fs::remove_dir_all(plugins.join(installed_name));
                    let _ = std::fs::remove_file(plugins.join(installed_name));
                }
                let _ = std::fs::remove_dir_all(&plugin_stage);
                return Err(format!(
                    "FiveM plug-in installation stopped and the partial install was removed: {error}"
                ));
            }
            installed.push(name);
        }
        let _ = std::fs::remove_dir_all(&plugin_stage);
        if !plugins.join("dxgi.dll").is_file()
            || !plugins.join("reshade-shaders/Shaders/OptiGodsOverlay.fx").is_file()
            || !plugins.join("reshade-shaders/Textures/OptiGodsLogo3D.png").is_file()
            || !plugins.join("reshade-shaders/Textures/OptiGodsTagline.png").is_file()
        {
            for name in installed {
                let _ = std::fs::remove_dir_all(plugins.join(name));
                let _ = std::fs::remove_file(plugins.join(name));
            }
            return Err("The final ReShade file check failed; partial files were removed.".to_string());
        }
        emit_progress(&app, "Installed", 100);
        Ok(ReShadeInstallResult {
            ok: true,
            version,
            message: "ReShade and the Opti Gods overlay are installed. Restart FiveM; it must generate its own ReShade permission line, and some servers block client plug-ins.".to_string(),
        })
    }
}

fn validate_reshade_asset_path(relative_path: &str) -> Result<String, String> {
    if relative_path.is_empty()
        || relative_path.len() > 240
        || relative_path.starts_with('/')
        || relative_path.contains('\\')
        || relative_path.contains(':')
    {
        return Err("The ReShade asset path is invalid.".to_string());
    }
    let parts: Vec<&str> = relative_path.split('/').collect();
    if parts.len() < 2 || parts.iter().any(|part| {
        part.is_empty()
            || *part == "."
            || *part == ".."
            || !part.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b' ')
            })
    }) {
        return Err("The ReShade asset path contains unsafe folder or file names.".to_string());
    }
    let folder = parts[0].to_ascii_lowercase();
    let file_name = parts.last().unwrap_or(&"").to_ascii_lowercase();
    let extension = Path::new(&file_name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let valid = match folder.as_str() {
        "shaders" => matches!(extension, "fx" | "fxh"),
        "textures" => matches!(extension, "png" | "dds" | "jpg" | "jpeg" | "bmp"),
        "presets" => extension == "ini",
        _ => false,
    };
    if !valid {
        return Err("Only ReShade .fx/.fxh shaders, .ini presets, and supported image textures can be imported.".to_string());
    }
    Ok(parts.join("/"))
}

#[tauri::command]
pub fn install_fivem_reshade_assets(
    files: Vec<ReShadeAssetPayload>,
) -> Result<ReShadeAssetInstallResult, String> {
    if files.is_empty() || files.len() > 100 {
        return Err("Select between 1 and 100 ReShade files.".to_string());
    }
    let mut planned = Vec::with_capacity(files.len());
    let mut total_bytes = 0usize;
    let mut unique_paths = std::collections::HashSet::new();
    for file in files {
        let relative_path = validate_reshade_asset_path(&file.relative_path)?;
        if file.bytes.is_empty() || file.bytes.len() > 8 * 1024 * 1024 {
            return Err("Each imported ReShade file must be no larger than 8 MB.".to_string());
        }
        total_bytes = total_bytes.saturating_add(file.bytes.len());
        if total_bytes > 12 * 1024 * 1024 {
            return Err("The total ReShade import exceeds 12 MB.".to_string());
        }
        if !unique_paths.insert(relative_path.to_ascii_lowercase()) {
            return Err("The selected preset contains duplicate file names.".to_string());
        }
        planned.push((relative_path, file.bytes));
    }

    ensure_fivem_closed()?;
    let app_dir = five_m_app_dir()?;
    let plugins = app_dir.join("plugins");
    let shader_root = plugins.join("reshade-shaders");
    if !plugins.join("dxgi.dll").is_file() || !plugins.join("ReShade.ini").is_file() || !shader_root.is_dir() {
        return Err("Install ReShade first. No preset or shader files were changed.".to_string());
    }

    let mut destinations = Vec::with_capacity(planned.len());
    for (relative_path, _) in &planned {
        let target = shader_root.join(relative_path);
        if std::fs::symlink_metadata(&target).is_ok() {
            return Err(format!(
                "The file {} already exists. Nothing was overwritten.",
                target.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
        let mut parent = target.parent();
        while let Some(path) = parent {
            if path == shader_root {
                break;
            }
            if let Ok(metadata) = std::fs::symlink_metadata(path) {
                if metadata.file_type().is_symlink() || !metadata.is_dir() {
                    return Err("An existing ReShade asset folder is unsafe or not a directory.".to_string());
                }
            }
            parent = path.parent();
        }
        destinations.push(target);
    }

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let staging = std::env::temp_dir().join(format!("OptiGods-ReShade-Import-{stamp}"));
    std::fs::create_dir(&staging)
        .map_err(|_| "Could not prepare a temporary ReShade import folder.".to_string())?;
    let staging_guard = TempDirectory(staging.clone());
    for ((relative_path, bytes), _) in planned.iter().zip(destinations.iter()) {
        let staged_path = staging.join(relative_path);
        if let Some(parent) = staged_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|_| "Could not stage the selected ReShade asset files.".to_string())?;
        }
        std::fs::write(staged_path, bytes)
            .map_err(|_| "Could not stage the selected ReShade asset files.".to_string())?;
    }

    let mut installed: Vec<PathBuf> = Vec::new();
    for ((relative_path, _), destination) in planned.iter().zip(destinations.iter()) {
        if let Some(parent) = destination.parent() {
            if let Err(error) = std::fs::create_dir_all(parent) {
                for path in installed {
                    let _ = std::fs::remove_file(path);
                }
                return Err(format!("Could not prepare the ReShade asset folder: {error}"));
            }
        }
        if let Err(error) = std::fs::rename(staging.join(relative_path), destination) {
            for path in installed {
                let _ = std::fs::remove_file(path);
            }
            return Err(format!("ReShade import stopped and the partial files were removed: {error}"));
        }
        installed.push(destination.clone());
    }
    drop(staging_guard);

    Ok(ReShadeAssetInstallResult {
        ok: true,
        files_installed: installed.len(),
        message: format!(
            "Imported {} file(s) into ReShade Presets, Shaders, and Textures. Existing files were not overwritten; select an imported .ini preset from ReShade Home if needed.",
            installed.len()
        ),
    })
}

#[derive(Clone, Copy)]
struct SkyFactors {
    zenith: [f64; 3],
    transition: [f64; 3],
    horizon: [f64; 3],
}

fn sky_factors(variant: &str) -> Result<SkyFactors, String> {
    match variant {
        "natural-blue" => Ok(SkyFactors {
            zenith: [0.97, 0.99, 1.015],
            transition: [0.985, 0.995, 1.01],
            horizon: [1.0, 1.0, 1.0],
        }),
        "deeper-blue" => Ok(SkyFactors {
            zenith: [0.91, 0.98, 1.04],
            transition: [0.95, 0.99, 1.03],
            horizon: [1.0, 1.0, 1.0],
        }),
        "soft-horizon" => Ok(SkyFactors {
            zenith: [0.97, 0.99, 1.01],
            transition: [1.0, 1.005, 1.0],
            horizon: [1.015, 1.01, 0.99],
        }),
        _ => Err("Choose one of the available Realistic Sky looks.".to_string()),
    }
}

fn color_field_group(tag: &str) -> Option<usize> {
    if tag.starts_with("sky_zenith_col_") {
        Some(0)
    } else if tag.starts_with("sky_zenith_transition_col_") {
        Some(1)
    } else if tag.starts_with("sky_azimuth_east_col_")
        || tag.starts_with("sky_azimuth_transition_col_")
        || tag.starts_with("sky_azimuth_west_col_")
    {
        Some(2)
    } else if tag.starts_with("sky_sun_col_") || tag.starts_with("sky_sun_disc_col_") {
        Some(3)
    } else if tag == "sky_sun_hdr" {
        Some(4)
    } else if tag == "sky_sun_scatter_inten" {
        Some(5)
    } else {
        None
    }
}

fn patch_sky_xml(input: &str, variant: &str) -> Result<String, String> {
    let factors = sky_factors(variant)?;
    if input.len() > MAX_SKY_XML_BYTES
        || !input.contains("<timecycle_keyframe_data")
        || !input.contains("</timecycle_keyframe_data>")
        || !input.contains("<region ")
    {
        return Err("FiveM's sky file is missing the expected timecycle structure.".to_string());
    }

    let mut output = String::with_capacity(input.len());
    let mut cursor = 0usize;
    let mut changed_groups = [false; 3];
    let mut changed_sun_color = false;
    let mut changed_sun_hdr = false;
    let mut changed_sun_scatter = false;
    let mut changed_fields = 0usize;
    while let Some(open_rel) = input[cursor..].find('<') {
        let open = cursor + open_rel;
        let Some(name_end_rel) = input[open..].find('>') else { break };
        let name_end = open + name_end_rel;
        let name_text = &input[open + 1..name_end];
        if name_text.starts_with('/') || name_text.starts_with('?') || name_text.starts_with('!') {
            output.push_str(&input[cursor..name_end + 1]);
            cursor = name_end + 1;
            continue;
        }
        let tag = name_text.split_whitespace().next().unwrap_or("");
        let Some(group) = color_field_group(tag) else {
            output.push_str(&input[cursor..name_end + 1]);
            cursor = name_end + 1;
            continue;
        };
        let close_tag = format!("</{tag}>");
        let value_start = name_end + 1;
        let Some(close_rel) = input[value_start..].find(&close_tag) else {
            return Err(format!("FiveM's sky file has an incomplete {tag} field."));
        };
        let value_end = value_start + close_rel;
        let channel = match (group, tag.chars().last().unwrap_or(' ')) {
            (0..=3, 'r') => 0,
            (0..=3, 'g') => 1,
            (0..=3, 'b') => 2,
            (4, _) => 0,
            (5, _) => 0,
            _ => {
                output.push_str(&input[cursor..value_end + close_tag.len()]);
                cursor = value_end + close_tag.len();
                continue;
            }
        };
        let multiplier = match group {
            0 => factors.zenith[channel],
            1 => factors.transition[channel],
            2 => factors.horizon[channel],
            3 => [0.86, 0.88, 0.92][channel],
            4 => 0.35,
            5 => 0.30,
            _ => unreachable!(),
        };
        let values: Vec<&str> = input[value_start..value_end].split_whitespace().collect();
        if values.len() != 13 {
            return Err(format!("FiveM's {tag} field does not contain all 13 time slots."));
        }
        let mut replaced = String::new();
        for (index, value) in values.iter().enumerate() {
            let number = value
                .parse::<f64>()
                .map_err(|_| format!("FiveM's {tag} field contains an invalid number."))?;
            if !number.is_finite() || number < 0.0 || number > 4096.0 {
                return Err(format!("FiveM's {tag} field contains an unsafe number."));
            }
            if index > 0 {
                replaced.push(' ');
            }
            replaced.push_str(&format!("{:.4}", (number * multiplier).clamp(0.0, 4096.0)));
        }
        output.push_str(&input[cursor..value_start]);
        output.push_str(&replaced);
        output.push_str(&input[value_end..value_end + close_tag.len()]);
        cursor = value_end + close_tag.len();
        match group {
            0..=2 => changed_groups[group] = true,
            3 => changed_sun_color = true,
            4 => changed_sun_hdr = true,
            5 => changed_sun_scatter = true,
            _ => unreachable!(),
        }
        changed_fields += 1;
    }
    output.push_str(&input[cursor..]);
    if changed_fields < 20
        || changed_groups.iter().any(|changed| !changed)
        || !changed_sun_color
        || !changed_sun_hdr
        || !changed_sun_scatter
    {
        return Err("FiveM's sky file is missing expected existing sky or sun settings; it was left unchanged.".to_string());
    }
    Ok(output)
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn save_text_safely(path: &Path, content: &[u8]) -> Result<(), String> {
    let temp = path.with_extension("optigods-writing");
    std::fs::write(&temp, content).map_err(|_| "Could not stage the graphics file.".to_string())?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|_| "Could not replace the FiveM sky file.".to_string())?;
    }
    std::fs::rename(&temp, path).map_err(|_| "Could not finish installing the FiveM sky file.".to_string())
}

fn save_binary_safely(path: &Path, content: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| "The graphics file location is invalid.".to_string())?;
    let file_name = path.file_name().and_then(|name| name.to_str()).unwrap_or("graphics-pack");
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temp = parent.join(format!(".{file_name}.optigods-{stamp}.tmp"));
    std::fs::write(&temp, content).map_err(|_| "Could not stage a graphics-pack file.".to_string())?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|_| "Could not replace a backed-up graphics-pack file.".to_string())?;
    }
    std::fs::rename(&temp, path).map_err(|_| "Could not finish writing a graphics-pack file.".to_string())
}

fn graphics_asset_url(api_base: &str, asset_id: &str) -> Result<reqwest::Url, String> {
    if !matches!(asset_id, "clouds" | "cloud-keyframes" | "contrails") {
        return Err("The requested Graphics Studio asset is not supported.".to_string());
    }
    let mut url = reqwest::Url::parse(api_base.trim_end_matches('/'))
        .map_err(|_| "The Graphics Studio asset server address is invalid.".to_string())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !matches!(url.host_str(), Some("optigods.com" | "optigods.replit.app"))
    {
        return Err("The Graphics Studio asset server is not an approved Opti Gods host.".to_string());
    }
    url.set_path(&format!("/api/graphics-studio/assets/{asset_id}"));
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

async fn download_graphics_asset(
    client: &reqwest::Client,
    app: &AppHandle,
    api_base: &str,
    asset_id: &str,
    native_auth: Option<&str>,
    admin_key: Option<&str>,
    expected_size: usize,
    expected_sha256: &str,
    progress_start: u8,
    progress_end: u8,
) -> Result<Vec<u8>, String> {
    let url = graphics_asset_url(api_base, asset_id)?;
    let mut request = client.get(url);
    for (header_name, value) in [
        ("X-Native-Auth", native_auth),
        ("X-Admin-Key", admin_key),
    ] {
        if let Some(value) = value.filter(|value| !value.is_empty()) {
            if value.len() > 4096 || value.contains('\r') || value.contains('\n') {
                return Err("The Graphics Studio sign-in token is invalid.".to_string());
            }
            request = request.header(header_name, value);
        }
    }
    let mut response = request
        .send()
        .await
        .map_err(|_| "Could not reach the Graphics Studio asset server. Check your connection and try again.".to_string())?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED
        || response.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err("Graphics Studio access is required. Sign in to Discord and confirm your access is enabled.".to_string());
    }
    if !response.status().is_success() {
        return Err("The Graphics Studio asset server could not provide this pack.".to_string());
    }
    if !matches!(response.url().host_str(), Some("optigods.com" | "optigods.replit.app")) {
        return Err("The Graphics Studio asset download redirected to an unapproved host.".to_string());
    }
    if response.content_length() != Some(expected_size as u64) {
        return Err("The downloaded Graphics Studio file has an unexpected size; nothing was installed.".to_string());
    }

    let mut contents = Vec::with_capacity(expected_size);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "The Graphics Studio download stopped before it finished.".to_string())?
    {
        contents.extend_from_slice(&chunk);
        if contents.len() > expected_size {
            return Err("The downloaded Graphics Studio file was larger than expected; nothing was installed.".to_string());
        }
        let ratio = contents.len() as f64 / expected_size as f64;
        let percent = progress_start + ((progress_end - progress_start) as f64 * ratio) as u8;
        emit_graphics_pack_progress(app, &format!("Downloading {asset_id}"), percent);
    }
    if contents.len() != expected_size || sha256(&contents) != expected_sha256 {
        return Err("A Graphics Studio file failed its integrity check; nothing was installed.".to_string());
    }
    Ok(contents)
}

fn validate_cloud_pack_payloads(clouds: &[u8], keyframes: &[u8], contrails: &[u8]) -> Result<(), String> {
    if clouds.len() != CLOUDS_XML_SIZE
        || keyframes.len() != CLOUD_KEYFRAMES_XML_SIZE
        || contrails.len() != CONTRAILS_RPF_SIZE
        || sha256(clouds) != CLOUDS_XML_SHA256
        || sha256(keyframes) != CLOUD_KEYFRAMES_XML_SHA256
        || sha256(contrails) != CONTRAILS_RPF_SHA256
    {
        return Err("A Clouds or Contrails asset failed verification; no FiveM files were changed.".to_string());
    }
    let clouds_text = std::str::from_utf8(clouds)
        .map_err(|_| "The Clouds configuration is not valid UTF-8.".to_string())?;
    let keyframes_text = std::str::from_utf8(keyframes)
        .map_err(|_| "The cloud keyframes configuration is not valid UTF-8.".to_string())?;
    if !clouds_text.contains("<CloudHatManager>") || !clouds_text.contains("</CloudHatManager>")
        || !keyframes_text.contains("<CloudSettingsMap>") || !keyframes_text.contains("</CloudSettingsMap>")
        || !contrails.starts_with(b"7FPR")
    {
        return Err("The downloaded Clouds or Contrails file has an unsupported format; nothing was installed.".to_string());
    }
    Ok(())
}

fn cloud_pack_backup_paths(app_dir: &Path) -> (PathBuf, PathBuf) {
    let backup_dir = app_dir.join(".optigods-backups").join("clouds-contrails");
    (backup_dir.clone(), backup_dir.join("manifest.json"))
}

fn cloud_pack_target(app_dir: &Path, relative_path: &str) -> Option<PathBuf> {
    match relative_path {
        "citizen/common/data/clouds.xml" => Some(
            app_dir.join("citizen").join("common").join("data").join("clouds.xml"),
        ),
        "citizen/common/data/cloudkeyframes.xml" => Some(
            app_dir.join("citizen").join("common").join("data").join("cloudkeyframes.xml"),
        ),
        "mods/OptiGods-Contrails.rpf" => Some(app_dir.join("mods").join("OptiGods-Contrails.rpf")),
        _ => None,
    }
}

fn safe_regular_file(path: &Path) -> Result<Vec<u8>, String> {
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|_| format!("The required FiveM file {} was not found.", path.file_name().unwrap_or_default().to_string_lossy()))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("A Clouds or Contrails destination is not a normal file. Nothing was changed.".to_string());
    }
    if metadata.len() > (CONTRAILS_RPF_SIZE as u64) {
        return Err("A Clouds or Contrails file is larger than the supported safety limit.".to_string());
    }
    std::fs::read(path).map_err(|_| "Could not read a Clouds or Contrails destination file.".to_string())
}

fn ensure_safe_parent_directories(root: &Path, file_path: &Path) -> Result<(), String> {
    let root_metadata = std::fs::symlink_metadata(root)
        .map_err(|_| "FiveM's application folder could not be inspected.".to_string())?;
    if root_metadata.file_type().is_symlink() || !root_metadata.is_dir() {
        return Err("FiveM's application folder is not a normal directory.".to_string());
    }
    let parent = file_path.parent().ok_or_else(|| "A graphics-pack file path is invalid.".to_string())?;
    let relative = parent.strip_prefix(root)
        .map_err(|_| "A graphics-pack file path escaped the FiveM folder.".to_string())?;
    let mut current = root.to_path_buf();
    for component in relative.components() {
        if !matches!(component, Component::Normal(_)) {
            return Err("A graphics-pack folder path is unsafe.".to_string());
        }
        current.push(component);
        let metadata = std::fs::symlink_metadata(&current)
            .map_err(|_| "A required FiveM graphics folder was not found.".to_string())?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err("A Clouds or Contrails folder is a link or not a normal directory.".to_string());
        }
    }
    Ok(())
}

fn ensure_optional_plain_directory(path: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            Err("The Opti Gods backup location is not a normal folder.".to_string())
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("The Opti Gods backup location could not be inspected.".to_string()),
    }
}

fn validate_cloud_backup_contents(backup_dir: &Path) -> Result<(), String> {
    let expected = [
        "manifest.json",
        "original-clouds.xml",
        "original-cloudkeyframes.xml",
    ];
    let mut found = std::collections::HashSet::new();
    for entry in std::fs::read_dir(backup_dir)
        .map_err(|_| "Could not inspect the Clouds and Contrails backup folder.".to_string())?
    {
        let entry = entry.map_err(|_| "Could not inspect the Clouds and Contrails backup folder.".to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        let metadata = std::fs::symlink_metadata(entry.path())
            .map_err(|_| "Could not inspect a Clouds and Contrails backup file.".to_string())?;
        if !expected.contains(&name.as_str())
            || !found.insert(name)
            || metadata.file_type().is_symlink()
            || !metadata.is_file()
        {
            return Err("The backup folder contains unexpected files. It was preserved.".to_string());
        }
    }
    if expected.iter().any(|name| !found.contains(*name)) {
        return Err("The Clouds and Contrails backup is incomplete. Nothing was changed.".to_string());
    }
    Ok(())
}

fn rollback_cloud_pack_changes(snapshots: &[(PathBuf, Option<Vec<u8>>)]) {
    for (path, original) in snapshots.iter().rev() {
        match original {
            Some(contents) => {
                let _ = save_binary_safely(path, contents);
            }
            None => {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

fn install_cloud_pack_files(
    app_dir: &Path,
    clouds: &[u8],
    keyframes: &[u8],
    contrails: &[u8],
) -> Result<RealisticCloudPackResult, String> {
    validate_cloud_pack_payloads(clouds, keyframes, contrails)?;
    let app_metadata = std::fs::symlink_metadata(app_dir)
        .map_err(|_| "FiveM's application folder could not be inspected.".to_string())?;
    if app_metadata.file_type().is_symlink() || !app_metadata.is_dir() {
        return Err("FiveM's application folder is not a normal directory.".to_string());
    }
    let mods_dir = app_dir.join("mods");
    if let Ok(metadata) = std::fs::symlink_metadata(&mods_dir) {
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err("FiveM's mods folder is not a normal directory. Nothing was changed.".to_string());
        }
    } else {
        std::fs::create_dir_all(&mods_dir)
            .map_err(|_| "Could not create FiveM's mods folder. Nothing was changed.".to_string())?;
    }

    let targets = [
        (
            "citizen/common/data/clouds.xml",
            cloud_pack_target(app_dir, "citizen/common/data/clouds.xml").unwrap(),
            "original-clouds.xml",
            clouds,
        ),
        (
            "citizen/common/data/cloudkeyframes.xml",
            cloud_pack_target(app_dir, "citizen/common/data/cloudkeyframes.xml").unwrap(),
            "original-cloudkeyframes.xml",
            keyframes,
        ),
        (
            "mods/OptiGods-Contrails.rpf",
            cloud_pack_target(app_dir, "mods/OptiGods-Contrails.rpf").unwrap(),
            "",
            contrails,
        ),
    ];

    let (backup_dir, manifest_path) = cloud_pack_backup_paths(app_dir);
    let backup_root = app_dir.join(".optigods-backups");
    ensure_optional_plain_directory(&backup_root)?;
    for (_, path, _, _) in &targets {
        ensure_safe_parent_directories(app_dir, path)?;
    }
    if std::fs::symlink_metadata(&backup_dir).is_ok() {
        return Err("A Clouds and Contrails backup already exists. Restore it before installing again.".to_string());
    }
    if std::fs::symlink_metadata(&manifest_path).is_ok() {
        return Err("A Clouds and Contrails backup record already exists. Restore it before installing again.".to_string());
    }

    let mut originals = Vec::with_capacity(targets.len());
    for (relative_path, path, _, _) in &targets {
        match *relative_path {
            "mods/OptiGods-Contrails.rpf" => {
                if std::fs::symlink_metadata(path).is_ok() {
                    return Err("OptiGods-Contrails.rpf already exists. It was left untouched.".to_string());
                }
                originals.push((path.clone(), None));
            }
            _ => {
                let contents = safe_regular_file(path)?;
                if contents.len() > MAX_SKY_XML_BYTES {
                    return Err("A FiveM Clouds file is larger than the supported backup limit. Nothing was changed.".to_string());
                }
                originals.push((path.clone(), Some(contents)));
            }
        }
    }

    std::fs::create_dir_all(&backup_dir)
        .map_err(|_| "Could not create a rollback backup. No FiveM files were changed.".to_string())?;
    let mut manifest_files = Vec::with_capacity(targets.len());
    for ((relative_path, _, backup_name, payload), (_, original)) in targets.iter().zip(originals.iter()) {
        let backup_file = if backup_name.is_empty() { None } else { Some((*backup_name).to_string()) };
        if let (Some(name), Some(contents)) = (backup_file.as_deref(), original.as_deref()) {
            let backup_path = backup_dir.join(name);
            if let Err(_) = std::fs::write(&backup_path, contents) {
                let _ = std::fs::remove_dir_all(&backup_dir);
                return Err("Could not save the original Clouds files. Nothing was changed.".to_string());
            }
        }
        manifest_files.push(CloudPackBackupEntry {
            relative_path: (*relative_path).to_string(),
            original_sha256: original.as_deref().map(sha256),
            backup_name: backup_file,
            installed_sha256: sha256(payload),
        });
    }

    for (index, (_, path, _, payload)) in targets.iter().enumerate() {
        if let Err(error) = save_binary_safely(path, payload) {
            rollback_cloud_pack_changes(&originals[..=index]);
            let _ = std::fs::remove_dir_all(&backup_dir);
            return Err(error);
        }
    }
    let manifest = CloudPackBackupManifest { files: manifest_files };
    let serialized = match serde_json::to_vec_pretty(&manifest) {
        Ok(bytes) => bytes,
        Err(_) => {
            rollback_cloud_pack_changes(&originals);
            let _ = std::fs::remove_dir_all(&backup_dir);
            return Err("Could not create the Clouds and Contrails rollback record.".to_string());
        }
    };
    if save_binary_safely(&manifest_path, &serialized).is_err() {
        rollback_cloud_pack_changes(&originals);
        let _ = std::fs::remove_dir_all(&backup_dir);
        return Err("Could not save the rollback record; the original files were restored.".to_string());
    }

    Ok(RealisticCloudPackResult {
        ok: true,
        files_installed: targets.len(),
        message: "Installed the reviewed Clouds XML files and OptiGods-Contrails.rpf. Existing RPF mods were left untouched; use Restore original to undo these three files.".to_string(),
    })
}

fn restore_cloud_pack_files(app_dir: &Path) -> Result<RealisticCloudPackResult, String> {
    let (backup_dir, manifest_path) = cloud_pack_backup_paths(app_dir);
    ensure_optional_plain_directory(&app_dir.join(".optigods-backups"))?;
    ensure_safe_parent_directories(app_dir, &manifest_path)?;
    validate_cloud_backup_contents(&backup_dir)?;
    let manifest: CloudPackBackupManifest = serde_json::from_slice(
        &safe_regular_file(&manifest_path).map_err(|_| "No valid Opti Gods Clouds and Contrails backup was found.".to_string())?,
    )
    .map_err(|_| "The Clouds and Contrails backup record is invalid.".to_string())?;
    if manifest.files.len() != 3 {
        return Err("The Clouds and Contrails backup record has an unexpected file list. Nothing was changed.".to_string());
    }

    let mut seen = std::collections::HashSet::new();
    let mut current_files = Vec::with_capacity(manifest.files.len());
    let mut restore_files = Vec::with_capacity(manifest.files.len());
    for entry in &manifest.files {
        if !seen.insert(entry.relative_path.as_str()) {
            return Err("The Clouds and Contrails backup record contains duplicate paths.".to_string());
        }
        let target = cloud_pack_target(app_dir, &entry.relative_path)
            .ok_or_else(|| "The Clouds and Contrails backup record contains an unsupported path.".to_string())?;
        let current = safe_regular_file(&target)?;
        if sha256(&current) != entry.installed_sha256 {
            return Err(format!(
                "{} changed after Opti Gods installed it. Current files and backups were preserved.",
                target.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
        let original = match (&entry.backup_name, &entry.original_sha256) {
            (Some(name), Some(expected_hash))
                if matches!(name.as_str(), "original-clouds.xml" | "original-cloudkeyframes.xml") =>
            {
                let backup = safe_regular_file(&backup_dir.join(name))?;
                if backup.len() > MAX_SKY_XML_BYTES || sha256(&backup) != *expected_hash {
                    return Err("An original Clouds backup failed its integrity check. Nothing was changed.".to_string());
                }
                Some(backup)
            }
            (None, None) if entry.relative_path == "mods/OptiGods-Contrails.rpf" => None,
            _ => return Err("The Clouds and Contrails backup record is inconsistent. Nothing was changed.".to_string()),
        };
        current_files.push((target.clone(), Some(current)));
        restore_files.push((target, original));
    }
    if seen.len() != 3
        || !seen.contains("citizen/common/data/clouds.xml")
        || !seen.contains("citizen/common/data/cloudkeyframes.xml")
        || !seen.contains("mods/OptiGods-Contrails.rpf")
    {
        return Err("The Clouds and Contrails backup record is incomplete. Nothing was changed.".to_string());
    }

    for (index, (target, original)) in restore_files.iter().enumerate() {
        let result = match original {
            Some(contents) => save_binary_safely(target, contents),
            None => std::fs::remove_file(target)
                .map_err(|_| "Could not remove OptiGods-Contrails.rpf during restore.".to_string()),
        };
        if let Err(error) = result {
            rollback_cloud_pack_changes(&current_files[..=index]);
            return Err(error);
        }
    }
    std::fs::remove_dir_all(&backup_dir)
        .map_err(|_| "The original files were restored, but the backup folder could not be cleared.".to_string())?;
    Ok(RealisticCloudPackResult {
        ok: true,
        files_installed: 0,
        message: "Restored the original Clouds files and removed OptiGods-Contrails.rpf. Other FiveM mods were left untouched.".to_string(),
    })
}

fn sky_backup_paths(app_dir: &Path) -> (PathBuf, PathBuf) {
    let backup_dir = app_dir.join(".optigods-backups").join("realistic-sky");
    (backup_dir.join("original.xml"), backup_dir.join("manifest.json"))
}

#[tauri::command]
pub fn install_realistic_sky_variant(variant: String) -> Result<RealisticSkyResult, String> {
    #[cfg(windows)]
    {
        ensure_fivem_closed()?;
        let factors = sky_factors(&variant)?;
        let app_dir = five_m_app_dir()?;
        let target = app_dir.join("citizen").join("common").join("data").join("timecycle").join("w_clouds.xml");
        let current = std::fs::read(&target)
            .map_err(|_| "FiveM's own w_clouds.xml was not found. Nothing was changed.".to_string())?;
        let current_text = std::str::from_utf8(&current)
            .map_err(|_| "FiveM's sky file is not valid UTF-8. Nothing was changed.".to_string())?;
        let (original_path, manifest_path) = sky_backup_paths(&app_dir);
        let backup_dir = original_path.parent().ok_or_else(|| "The backup location is invalid.".to_string())?;
        std::fs::create_dir_all(backup_dir)
            .map_err(|_| "Could not create the graphics-pack rollback backup.".to_string())?;

        let original = if manifest_path.exists() {
            let manifest: SkyBackupManifest = serde_json::from_slice(
                &std::fs::read(&manifest_path).map_err(|_| "Could not read the graphics-pack backup.".to_string())?,
            )
            .map_err(|_| "The graphics-pack backup record is invalid. The sky file was left unchanged.".to_string())?;
            if sha256(&current) != manifest.installed_sha256 {
                return Err("FiveM or another mod changed w_clouds.xml after the last Opti Gods install. The file was left untouched.".to_string());
            }
            let original = std::fs::read(&original_path)
                .map_err(|_| "The original sky backup is missing. The current file was left untouched.".to_string())?;
            if sha256(&original) != manifest.original_sha256 {
                return Err("The original sky backup failed its integrity check. The current file was left untouched.".to_string());
            }
            original
        } else {
            if original_path.exists() {
                return Err("An incomplete sky backup exists. Review it before installing another pack.".to_string());
            }
            current.clone()
        };
        let original_text = std::str::from_utf8(&original)
            .map_err(|_| "FiveM's original sky file is not valid UTF-8.".to_string())?;
        let modified = patch_sky_xml(original_text, &variant)?;
        let modified_bytes = modified.into_bytes();
        if !manifest_path.exists() {
            std::fs::write(&original_path, &original)
                .map_err(|_| "Could not save the original sky file for rollback. Nothing was changed.".to_string())?;
        }
        save_text_safely(&target, &modified_bytes)?;
        let manifest = SkyBackupManifest {
            original_sha256: sha256(&original),
            installed_sha256: sha256(&modified_bytes),
            variant: variant.clone(),
        };
        if let Err(error) = std::fs::write(
            &manifest_path,
            serde_json::to_vec_pretty(&manifest).map_err(|_| "Could not create the rollback record.".to_string())?,
        ) {
            let _ = save_text_safely(&target, &original);
            return Err(format!("Could not save the rollback record; the original sky file was restored: {error}"));
        }
        let _ = factors;
        Ok(RealisticSkyResult {
            ok: true,
            variant,
            message: "Updated only the existing blue-sky color values in FiveM's own w_clouds.xml. Your original file is saved for rollback. This color pack does not add contrail models or change server weather.".to_string(),
        })
    }
    #[cfg(not(windows))]
    {
        let _ = variant;
        Err("Realistic FiveM pack installation is available in the Windows app.".to_string())
    }
}

#[tauri::command]
pub fn restore_realistic_sky() -> Result<RealisticSkyResult, String> {
    #[cfg(windows)]
    {
        ensure_fivem_closed()?;
        let app_dir = five_m_app_dir()?;
        let target = app_dir.join("citizen").join("common").join("data").join("timecycle").join("w_clouds.xml");
        let (original_path, manifest_path) = sky_backup_paths(&app_dir);
        let manifest: SkyBackupManifest = serde_json::from_slice(
            &std::fs::read(&manifest_path).map_err(|_| "No Opti Gods sky-pack backup was found.".to_string())?,
        )
        .map_err(|_| "The sky-pack backup record is invalid.".to_string())?;
        let current = std::fs::read(&target).map_err(|_| "FiveM's sky file is missing; the backup was preserved.".to_string())?;
        if sha256(&current) != manifest.installed_sha256 {
            return Err("FiveM or another mod changed w_clouds.xml after the Opti Gods install. The current file and backup were preserved.".to_string());
        }
        let original = std::fs::read(&original_path).map_err(|_| "The original sky backup is missing.".to_string())?;
        if sha256(&original) != manifest.original_sha256 {
            return Err("The original sky backup failed its integrity check. Nothing was changed.".to_string());
        }
        save_text_safely(&target, &original)?;
        let backup_dir = original_path.parent().ok_or_else(|| "The backup location is invalid.".to_string())?;
        std::fs::remove_dir_all(backup_dir)
            .map_err(|_| "FiveM's original sky file was restored, but the backup folder could not be cleared.".to_string())?;
        Ok(RealisticSkyResult {
            ok: true,
            variant: manifest.variant,
            message: "Restored your original FiveM sky file.".to_string(),
        })
    }
    #[cfg(not(windows))]
    {
        Err("Realistic FiveM pack rollback is available in the Windows app.".to_string())
    }
}

#[tauri::command]
pub async fn install_realistic_cloud_contrail_pack(
    app: AppHandle,
    api_base: String,
    native_auth: Option<String>,
    admin_key: Option<String>,
) -> Result<RealisticCloudPackResult, String> {
    #[cfg(windows)]
    {
        emit_graphics_pack_progress(&app, "Checking FiveM and Graphics Studio access", 2);
        ensure_fivem_closed()?;
        let app_dir = five_m_app_dir()?;
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(180))
            .build()
            .map_err(|_| "Could not prepare a secure Graphics Studio download.".to_string())?;
        let native_auth = native_auth.as_deref();
        let admin_key = admin_key.as_deref();

        emit_graphics_pack_progress(&app, "Downloading Contrails", 5);
        let contrails = download_graphics_asset(
            &client,
            &app,
            &api_base,
            "contrails",
            native_auth,
            admin_key,
            CONTRAILS_RPF_SIZE,
            CONTRAILS_RPF_SHA256,
            5,
            86,
        )
        .await?;
        let clouds = download_graphics_asset(
            &client,
            &app,
            &api_base,
            "clouds",
            native_auth,
            admin_key,
            CLOUDS_XML_SIZE,
            CLOUDS_XML_SHA256,
            86,
            90,
        )
        .await?;
        let keyframes = download_graphics_asset(
            &client,
            &app,
            &api_base,
            "cloud-keyframes",
            native_auth,
            admin_key,
            CLOUD_KEYFRAMES_XML_SIZE,
            CLOUD_KEYFRAMES_XML_SHA256,
            90,
            94,
        )
        .await?;

        emit_graphics_pack_progress(&app, "Verifying Clouds and Contrails", 96);
        validate_cloud_pack_payloads(&clouds, &keyframes, &contrails)?;
        emit_graphics_pack_progress(&app, "Installing Clouds and Contrails", 98);
        let result = install_cloud_pack_files(&app_dir, &clouds, &keyframes, &contrails)?;
        emit_graphics_pack_progress(&app, "Installed Clouds and Contrails", 100);
        Ok(result)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, api_base, native_auth, admin_key);
        Err("Clouds and Contrails installation is available in the Windows app.".to_string())
    }
}

#[tauri::command]
pub fn restore_realistic_cloud_contrail_pack() -> Result<RealisticCloudPackResult, String> {
    #[cfg(windows)]
    {
        ensure_fivem_closed()?;
        let app_dir = five_m_app_dir()?;
        restore_cloud_pack_files(&app_dir)
    }
    #[cfg(not(windows))]
    {
        Err("Clouds and Contrails rollback is available in the Windows app.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{official_setup_from_page, patch_sky_xml, validate_reshade_asset_path};

    fn sample_xml() -> String {
        let mut xml = String::from(
            "<?xml version=\"1.0\"?><timecycle_keyframe_data><cycle><region name=\"GLOBAL\">",
        );
        for tag in [
            "sky_zenith_col_r",
            "sky_zenith_col_g",
            "sky_zenith_col_b",
            "sky_zenith_transition_col_r",
            "sky_zenith_transition_col_g",
            "sky_zenith_transition_col_b",
            "sky_azimuth_east_col_r",
            "sky_azimuth_east_col_g",
            "sky_azimuth_east_col_b",
            "sky_azimuth_transition_col_r",
            "sky_azimuth_transition_col_g",
            "sky_azimuth_transition_col_b",
            "sky_azimuth_west_col_r",
            "sky_azimuth_west_col_g",
            "sky_azimuth_west_col_b",
            "sky_sun_col_r",
            "sky_sun_col_g",
            "sky_sun_col_b",
            "sky_sun_disc_col_r",
            "sky_sun_disc_col_g",
            "sky_sun_disc_col_b",
            "sky_sun_hdr",
            "sky_sun_scatter_inten",
        ] {
            xml.push_str(&format!("<{tag}>1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000</{tag}>"));
        }
        xml.push_str("</region></cycle></timecycle_keyframe_data>");
        xml
    }

    #[test]
    fn sky_variants_keep_the_existing_xml_shape_and_thirteen_slots() {
        let input = sample_xml();
        for variant in ["natural-blue", "deeper-blue", "soft-horizon"] {
            let patched = patch_sky_xml(&input, variant).unwrap();
            assert!(patched.starts_with("<?xml"));
            assert!(patched.ends_with("</timecycle_keyframe_data>"));
            assert_eq!(patched.matches("<sky_zenith_col_r>").count(), 1);
            assert_eq!(patched.matches("<sky_sun_hdr>").count(), 1);
            let hdr = patched
                .split("<sky_sun_hdr>")
                .nth(1)
                .unwrap()
                .split("</sky_sun_hdr>")
                .next()
                .unwrap();
            assert_eq!(hdr.split_whitespace().count(), 13);
            assert!(hdr.split_whitespace().all(|value| value.parse::<f64>().unwrap() < 0.36));
        }
    }

    #[test]
    fn sky_variants_refuse_incomplete_or_nonfinite_values() {
        let malformed = sample_xml().replace("1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000 1.0000", "NaN");
        assert!(patch_sky_xml(&malformed, "natural-blue").is_err());
        assert!(patch_sky_xml(&sample_xml(), "not-a-preset").is_err());
    }

    #[test]
    fn finds_the_highest_official_three_part_version() {
        let html = r#"<a href="/downloads/ReShade_Setup_6.8.0.exe">old</a><a href="/downloads/ReShade_Setup_6.9.1.exe">latest</a>"#;
        assert_eq!(
            official_setup_from_page(html).unwrap(),
            ("6.9.1".to_string(), "https://reshade.me/downloads/ReShade_Setup_6.9.1.exe".to_string())
        );
    }

    #[test]
    fn reshade_import_accepts_only_safe_asset_paths_and_extensions() {
        assert_eq!(
            validate_reshade_asset_path("Shaders/Includes/Example.fxh").unwrap(),
            "Shaders/Includes/Example.fxh"
        );
        assert_eq!(
            validate_reshade_asset_path("Textures/Cloud.dds").unwrap(),
            "Textures/Cloud.dds"
        );
        assert_eq!(
            validate_reshade_asset_path("Presets/MyLook.ini").unwrap(),
            "Presets/MyLook.ini"
        );
        assert!(validate_reshade_asset_path("../Shaders/Evil.fx").is_err());
        assert!(validate_reshade_asset_path("Shaders/../../Evil.fx").is_err());
        assert!(validate_reshade_asset_path("Shaders/payload.dll").is_err());
    }
}
