//! Graphics Pack Maker commands: read FiveM's sky files, install a look, take it out again.
//! The file handling lives in `fivem_sky_store`; this file finds FiveM and talks to the page.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use super::fivem_sky_store as store;

const CLOSE_FIVEM: &str = "Close FiveM first. Its sky files cannot be changed while the game is open.";

#[derive(Serialize, Deserialize)]
pub struct FivemSkyFile {
    pub name: String,
    pub content: String,
}

#[derive(Deserialize)]
pub struct FivemSkyInstallArgs {
    pub pack_name: String,
    pub files: Vec<FivemSkyFile>,
}

#[derive(Serialize, Default)]
pub struct FivemSkyStatus {
    pub fivem_found: bool,
    pub fivem_running: bool,
    /// Folder that holds the sky files.
    pub folder: String,
    /// Sky files on this PC that a look can edit.
    pub files: Vec<String>,
    /// Name of the Opti Gods look that is in the game files right now, if any.
    pub installed_pack: Option<String>,
    pub installed_files: usize,
    /// A look was installed, but something else (usually a FiveM update) replaced its files since.
    pub replaced: bool,
    pub message: String,
}

/// The FiveM folder that actually holds the sky files.
fn find_root() -> Result<PathBuf, String> {
    let local = std::env::var("LOCALAPPDATA").map_err(|_| "LOCALAPPDATA is unavailable.".to_string())?;
    let base = PathBuf::from(local).join("FiveM");
    let roots = [base.join("FiveM.app"), base.join("FiveM Application Data")];
    if let Some(root) = roots.iter().find(|root| !store::list_sky_files(root).is_empty()) {
        return Ok(root.clone());
    }
    if roots.iter().any(|root| root.is_dir()) {
        return Err("FiveM was found, but its sky files (citizen\\common\\data\\timecycle\\w_*.xml) are missing. Start FiveM once so it downloads them, then try again.".to_string());
    }
    Err("FiveM was not found on this PC. Install FiveM and launch it once, then try again.".to_string())
}

fn fivem_running() -> Result<bool, String> {
    super::fivem_reshade::fivem_running()
}

fn status_with(message: String) -> FivemSkyStatus {
    let fivem_running = fivem_running().unwrap_or(false);
    let root = match find_root() {
        Ok(root) => root,
        Err(error) => {
            return FivemSkyStatus {
                fivem_running,
                message: if message.is_empty() { error } else { message },
                ..Default::default()
            };
        }
    };
    let state = store::state(&root);
    FivemSkyStatus {
        fivem_found: true,
        fivem_running,
        folder: store::sky_dir(&root).display().to_string(),
        files: state.files,
        installed_pack: state.installed_pack,
        installed_files: state.installed_files,
        replaced: state.replaced,
        message,
    }
}

#[tauri::command]
pub fn fivem_sky_status() -> FivemSkyStatus {
    status_with(String::new())
}

/// The sky files a look should start from. Reading changes nothing.
#[tauri::command]
pub fn fivem_sky_read_base() -> Result<Vec<FivemSkyFile>, String> {
    let root = find_root()?;
    Ok(store::read_base(&root)?
        .into_iter()
        .map(|file| FivemSkyFile { name: file.name, content: file.content })
        .collect())
}

#[tauri::command]
pub fn fivem_sky_install(args: FivemSkyInstallArgs) -> Result<FivemSkyStatus, String> {
    if fivem_running()? {
        return Err(CLOSE_FIVEM.to_string());
    }
    let root = find_root()?;
    let files: Vec<store::SkyFile> = args
        .files
        .into_iter()
        .map(|file| store::SkyFile { name: file.name, content: file.content })
        .collect();
    store::install(&root, &args.pack_name, &files)?;
    Ok(status_with(format!(
        "Installed in {} weather files. Your originals are saved and can be put back at any time.",
        files.len()
    )))
}

#[tauri::command]
pub fn fivem_sky_restore() -> Result<FivemSkyStatus, String> {
    if fivem_running()? {
        return Err(CLOSE_FIVEM.to_string());
    }
    let root = find_root()?;
    let outcome = store::restore(&root)?;
    let message = match (outcome.restored, outcome.left_alone) {
        (0, 0) => return Err("No Opti Gods look is installed, so there is nothing to take out.".to_string()),
        (0, replaced) => format!(
            "Nothing needed putting back: all {replaced} sky files had already been replaced by something else (usually a FiveM update)."
        ),
        (restored, 0) => format!("Your original sky files are back ({restored} files)."),
        (restored, replaced) => format!(
            "Your original sky files are back ({restored} files). {replaced} had already been replaced by something else (usually a FiveM update) and were left as they are."
        ),
    };
    Ok(status_with(message))
}
