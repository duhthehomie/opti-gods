//! Graphics Pack Maker storage: FiveM's own sky files, the originals, and putting them back.
//!
//! FiveM reads its sky from `citizen\common\data\timecycle\w_<weather>.xml`. The app never writes
//! such a file from nothing. The page reads the files already on this PC, changes numbers in
//! them and hands them back; this module swaps them in and keeps what was there before.
//!
//! Layout inside the FiveM folder:
//!   .optigods-sky\pack.txt            name of the installed look
//!   .optigods-sky\originals\<file>    the file as it was before Opti Gods changed it
//!   .optigods-sky\installed\<file>    exact copy of what Opti Gods wrote
//!   .optigods-sky\pending\<file>      exact copy of what is being written (only during an install)
//!
//! A sky file is "ours" when it is byte-for-byte equal to its installed or pending copy. Any
//! other content means something else wrote it (a FiveM update, another pack). That content is
//! then the user's own file: it is saved as the original on install and left alone on restore.
//!
//! This file uses only the standard library so its tests can run on any machine.

use std::path::{Path, PathBuf};

pub const MAX_FILE_BYTES: usize = 2_000_000;
pub const MAX_FILES: usize = 40;
const STORE_DIR: &str = ".optigods-sky";
const RECORD_DIRS: [&str; 3] = ["originals", "installed", "pending"];

pub struct SkyFile {
    pub name: String,
    pub content: String,
}

#[derive(Debug, Default, PartialEq)]
pub struct SkyState {
    /// Sky files in the game folder that a look can edit.
    pub files: Vec<String>,
    pub installed_pack: Option<String>,
    /// Game files that are still exactly what Opti Gods wrote.
    pub installed_files: usize,
    /// A look was installed, but something else has replaced at least one of its files since.
    pub replaced: bool,
}

#[derive(Debug, Default, PartialEq)]
pub struct RestoreOutcome {
    pub restored: usize,
    /// Files something else had already replaced. They are not ours to change.
    pub left_alone: usize,
}

/// `w_<weather>.xml`: letters, digits and underscores only, so a name can never leave the folder.
pub fn is_sky_file_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let Some(weather) = lower.strip_prefix("w_").and_then(|rest| rest.strip_suffix(".xml")) else {
        return false;
    };
    !weather.is_empty()
        && weather.len() <= 32
        && weather.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

pub fn sky_dir(root: &Path) -> PathBuf {
    root.join("citizen").join("common").join("data").join("timecycle")
}

fn store_dir(root: &Path) -> PathBuf {
    root.join(STORE_DIR)
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = match std::fs::read_dir(dir) {
        Ok(entries) => entries
            .flatten()
            .filter(|entry| entry.path().is_file())
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| is_sky_file_name(name))
            .collect(),
        Err(_) => Vec::new(),
    };
    names.sort();
    names.truncate(MAX_FILES);
    names
}

pub fn list_sky_files(root: &Path) -> Vec<String> {
    names_in(&sky_dir(root))
}

fn same_bytes(path: &Path, bytes: &[u8]) -> bool {
    std::fs::read(path).map(|found| found == bytes).unwrap_or(false)
}

fn is_ours(root: &Path, name: &str, live: &[u8]) -> bool {
    let store = store_dir(root);
    same_bytes(&store.join("installed").join(name), live) || same_bytes(&store.join("pending").join(name), live)
}

fn read_capped(path: &Path) -> Result<Vec<u8>, String> {
    let bytes = std::fs::read(path).map_err(|error| format!("Could not read {}: {error}", path.display()))?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(format!("{} is larger than the 2 MB safety limit.", path.display()));
    }
    Ok(bytes)
}

/// What a look starts from: the saved original while our look is in place, otherwise the file itself.
fn base_bytes(root: &Path, name: &str) -> Result<Vec<u8>, String> {
    let live = read_capped(&sky_dir(root).join(name))?;
    let original = store_dir(root).join("originals").join(name);
    if is_ours(root, name, &live) && original.is_file() {
        return read_capped(&original);
    }
    Ok(live)
}

/// Every sky file as a look should see it. Looks never stack on top of each other.
pub fn read_base(root: &Path) -> Result<Vec<SkyFile>, String> {
    list_sky_files(root)
        .into_iter()
        .map(|name| {
            let content = String::from_utf8_lossy(&base_bytes(root, &name)?).into_owned();
            Ok(SkyFile { name, content })
        })
        .collect()
}

fn write_checked(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    std::fs::write(path, bytes).map_err(|error| format!("Could not write {}: {error}", path.display()))?;
    if !same_bytes(path, bytes) {
        return Err(format!("{} did not match after it was written.", path.display()));
    }
    Ok(())
}

/// Write next to the game file, swap it in, then read it back to prove it landed.
fn replace_game_file(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let name = target.file_name().and_then(|n| n.to_str()).unwrap_or("the sky file").to_string();
    let temporary = target.with_extension("optigods-new");
    std::fs::write(&temporary, bytes).map_err(|error| format!("Could not write {name}: {error}"))?;
    if let Err(error) = std::fs::rename(&temporary, target) {
        let _ = std::fs::remove_file(&temporary);
        return Err(format!("Could not replace {name}: {error}"));
    }
    if !same_bytes(target, bytes) {
        return Err(format!("{name} did not match after it was written."));
    }
    Ok(())
}

/// A look only rewrites numbers. Anything else about the file has to be unchanged.
fn check_content(name: &str, content: &str, base: &str) -> Result<(), String> {
    if content.is_empty() || content.len() > MAX_FILE_BYTES {
        return Err(format!("{name} is empty or larger than the 2 MB safety limit."));
    }
    if !content.contains("<timecycle_keyframe_data") || !content.contains("</timecycle_keyframe_data>") {
        return Err(format!("{name} is not a FiveM sky file."));
    }
    let count = |text: &str, needle: &str| text.matches(needle).count();
    if count(content, "<") != count(base, "<")
        || count(content, ">") != count(base, ">")
        || content.lines().count() != base.lines().count()
    {
        return Err(format!("{name} no longer has the same layout as the file it replaces."));
    }
    if content.contains('\0')
        || count(content, "NaN") != count(base, "NaN")
        || count(content, "Infinity") != count(base, "Infinity")
    {
        return Err(format!("{name} contains a value FiveM cannot read."));
    }
    Ok(())
}

fn install_one(root: &Path, file: &SkyFile) -> Result<(), String> {
    let store = store_dir(root);
    let target = sky_dir(root).join(&file.name);
    let live = read_capped(&target)?;
    let original = store.join("originals").join(&file.name);
    if !(is_ours(root, &file.name, &live) && original.is_file()) {
        // First install, or something else replaced the file since: what is there now is the original.
        write_checked(&original, &live).map_err(|error| format!("Could not save your original {}: {error}", file.name))?;
    }
    // The pending copy is written before the game file changes, so an install that is cut short
    // can never be mistaken for the user's own file later.
    let pending = store.join("pending").join(&file.name);
    let installed = store.join("installed").join(&file.name);
    write_checked(&pending, file.content.as_bytes())?;
    replace_game_file(&target, file.content.as_bytes())?;
    if let Some(parent) = installed.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    std::fs::rename(&pending, &installed)
        .map_err(|error| format!("Could not finish the install record for {}: {error}", file.name))
}

/// Swap edited sky files into the game folder. Either every file goes in, or the originals come back.
pub fn install(root: &Path, pack_name: &str, files: &[SkyFile]) -> Result<(), String> {
    if files.is_empty() || files.len() > MAX_FILES {
        return Err("The look has no sky files to install.".to_string());
    }
    let available = list_sky_files(root);
    // Check everything before touching anything.
    for (index, file) in files.iter().enumerate() {
        if !is_sky_file_name(&file.name) || !available.contains(&file.name) {
            return Err(format!("{} is not one of FiveM's sky files on this PC. Nothing was installed.", file.name));
        }
        if files[..index].iter().any(|earlier| earlier.name == file.name) {
            return Err(format!("{} was sent twice. Nothing was installed.", file.name));
        }
        let base = String::from_utf8_lossy(&base_bytes(root, &file.name)?).into_owned();
        check_content(&file.name, &file.content, &base).map_err(|error| format!("{error} Nothing was installed."))?;
    }
    for file in files {
        if let Err(error) = install_one(root, file) {
            return Err(match restore(root) {
                Ok(_) => format!("{error} The install was stopped and your original sky files were put back."),
                Err(restore_error) => format!("{error} The install was stopped. {restore_error}"),
            });
        }
    }
    let name: String = pack_name.trim().chars().filter(|c| !c.is_control()).take(60).collect();
    let _ = std::fs::write(store_dir(root).join("pack.txt"), if name.is_empty() { "Custom look" } else { name.as_str() });
    Ok(())
}

/// Put the saved originals back and clear the records.
pub fn restore(root: &Path) -> Result<RestoreOutcome, String> {
    let dir = sky_dir(root);
    let store = store_dir(root);
    let originals = store.join("originals");
    let mut outcome = RestoreOutcome::default();
    let mut failures: Vec<String> = Vec::new();
    for name in names_in(&originals) {
        let target = dir.join(&name);
        // A missing or changed game file was replaced by something else. It is not ours to change.
        let ours = std::fs::read(&target).map(|live| is_ours(root, &name, &live)).unwrap_or(false);
        if ours {
            match read_capped(&originals.join(&name)).and_then(|bytes| replace_game_file(&target, &bytes)) {
                Ok(()) => outcome.restored += 1,
                Err(error) => {
                    // Keep the original and its records so the user can try again.
                    failures.push(error);
                    continue;
                }
            }
        } else {
            outcome.left_alone += 1;
        }
        for folder in RECORD_DIRS {
            let _ = std::fs::remove_file(store.join(folder).join(&name));
        }
    }
    if !failures.is_empty() {
        return Err(format!(
            "{} sky files were put back, but these could not be: {}",
            outcome.restored,
            failures.join("; ")
        ));
    }
    for folder in ["installed", "pending"] {
        for name in names_in(&store.join(folder)) {
            let _ = std::fs::remove_file(store.join(folder).join(name));
        }
    }
    let _ = std::fs::remove_file(store.join("pack.txt"));
    // remove_dir only removes empty folders, so anything unexpected stays where it is.
    for folder in RECORD_DIRS {
        let _ = std::fs::remove_dir(store.join(folder));
    }
    let _ = std::fs::remove_dir(&store);
    Ok(outcome)
}

pub fn state(root: &Path) -> SkyState {
    let dir = sky_dir(root);
    let store = store_dir(root);
    let mut recorded = names_in(&store.join("installed"));
    for name in names_in(&store.join("pending")) {
        if !recorded.contains(&name) {
            recorded.push(name);
        }
    }
    let ours = recorded
        .iter()
        .filter(|name| {
            std::fs::read(dir.join(name.as_str())).map(|live| is_ours(root, name.as_str(), &live)).unwrap_or(false)
        })
        .count();
    let pack = std::fs::read_to_string(store.join("pack.txt"))
        .ok()
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty());
    SkyState {
        files: names_in(&dir),
        installed_pack: if ours > 0 { Some(pack.unwrap_or_else(|| "Custom look".to_string())) } else { None },
        installed_files: ours,
        replaced: !recorded.is_empty() && ours < recorded.len(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn sky(value: &str) -> String {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<timecycle_keyframe_data version=\"1.000000\">\n<cycle name=\"CLEAR\" regions=\"1\">\n<region name=\"GLOBAL\">\n<sky_zenith_col_r> {value} </sky_zenith_col_r>\n</region>\n</cycle>\n</timecycle_keyframe_data>\n"
        )
    }

    fn fresh_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "og-sky-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(sky_dir(&root)).unwrap();
        std::fs::write(sky_dir(&root).join("w_clear.xml"), sky("0.1")).unwrap();
        std::fs::write(sky_dir(&root).join("w_rain.xml"), sky("0.2")).unwrap();
        std::fs::write(sky_dir(&root).join("timecycle_mods_1.xml"), "<timecycle_modifier_data/>").unwrap();
        root
    }

    fn live(root: &Path, name: &str) -> String {
        std::fs::read_to_string(sky_dir(root).join(name)).unwrap()
    }

    fn look(value: &str) -> Vec<SkyFile> {
        ["w_clear.xml", "w_rain.xml"]
            .iter()
            .map(|name| SkyFile { name: name.to_string(), content: sky(value) })
            .collect()
    }

    fn base(root: &Path, name: &str) -> String {
        read_base(root).unwrap().into_iter().find(|file| file.name == name).unwrap().content
    }

    #[test]
    fn only_weather_sky_files_count() {
        for good in ["w_clear.xml", "w_extrasunny.xml", "W_CLEAR.XML", "w_snow_light2.xml"] {
            assert!(is_sky_file_name(good), "{good}");
        }
        for bad in [
            "timecycle_mods_1.xml", "w_.xml", "w_clear.xml.bak", "w_../x.xml", "..\\w_clear.xml",
            "w_a\\b.xml", "w_a/b.xml", "w_clear.optigods-new", "weather.xml", "w_clear .xml",
        ] {
            assert!(!is_sky_file_name(bad), "{bad}");
        }
        let root = fresh_root();
        assert_eq!(list_sky_files(&root), vec!["w_clear.xml".to_string(), "w_rain.xml".to_string()]);
    }

    #[test]
    fn install_then_restore_puts_the_originals_back_exactly() {
        let root = fresh_root();
        install(&root, "  Vice Sunset  ", &look("0.9")).unwrap();
        assert_eq!(live(&root, "w_clear.xml"), sky("0.9"));
        assert_eq!(live(&root, "w_rain.xml"), sky("0.9"));
        let installed = state(&root);
        assert_eq!(installed.installed_pack.as_deref(), Some("Vice Sunset"));
        assert_eq!(installed.installed_files, 2);
        assert!(!installed.replaced);
        // While a look is in place, the next look still starts from the originals.
        assert_eq!(base(&root, "w_clear.xml"), sky("0.1"));
        assert_eq!(base(&root, "w_rain.xml"), sky("0.2"));

        assert_eq!(restore(&root).unwrap(), RestoreOutcome { restored: 2, left_alone: 0 });
        assert_eq!(live(&root, "w_clear.xml"), sky("0.1"));
        assert_eq!(live(&root, "w_rain.xml"), sky("0.2"));
        assert!(!store_dir(&root).exists(), "the record folder should be gone");
        assert_eq!(state(&root).installed_pack, None);
        assert_eq!(restore(&root).unwrap(), RestoreOutcome::default());
    }

    #[test]
    fn a_second_look_does_not_stack_and_restore_still_returns_the_originals() {
        let root = fresh_root();
        install(&root, "A", &look("0.9")).unwrap();
        install(&root, "B", &look("0.7")).unwrap();
        assert_eq!(live(&root, "w_clear.xml"), sky("0.7"));
        assert_eq!(state(&root).installed_pack.as_deref(), Some("B"));
        restore(&root).unwrap();
        assert_eq!(live(&root, "w_clear.xml"), sky("0.1"));
        assert_eq!(live(&root, "w_rain.xml"), sky("0.2"));
    }

    #[test]
    fn a_file_replaced_by_something_else_becomes_the_users_file() {
        let root = fresh_root();
        install(&root, "A", &look("0.9")).unwrap();
        // A FiveM update or another pack overwrites one file.
        std::fs::write(sky_dir(&root).join("w_clear.xml"), sky("0.5")).unwrap();
        let changed = state(&root);
        assert!(changed.replaced);
        assert_eq!(changed.installed_files, 1);
        assert_eq!(base(&root, "w_clear.xml"), sky("0.5"));
        assert_eq!(base(&root, "w_rain.xml"), sky("0.2"));

        install(&root, "B", &look("0.7")).unwrap();
        assert!(!state(&root).replaced);
        restore(&root).unwrap();
        assert_eq!(live(&root, "w_clear.xml"), sky("0.5"), "the newer file is what comes back");
        assert_eq!(live(&root, "w_rain.xml"), sky("0.2"));
    }

    #[test]
    fn restore_leaves_files_it_did_not_write_alone() {
        let root = fresh_root();
        install(&root, "A", &look("0.9")).unwrap();
        std::fs::write(sky_dir(&root).join("w_clear.xml"), sky("0.5")).unwrap();
        assert_eq!(restore(&root).unwrap(), RestoreOutcome { restored: 1, left_alone: 1 });
        assert_eq!(live(&root, "w_clear.xml"), sky("0.5"));
        assert_eq!(live(&root, "w_rain.xml"), sky("0.2"));
        assert!(!store_dir(&root).exists());
    }

    #[test]
    fn bad_input_is_refused_before_anything_changes() {
        let root = fresh_root();
        let cases: Vec<Vec<SkyFile>> = vec![
            vec![],
            vec![SkyFile { name: "w_nope.xml".into(), content: sky("0.9") }],
            vec![SkyFile { name: "..\\w_clear.xml".into(), content: sky("0.9") }],
            vec![SkyFile { name: "timecycle_mods_1.xml".into(), content: sky("0.9") }],
            vec![SkyFile { name: "w_clear.xml".into(), content: sky("0.9") }, SkyFile { name: "w_clear.xml".into(), content: sky("0.8") }],
            vec![SkyFile { name: "w_clear.xml".into(), content: sky("NaN") }],
            vec![SkyFile { name: "w_clear.xml".into(), content: sky("0.9 </sky_zenith_col_r><extra>1</extra><sky_zenith_col_r> 1") }],
            vec![SkyFile { name: "w_clear.xml".into(), content: "<timecycle_modifier_data/>".into() }],
            vec![SkyFile { name: "w_clear.xml".into(), content: String::new() }],
            // The second file is bad, so the good first file must not go in either.
            vec![SkyFile { name: "w_clear.xml".into(), content: sky("0.9") }, SkyFile { name: "w_rain.xml".into(), content: sky("Infinity") }],
        ];
        for (index, files) in cases.iter().enumerate() {
            assert!(install(&root, "Bad", files).is_err(), "case {index} was accepted");
            assert_eq!(live(&root, "w_clear.xml"), sky("0.1"), "case {index} changed a game file");
            assert_eq!(live(&root, "w_rain.xml"), sky("0.2"), "case {index} changed a game file");
            assert!(!store_dir(&root).exists(), "case {index} left records behind");
        }
    }

    #[test]
    fn an_install_that_was_cut_short_never_loses_the_original() {
        // Cut short after the game file changed but before the record was finished.
        let root = fresh_root();
        install(&root, "A", &look("0.9")).unwrap();
        let store = store_dir(&root);
        std::fs::create_dir_all(store.join("pending")).unwrap();
        std::fs::write(store.join("pending").join("w_clear.xml"), sky("0.7")).unwrap();
        std::fs::write(sky_dir(&root).join("w_clear.xml"), sky("0.7")).unwrap();
        assert_eq!(base(&root, "w_clear.xml"), sky("0.1"));
        install(&root, "C", &look("0.3")).unwrap();
        restore(&root).unwrap();
        assert_eq!(live(&root, "w_clear.xml"), sky("0.1"));

        // Cut short before the game file changed.
        let root = fresh_root();
        install(&root, "A", &look("0.9")).unwrap();
        let store = store_dir(&root);
        std::fs::create_dir_all(store.join("pending")).unwrap();
        std::fs::write(store.join("pending").join("w_clear.xml"), sky("0.7")).unwrap();
        assert_eq!(base(&root, "w_clear.xml"), sky("0.1"));
        restore(&root).unwrap();
        assert_eq!(live(&root, "w_clear.xml"), sky("0.1"));
        assert!(!store_dir(&root).exists());
    }

    #[test]
    fn a_failed_install_puts_the_originals_back() {
        let root = fresh_root();
        // A folder where the temporary file must go makes the second file fail to write.
        std::fs::create_dir_all(sky_dir(&root).join("w_rain.optigods-new")).unwrap();
        let error = install(&root, "A", &look("0.9")).unwrap_err();
        assert!(error.contains("put back"), "{error}");
        assert_eq!(live(&root, "w_clear.xml"), sky("0.1"));
        assert_eq!(live(&root, "w_rain.xml"), sky("0.2"));
        assert_eq!(state(&root).installed_pack, None);
    }
}
