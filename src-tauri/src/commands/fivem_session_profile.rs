//! Read-only FiveM session context for Gaming Mode in AI Optimize.
//! It reads FiveM's window titles, the connection lines of the client log
//! and the file sizes in FiveM's local server-asset cache. It never
//! connects to a server, never opens the FiveM game process, never opens a
//! cached file and never changes anything.

use serde::Serialize;

#[derive(Clone, Debug, Default, Serialize)]
pub struct FiveMSessionContext {
    /// "server", "connecting", "main_menu" or "unknown".
    pub session_state: String,
    /// Server name from the game window title (whatever the owner configured).
    pub server_name: Option<String>,
    /// Identifies the connection FiveM is on (log file name plus the place
    /// and content of its "Received connectOK" line). None once FiveM starts
    /// connecting again or reports a connection error, and when the log has
    /// no such line. It changes with every new connection, says nothing
    /// about which server it is, and is used only to keep a user's own name
    /// from carrying over to another server.
    pub connection_id: Option<String>,
    /// "log", "window_title" or "".
    pub identified_by: String,
    /// FiveM's server-asset cache folder exists in the standard location.
    pub cache_found: bool,
    /// Every server joined on this PC shares this cache.
    pub cache_files: u32,
    pub cache_bytes: u64,
    /// The scan hit its entry or time limit, so the totals are a minimum.
    pub cache_scan_truncated: bool,
    /// When the totals were measured (they refresh at most once a minute).
    pub cache_scanned_at_ms: u64,
    /// Cached files that still carry a GTA asset file type. FiveM usually
    /// stores them without one, so these are often zero.
    pub cached_streaming_assets: u32,
    pub cached_streaming_asset_bytes: u64,
    pub cached_textures: u32,
    pub cached_models: u32,
    pub cached_maps: u32,
    pub cached_collision_files: u32,
    pub cached_audio_files: u32,
    /// Growth since Opti Gods first measured the cache for this FiveM game
    /// process. None when two complete scans are not available.
    pub cache_added_files: Option<u32>,
    pub cache_added_bytes: Option<u64>,
    pub cache_watch_since_ms: Option<u64>,
}

#[tauri::command]
pub async fn read_fivem_session_context() -> Result<FiveMSessionContext, String> {
    tokio::task::spawn_blocking(read_context)
        .await
        .map_err(|error| format!("FiveM session reader failed: {error}"))?
}

#[cfg(not(windows))]
fn read_context() -> Result<FiveMSessionContext, String> {
    Ok(FiveMSessionContext::default())
}

#[cfg(windows)]
fn read_context() -> Result<FiveMSessionContext, String> {
    windows_reader::read()
}

#[cfg(windows)]
mod windows_reader {
    use super::FiveMSessionContext;
    use crate::commands::gaming_mode_fivem::{
        connection_line_id, connection_marks, resolve_server_session, ConnectionPhase,
    };
    use std::collections::HashSet;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    /// Position in the client log, so each read only covers new lines.
    struct LogCursor {
        path: PathBuf,
        offset: u64,
        /// What the latest connection line says.
        phase: Option<ConnectionPhase>,
        /// File position and line id of the latest "Received connectOK" line.
        connected: Option<(u64, u64)>,
    }

    struct LogReading {
        phase: Option<ConnectionPhase>,
        connection_id: Option<String>,
    }

    #[derive(Clone, Debug, Default)]
    struct CacheScan {
        found: bool,
        files: u32,
        bytes: u64,
        truncated: bool,
        assets: u32,
        asset_bytes: u64,
        textures: u32,
        models: u32,
        maps: u32,
        collision: u32,
        audio: u32,
    }

    struct CacheBaseline {
        game_pid: u32,
        files: u32,
        bytes: u64,
        since_ms: u64,
    }

    struct CacheWatch {
        scanned: Instant,
        scanned_at_ms: u64,
        scan: CacheScan,
        baseline: Option<CacheBaseline>,
    }

    static LOG_CURSOR: Mutex<Option<LogCursor>> = Mutex::new(None);
    static CACHE_WATCH: Mutex<Option<CacheWatch>> = Mutex::new(None);

    pub fn read() -> Result<FiveMSessionContext, String> {
        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .ok_or_else(|| "Windows did not provide the current user's local app-data folder.".to_string())?;
        let app_roots = [
            local.join("FiveM").join("FiveM.app"),
            local.join("FiveM").join("FiveM Application Data"),
        ];
        let (game_pid, titles) = fivem_windows();
        let log = latest_log(&app_roots).and_then(|path| read_log(&path));
        let session = resolve_server_session(log.as_ref().and_then(|log| log.phase), &titles);
        let (cache, scanned_at_ms, added) = cache_reading(&app_roots, game_pid);

        Ok(FiveMSessionContext {
            session_state: session.state.to_string(),
            server_name: session.server_name,
            connection_id: log.and_then(|log| log.connection_id),
            identified_by: session.identified_by.to_string(),
            cache_found: cache.found,
            cache_files: cache.files,
            cache_bytes: cache.bytes,
            cache_scan_truncated: cache.truncated,
            cache_scanned_at_ms: scanned_at_ms,
            cached_streaming_assets: cache.assets,
            cached_streaming_asset_bytes: cache.asset_bytes,
            cached_textures: cache.textures,
            cached_models: cache.models,
            cached_maps: cache.maps,
            cached_collision_files: cache.collision,
            cached_audio_files: cache.audio,
            cache_added_files: added.map(|(files, _, _)| files),
            cache_added_bytes: added.map(|(_, bytes, _)| bytes),
            cache_watch_since_ms: added.map(|(_, _, since_ms)| since_ms),
        })
    }

    fn now_ms() -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_millis() as u64).unwrap_or(0)
    }

    /// FiveM's game process id and the titles of FiveM's visible windows.
    /// Uses the Windows process list and window list only: no process handle
    /// is opened and nothing is sent to the game.
    fn fivem_windows() -> (Option<u32>, Vec<String>) {
        use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
        };

        let mut game_pid: Option<u32> = None;
        let mut pids: HashSet<u32> = HashSet::new();
        for process in crate::commands::gaming_mode::native::list().unwrap_or_default() {
            let lower = process.name.to_ascii_lowercase();
            if !lower.starts_with("fivem") {
                continue;
            }
            pids.insert(process.pid);
            if lower.contains("gtaprocess") {
                game_pid = Some(game_pid.map_or(process.pid, |pid| pid.min(process.pid)));
            }
        }
        if pids.is_empty() {
            return (None, Vec::new());
        }

        unsafe extern "system" fn collect(window: HWND, data: LPARAM) -> BOOL {
            let list = &mut *(data.0 as *mut Vec<(u32, String)>);
            if IsWindowVisible(window).as_bool() {
                let mut buffer = [0u16; 512];
                let len = GetWindowTextW(window, &mut buffer);
                if len > 0 {
                    let mut pid = 0u32;
                    GetWindowThreadProcessId(window, Some(&mut pid));
                    list.push((pid, String::from_utf16_lossy(&buffer[..len as usize])));
                }
            }
            BOOL(1)
        }

        let mut found: Vec<(u32, String)> = Vec::new();
        unsafe {
            let _ = EnumWindows(Some(collect), LPARAM(&mut found as *mut _ as isize));
        }
        let titles = found
            .into_iter()
            .filter(|(pid, _)| pids.contains(pid))
            .map(|(_, title)| title)
            .collect();
        (game_pid, titles)
    }

    /// Newest FiveM client log. FiveM starts a new log on every launch, so
    /// with FiveM running this is the current session's log.
    fn latest_log(app_roots: &[PathBuf]) -> Option<PathBuf> {
        const STALE_AFTER: Duration = Duration::from_secs(12 * 60 * 60);
        let mut newest: Option<(SystemTime, PathBuf)> = None;
        for root in app_roots {
            for dir in [root.clone(), root.join("logs")] {
                let Ok(entries) = std::fs::read_dir(dir) else { continue };
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                    if !name.starts_with("citizenfx") || !name.contains(".log") {
                        continue;
                    }
                    let Ok(metadata) = entry.metadata() else { continue };
                    if !metadata.is_file() {
                        continue;
                    }
                    let Ok(modified) = metadata.modified() else { continue };
                    if newest.as_ref().map_or(true, |(at, _)| modified > *at) {
                        newest = Some((modified, entry.path()));
                    }
                }
            }
        }
        let (_, path) = newest?;
        // A folder listing can show an old time for a file that is still
        // being written, so ask the file itself.
        let modified = std::fs::metadata(&path).and_then(|metadata| metadata.modified()).ok()?;
        let age = SystemTime::now().duration_since(modified).unwrap_or(Duration::ZERO);
        (age < STALE_AFTER).then_some(path)
    }

    /// Reads the lines added to the log since the last call. The first read
    /// goes back up to 64 MiB, because a busy server writes megabytes after
    /// the connection lines. Returns what the latest connection line says and
    /// the identity of the connection, while the log shows it as the current one.
    fn read_log(path: &Path) -> Option<LogReading> {
        use std::io::{Read, Seek, SeekFrom};
        const WINDOW: u64 = 64 * 1024 * 1024;
        const CHUNK: usize = 4 * 1024 * 1024;

        let mut file = std::fs::File::open(path).ok()?;
        let length = file.metadata().ok()?.len();
        let window_start = length.saturating_sub(WINDOW);
        let mut guard = LOG_CURSOR.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut cursor = match guard.take() {
            Some(cursor) if cursor.path == path && cursor.offset <= length => cursor,
            _ => LogCursor { path: path.to_path_buf(), offset: window_start, phase: None, connected: None },
        };
        if cursor.offset < window_start {
            // Lines are being skipped, so what was read before may no longer be the latest.
            cursor.offset = window_start;
            cursor.phase = None;
            cursor.connected = None;
        }
        if file.seek(SeekFrom::Start(cursor.offset)).is_ok() {
            // `pending` holds what was read after the last complete line;
            // FiveM can be in the middle of writing the newest one.
            let mut pending: Vec<u8> = Vec::new();
            let mut pending_at = cursor.offset;
            let mut position = cursor.offset;
            let mut chunk = vec![0u8; CHUNK.min((length - position) as usize).max(1)];
            while position < length {
                let want = chunk.len().min((length - position) as usize);
                let read = match file.read(&mut chunk[..want]) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => read,
                };
                position += read as u64;
                pending.extend_from_slice(&chunk[..read]);
                match pending.iter().rposition(|byte| *byte == b'\n') {
                    Some(newline) => {
                        let lines = &pending[..=newline];
                        let marks = connection_marks(lines);
                        if let Some(at) = marks.connected_at {
                            cursor.connected = Some((pending_at + at as u64, connection_line_id(&lines[at..])));
                        }
                        if marks.phase.is_some() {
                            cursor.phase = marks.phase;
                        }
                        pending_at += newline as u64 + 1;
                        pending.drain(..=newline);
                        cursor.offset = pending_at;
                    }
                    // Megabytes without a line break are not log lines: skip them.
                    None if pending.len() >= CHUNK => {
                        pending_at += pending.len() as u64;
                        pending.clear();
                        cursor.offset = pending_at;
                    }
                    None => {}
                }
            }
        }
        let reading = LogReading {
            phase: cursor.phase,
            // Only a connection the log still shows as the current one gets an identity.
            connection_id: match (cursor.phase, cursor.connected) {
                (Some(ConnectionPhase::Connected), Some((at, line))) => path
                    .file_name()
                    .map(|name| format!("{}@{at}:{line:016x}", name.to_string_lossy())),
                _ => None,
            },
        };
        *guard = Some(cursor);
        Some(reading)
    }

    /// Cache totals, measured at most once a minute, and how much the cache
    /// grew since the first complete measurement for this FiveM game process.
    fn cache_reading(app_roots: &[PathBuf], game_pid: Option<u32>) -> (CacheScan, u64, Option<(u32, u64, u64)>) {
        const REFRESH: Duration = Duration::from_secs(60);
        let mut guard = CACHE_WATCH.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.as_ref().map_or(true, |watch| watch.scanned.elapsed() >= REFRESH) {
            let roots: Vec<PathBuf> = app_roots
                .iter()
                .flat_map(|root| {
                    let data = root.join("data");
                    [data.join("server-cache-priv"), data.join("server-cache")]
                })
                .collect();
            let scan = scan_cache(&roots);
            let mut baseline = guard.take().and_then(|watch| watch.baseline);
            if scan.found && !scan.truncated {
                if let Some(pid) = game_pid {
                    if baseline.as_ref().map_or(true, |base| base.game_pid != pid) {
                        baseline = Some(CacheBaseline { game_pid: pid, files: scan.files, bytes: scan.bytes, since_ms: now_ms() });
                    }
                }
            }
            *guard = Some(CacheWatch { scanned: Instant::now(), scanned_at_ms: now_ms(), scan, baseline });
        }
        let Some(watch) = guard.as_ref() else { return (CacheScan::default(), 0, None) };
        let added = match (&watch.baseline, game_pid) {
            (Some(base), Some(pid)) if base.game_pid == pid && watch.scan.found && !watch.scan.truncated => Some((
                watch.scan.files.saturating_sub(base.files),
                watch.scan.bytes.saturating_sub(base.bytes),
                base.since_ms,
            )),
            _ => None,
        };
        (watch.scan.clone(), watch.scanned_at_ms, added)
    }

    /// Counts files and their sizes from folder listings only. No cached file
    /// is opened, and links to other folders are not followed.
    fn scan_cache(roots: &[PathBuf]) -> CacheScan {
        const MAX_ENTRIES: u32 = 250_000;
        const MAX_TIME: Duration = Duration::from_millis(1500);
        let started = Instant::now();
        let mut scan = CacheScan::default();
        let mut pending: Vec<PathBuf> = roots.iter().filter(|root| root.is_dir()).cloned().collect();
        scan.found = !pending.is_empty();
        let mut visited = 0u32;
        while let Some(dir) = pending.pop() {
            let Ok(entries) = std::fs::read_dir(&dir) else { continue };
            for entry in entries.flatten() {
                visited += 1;
                if visited > MAX_ENTRIES || (visited % 256 == 0 && started.elapsed() >= MAX_TIME) {
                    scan.truncated = true;
                    return scan;
                }
                let Ok(kind) = entry.file_type() else { continue };
                if kind.is_dir() {
                    pending.push(entry.path());
                    continue;
                }
                if !kind.is_file() {
                    continue;
                }
                let bytes = entry.metadata().map(|metadata| metadata.len()).unwrap_or(0);
                scan.files = scan.files.saturating_add(1);
                scan.bytes = scan.bytes.saturating_add(bytes);
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                let count = match name.rsplit_once('.').map(|(_, extension)| extension) {
                    Some("ytd") => Some(&mut scan.textures),
                    Some("ydr" | "ydd" | "yft") => Some(&mut scan.models),
                    Some("ymap" | "ytyp") => Some(&mut scan.maps),
                    Some("ybn") => Some(&mut scan.collision),
                    Some("awc" | "rel") => Some(&mut scan.audio),
                    _ => None,
                };
                if let Some(count) = count {
                    *count = count.saturating_add(1);
                    scan.assets = scan.assets.saturating_add(1);
                    scan.asset_bytes = scan.asset_bytes.saturating_add(bytes);
                }
            }
        }
        scan
    }
}
