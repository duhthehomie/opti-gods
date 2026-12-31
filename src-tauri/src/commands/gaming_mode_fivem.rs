// FiveM part of Gaming Mode: the logic that needs no Windows call, kept apart
// so it can be tested on any machine. gaming_mode.rs feeds it raw Windows data.
//
// While FiveM's game process runs, Gaming Mode:
//   * measures what is limiting frames (full RAM, one game thread, other
//     programs using the processor, the graphics card),
//   * moves idle background apps out of RAM when free RAM runs low,
//   * on processors with fast and efficiency cores, keeps slowed background
//     apps on the efficiency cores.
// Nothing here opens or changes the game process itself, and no frame rate is
// ever promised: the panel shows only what Windows reports.

use std::collections::{HashMap, VecDeque};

pub const MIB: u64 = 1024 * 1024;
pub const GIB: u64 = 1024 * MIB;
/// Readings kept for the averages shown in the panel (one every 2 s).
pub const WINDOW: usize = 5;
/// Readings needed before a verdict is shown.
pub const MIN_SAMPLES: u32 = 3;
/// Background apps smaller than this are not worth moving out of RAM.
pub const RELIEF_MIN_PROCESS: u64 = 64 * MIB;

/// What the latest connection line in FiveM's client log says.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ConnectionPhase {
    /// FiveM started connecting to a server (handshake lines).
    Connecting,
    /// The server confirmed the connection ("Received connectOK").
    Connected,
    /// FiveM reported a connection error.
    Failed,
}

/// Connection lines found in a piece of the client log.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ConnectionMarks {
    /// Start of the last "Received connectOK" line, as a byte position in the piece.
    pub connected_at: Option<usize>,
    /// What the last connection line in the piece says.
    pub phase: Option<ConnectionPhase>,
}

/// FiveM writes these progress messages only while it sets up a new
/// connection. Download and mount progress is left out on purpose: a server
/// that restarts a resource writes those in the middle of a session.
const HANDSHAKE_PROGRESS: [&[u8]; 4] = [
    b"requesting server ",
    b"handshaking with server",
    b"fetching info from server",
    b"connecting to server",
];

fn find_ignore_case(line: &[u8], needle: &[u8]) -> Option<usize> {
    line.windows(needle.len()).position(|window| window.eq_ignore_ascii_case(needle))
}

/// Reads the connection lines FiveM's own code writes to the client log:
/// "OnConnectionProgress: <handshake step>" when a connection starts,
/// "Received connectOK" when the server confirms it and "OnConnectionError:"
/// when it fails. FiveM never writes the server's address or the moment a
/// player leaves, so the place of the connectOK line is what tells one
/// connection from the next.
pub fn connection_marks(log: &[u8]) -> ConnectionMarks {
    let mut marks = ConnectionMarks::default();
    let mut start = 0usize;
    for line in log.split_inclusive(|byte| *byte == b'\n') {
        // Every kind of connection line contains this word; most lines do not.
        if find_ignore_case(line, b"connect").is_none() {
            start += line.len();
            continue;
        }
        if find_ignore_case(line, b"received connectok").is_some() {
            marks.connected_at = Some(start);
            marks.phase = Some(ConnectionPhase::Connected);
        } else if find_ignore_case(line, b"onconnectionerror:").is_some() {
            marks.phase = Some(ConnectionPhase::Failed);
        } else if let Some(at) = find_ignore_case(line, b"onconnectionprogress:") {
            let message = &line[at..];
            if HANDSHAKE_PROGRESS.iter().any(|step| find_ignore_case(message, step).is_some()) {
                marks.phase = Some(ConnectionPhase::Connecting);
            }
        }
        start += line.len();
    }
    marks
}

/// Number that tells two connectOK lines apart even when they sit at the same
/// place in two logs: the line carries FiveM's own clock and the server's
/// slot numbers. `from_line_start` may run past the end of the line.
pub fn connection_line_id(from_line_start: &[u8]) -> u64 {
    let line = from_line_start.split(|byte| *byte == b'\n' || *byte == b'\r').next().unwrap_or(&[]);
    // FNV-1a.
    line.iter().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| (hash ^ u64::from(*byte)).wrapping_mul(0x0000_0100_0000_01b3))
}

/// FiveM names its game window "FiveM® by Cfx.re" in the main menu.
pub fn is_fivem_window_title(title: &str) -> bool {
    title.trim_start().get(..5).map_or(false, |word| word.eq_ignore_ascii_case("fivem"))
}

/// Server name from FiveM's game window title, "FiveM® by Cfx.re - <name>".
/// The name is whatever the server owner configured, so it can be a default
/// such as "default FXServer". None while the title shows no server.
pub fn server_name_from_window_title(title: &str) -> Option<String> {
    if !is_fivem_window_title(title) {
        return None;
    }
    let chars: Vec<char> = title.trim().chars().collect();
    for index in 1..chars.len().saturating_sub(1) {
        if matches!(chars[index], '-' | '\u{2013}')
            && chars[index - 1].is_whitespace()
            && chars[index + 1].is_whitespace()
        {
            let name: String = chars[index + 1..].iter().filter(|ch| !ch.is_control()).take(120).collect();
            let name = name.trim();
            return (!name.is_empty()).then(|| name.to_string());
        }
    }
    None
}

#[derive(Clone, Debug, PartialEq)]
pub struct ServerSession {
    /// "server", "connecting", "main_menu" or "unknown".
    pub state: &'static str,
    /// Name from the game window title.
    pub server_name: Option<String>,
    /// "log", "window_title" or "".
    pub identified_by: &'static str,
}

/// Where FiveM is right now. The client log decides when it has connection
/// lines, because FiveM keeps the last server's name in its window title
/// after that connection ended. The title decides only when the log says
/// nothing. `window_titles`: visible windows owned by FiveM processes.
pub fn resolve_server_session(phase: Option<ConnectionPhase>, window_titles: &[String]) -> ServerSession {
    let name = window_titles.iter().find_map(|title| server_name_from_window_title(title));
    match (phase, name) {
        (Some(ConnectionPhase::Connected), name) => ServerSession { state: "server", server_name: name, identified_by: "log" },
        // The title can still show the server FiveM was on before.
        (Some(ConnectionPhase::Connecting), _) => ServerSession { state: "connecting", server_name: None, identified_by: "log" },
        (Some(ConnectionPhase::Failed), _) => ServerSession { state: "main_menu", server_name: None, identified_by: "log" },
        (None, Some(name)) => ServerSession { state: "server", server_name: Some(name), identified_by: "window_title" },
        (None, None) if window_titles.iter().any(|title| is_fivem_window_title(title)) => {
            ServerSession { state: "main_menu", server_name: None, identified_by: "window_title" }
        }
        (None, None) => ServerSession { state: "unknown", server_name: None, identified_by: "" },
    }
}

const PAGING_FAULTS_PER_SEC: f32 = 30.0;
const THREAD_AT_LIMIT_PCT: f32 = 85.0;
const GPU_AT_LIMIT_PCT: f32 = 95.0;
const GPU_HAS_ROOM_PCT: f32 = 90.0;

/// Average of the last few readings.
#[derive(Clone, Debug)]
pub struct Rolling(VecDeque<f32>);

impl Rolling {
    pub const fn new() -> Self { Self(VecDeque::new()) }
    pub fn push(&mut self, value: f32) {
        if self.0.len() >= WINDOW { self.0.pop_front(); }
        self.0.push_back(value);
    }
    pub fn average(&self) -> Option<f32> {
        if self.0.is_empty() { None } else { Some(self.0.iter().sum::<f32>() / self.0.len() as f32) }
    }
    pub fn len(&self) -> usize { self.0.len() }
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    let slice = bytes.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn u64_at(bytes: &[u8], at: usize) -> Option<u64> {
    let slice = bytes.get(at..at.checked_add(8)?)?;
    let mut value = [0u8; 8];
    value.copy_from_slice(slice);
    Some(u64::from_le_bytes(value))
}

// ─── Processor layout ─────────────────────────────────────────────────────────

/// One logical processor, as Windows reports it (GetSystemCpuSetInformation).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CpuSet {
    pub id: u32,
    pub group: u16,
    /// The same for every hardware thread of one core (within its group).
    pub core_index: u8,
    /// Higher class = faster core.
    pub efficiency_class: u8,
    /// Reserved by Windows for another program.
    pub allocated: bool,
}

/// Reads the list Windows returns. Each entry carries its own size, so a
/// future Windows adding fields does not break this; a cut-off list ends the walk.
pub fn parse_cpu_sets(bytes: &[u8]) -> Vec<CpuSet> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while let (Some(size), Some(kind)) = (u32_at(bytes, at), u32_at(bytes, at + 4)) {
        let size = size as usize;
        if size < 20 || at + size > bytes.len() { break; }
        if kind == 0 {
            if let Some(id) = u32_at(bytes, at + 8) {
                out.push(CpuSet {
                    id,
                    group: u16::from_le_bytes([bytes[at + 12], bytes[at + 13]]),
                    core_index: bytes[at + 15],
                    efficiency_class: bytes[at + 18],
                    allocated: bytes[at + 19] & 0b10 != 0,
                });
            }
        }
        at += size;
    }
    out
}

#[derive(Clone, Debug, PartialEq)]
pub struct CoreLayout {
    pub fast_threads: u32,
    pub efficiency_threads: u32,
    /// Windows ids of the efficiency cores.
    pub efficiency_ids: Vec<u32>,
}

/// The efficiency cores of a processor that has both fast and efficiency cores
/// (Intel 12th gen and newer). None when every core is the same kind, when
/// there are fewer than four efficiency threads to work with, or on PCs with
/// more than one processor group.
pub fn efficiency_layout(sets: &[CpuSet]) -> Option<CoreLayout> {
    let fastest = sets.iter().map(|set| set.efficiency_class).max()?;
    if sets.iter().any(|set| set.group != sets[0].group) { return None; }
    let efficiency_ids: Vec<u32> = sets.iter()
        .filter(|set| set.efficiency_class < fastest && !set.allocated)
        .map(|set| set.id)
        .collect();
    let fast_threads = sets.iter().filter(|set| set.efficiency_class == fastest).count() as u32;
    if efficiency_ids.len() < 4 || fast_threads == 0 { return None; }
    Some(CoreLayout { fast_threads, efficiency_threads: efficiency_ids.len() as u32, efficiency_ids })
}

/// Cores and threads of this processor by kind, counted from what Windows
/// reports. No model list and no fixed pattern: an i7-14700F reads as 8 fast
/// cores (16 threads) plus 12 efficiency cores, a Ryzen 5 3500 as 6 cores.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CpuTopology {
    pub performance_cores: u32,
    pub performance_threads: u32,
    /// 0 when every core is the same kind.
    pub efficiency_cores: u32,
    pub efficiency_threads: u32,
    pub groups: u32,
}

/// None when Windows returned no processors. The fastest class counts as
/// performance cores; every slower class counts as efficiency cores.
pub fn cpu_topology(sets: &[CpuSet]) -> Option<CpuTopology> {
    let fastest = sets.iter().map(|set| set.efficiency_class).max()?;
    let mut fast_cores = std::collections::BTreeSet::new();
    let mut slow_cores = std::collections::BTreeSet::new();
    let mut groups = std::collections::BTreeSet::new();
    let (mut performance_threads, mut efficiency_threads) = (0u32, 0u32);
    for set in sets {
        groups.insert(set.group);
        if set.efficiency_class == fastest {
            performance_threads += 1;
            fast_cores.insert((set.group, set.core_index));
        } else {
            efficiency_threads += 1;
            slow_cores.insert((set.group, set.core_index));
        }
    }
    Some(CpuTopology {
        performance_cores: fast_cores.len() as u32,
        performance_threads,
        efficiency_cores: slow_cores.len() as u32,
        efficiency_threads,
        groups: groups.len() as u32,
    })
}

// ─── Process snapshot ─────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProcessSample {
    pub pid: u32,
    /// RAM the process holds right now, in bytes.
    pub working_set: u64,
    /// Times the process had to read memory back from the drive.
    pub hard_faults: u32,
    /// Processor time used so far (100 ns units).
    pub cpu_time: u64,
    /// (thread id, processor time so far); only for the processes asked for.
    pub threads: Vec<(u32, u64)>,
}

/// Reads the process list Windows returns for
/// NtQuerySystemInformation(SystemProcessInformation), 64-bit layout. Every
/// read is checked against the buffer; a malformed buffer ends the walk.
pub fn parse_process_snapshot(bytes: &[u8], wants_threads: impl Fn(u32) -> bool) -> Vec<ProcessSample> {
    const ENTRY: usize = 256;
    const THREAD: usize = 80;
    let mut out = Vec::new();
    let mut at = 0usize;
    loop {
        if at.checked_add(ENTRY).map_or(true, |end| end > bytes.len()) { break; }
        let (Some(next), Some(thread_count), Some(hard_faults), Some(user), Some(kernel), Some(pid), Some(working_set)) = (
            u32_at(bytes, at), u32_at(bytes, at + 4), u32_at(bytes, at + 16), u64_at(bytes, at + 40),
            u64_at(bytes, at + 48), u64_at(bytes, at + 80), u64_at(bytes, at + 144),
        ) else { break };
        let pid = pid as u32;
        let mut threads = Vec::new();
        if wants_threads(pid) {
            for index in 0..(thread_count as usize).min(65_536) {
                let base = at + ENTRY + index * THREAD;
                let (Some(kernel), Some(user), Some(tid)) = (u64_at(bytes, base), u64_at(bytes, base + 8), u64_at(bytes, base + 48)) else { break };
                if base + THREAD > bytes.len() { break; }
                threads.push((tid as u32, kernel.saturating_add(user)));
            }
        }
        out.push(ProcessSample { pid, working_set, hard_faults, cpu_time: kernel.saturating_add(user), threads });
        let next = next as usize;
        if next < ENTRY { break; }
        at += next;
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ThreadUsage {
    /// Busiest thread, percent of one processor core.
    pub busiest_pct: f32,
    /// All threads together, in processor cores.
    pub cores: f32,
}

/// Work done by each thread between two snapshots. Threads without an earlier
/// reading (just created) are left out.
pub fn thread_usage(previous: &HashMap<u32, u64>, current: &[(u32, u64)], seconds: f64) -> Option<ThreadUsage> {
    if seconds <= 0.0 || previous.is_empty() { return None; }
    let mut busiest = 0.0f64;
    let mut total = 0.0f64;
    let mut measured = 0;
    for (tid, time) in current {
        let Some(before) = previous.get(tid) else { continue };
        let share = time.saturating_sub(*before) as f64 / 10_000_000.0 / seconds;
        busiest = busiest.max(share);
        total += share;
        measured += 1;
    }
    if measured == 0 { return None; }
    Some(ThreadUsage { busiest_pct: (busiest * 100.0).min(100.0) as f32, cores: total as f32 })
}

// ─── Other programs ───────────────────────────────────────────────────────────

/// True for FiveM's own programs (its launcher, in-game browser and helpers).
/// They belong to the game, so they are not counted as "other programs".
pub fn is_fivem_program(name: &str) -> bool {
    name.get(..5).is_some_and(|start| start.eq_ignore_ascii_case("fivem"))
}

/// Processor use per program over the last few readings, so the list of the
/// busiest programs covers the same seconds as the "other programs" total.
pub struct ProgramWindow(VecDeque<HashMap<String, (String, f32)>>);

impl ProgramWindow {
    pub const fn new() -> Self { Self(VecDeque::new()) }

    /// One reading: (program name, processor cores) for each process.
    /// Processes of the same program are added together.
    pub fn push(&mut self, processes: &[(&str, f64)]) {
        let mut reading: HashMap<String, (String, f32)> = HashMap::new();
        for (name, cores) in processes {
            if name.is_empty() { continue; }
            let entry = reading.entry(name.to_ascii_lowercase()).or_insert_with(|| ((*name).to_string(), 0.0));
            entry.1 += *cores as f32;
        }
        if self.0.len() >= WINDOW { self.0.pop_front(); }
        self.0.push_back(reading);
    }

    /// The busiest programs first, averaged over the readings kept. Programs
    /// under a twentieth of a core are left out.
    pub fn top(&self, limit: usize) -> Vec<(String, f32)> {
        if self.0.is_empty() { return Vec::new(); }
        let mut totals: HashMap<&str, (&str, f32)> = HashMap::new();
        for reading in &self.0 {
            for (key, (name, cores)) in reading {
                totals.entry(key.as_str()).or_insert((name.as_str(), 0.0)).1 += *cores;
            }
        }
        let readings = self.0.len() as f32;
        let mut list: Vec<(String, f32)> = totals.into_values()
            .map(|(name, cores)| (name.to_string(), cores / readings))
            .filter(|(_, cores)| *cores >= 0.05)
            .collect();
        list.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.0.cmp(&b.0)));
        list.truncate(limit);
        list
    }
}

/// "chrome.exe (2.1), Discord.exe (0.6)": each program with the processor cores it uses.
pub fn program_list(programs: &[(String, f32)]) -> String {
    programs.iter().map(|(name, cores)| format!("{name} ({cores:.1})")).collect::<Vec<_>>().join(", ")
}

// ─── RAM relief ───────────────────────────────────────────────────────────────

/// Free RAM below which idle background apps are moved out of RAM: one eighth
/// of the PC's RAM, never under 2 GB or over 4 GB.
pub fn relief_threshold(total: u64) -> u64 {
    (total / 8).clamp(2 * GIB, 4 * GIB)
}

/// 30 s between runs; two minutes after a run that found almost nothing to move.
pub fn relief_due(available: u64, total: u64, seconds_since_last: Option<u64>, last_moved: u64) -> bool {
    let wait = if last_moved < 50 * MIB { 120 } else { 30 };
    total > 0 && available < relief_threshold(total) && seconds_since_last.map_or(true, |seconds| seconds >= wait)
}

// ─── Verdict ──────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Default)]
pub struct Reading {
    pub samples: u32,
    pub ram_total: u64,
    pub ram_available: u64,
    pub game_ram: u64,
    pub busiest_thread_pct: Option<f32>,
    pub hard_faults_per_sec: Option<f32>,
    pub other_cores: Option<f32>,
    /// Programs using the most processor time besides the game, with the cores each uses.
    pub other_top: String,
    pub logical_processors: u32,
    pub gpu_load_pct: Option<f32>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Verdict {
    /// "measuring", "good", "ram_tight", "ram_paging" or "cpu_busy".
    pub health: &'static str,
    pub headline: String,
    pub detail: String,
    /// What is at its limit right now (graphics card or one game thread).
    pub limit: String,
}

fn gb(bytes: u64) -> String { format!("{:.1}", bytes as f64 / GIB as f64) }

/// Other programs count as "using the processor" from a quarter of its
/// threads, and never under one and a half cores.
fn other_programs_busy(cores: f32, logical_processors: u32) -> bool {
    cores >= (logical_processors as f32 * 0.25).max(1.5)
}

pub fn verdict(reading: &Reading) -> Verdict {
    if reading.samples < MIN_SAMPLES {
        return Verdict {
            health: "measuring",
            headline: "Measuring FiveM".into(),
            detail: "Needs about 10 seconds with the game running.".into(),
            limit: String::new(),
        };
    }
    if reading.ram_total == 0 {
        return Verdict {
            health: "measuring",
            headline: "Measuring FiveM".into(),
            detail: "Windows has not reported free RAM yet.".into(),
            limit: String::new(),
        };
    }
    let free = gb(reading.ram_available);
    let total = format!("{:.0}", reading.ram_total as f64 / GIB as f64);
    let threshold = relief_threshold(reading.ram_total);
    let faults = reading.hard_faults_per_sec.unwrap_or(0.0);
    let (health, headline, detail) = if reading.ram_available < threshold && faults >= PAGING_FAULTS_PER_SEC {
        (
            "ram_paging",
            "RAM is full: FiveM is reading memory back from the drive".to_string(),
            format!("About {faults:.0} times a second, with {free} GB of {total} GB free. This causes stutter. Close browser tabs or other apps to give the game room."),
        )
    } else if (reading.ram_available as f64) < threshold as f64 * 0.6 {
        (
            "ram_tight",
            format!("RAM is nearly full: {free} GB of {total} GB free"),
            format!("FiveM is holding {} GB. Close browser tabs or other apps to give the game room.", gb(reading.game_ram)),
        )
    } else if reading.other_cores.is_some_and(|cores| other_programs_busy(cores, reading.logical_processors)) {
        let top = if reading.other_top.is_empty() { String::new() } else { format!(", mostly {}", reading.other_top) };
        (
            "cpu_busy",
            "Other programs are using the processor".to_string(),
            format!("{:.1} of {} processor threads are busy with other programs{top}.", reading.other_cores.unwrap_or(0.0), reading.logical_processors),
        )
    } else {
        let others = reading.other_cores
            .map(|cores| format!(" and other programs are using {cores:.1} of {} processor threads", reading.logical_processors))
            .unwrap_or_default();
        (
            "good",
            "Good: nothing on this PC is holding FiveM back".to_string(),
            format!("{free} GB of RAM free{others}."),
        )
    };

    let limit = match (reading.busiest_thread_pct, reading.gpu_load_pct) {
        (_, Some(gpu)) if gpu >= GPU_AT_LIMIT_PCT => format!(
            "At its limit right now: the graphics card ({gpu:.0}% used). Graphics settings and resolution decide the frame rate."
        ),
        (Some(thread), Some(gpu)) if thread >= THREAD_AT_LIMIT_PCT && gpu < GPU_HAS_ROOM_PCT => format!(
            "At its limit right now: one game thread ({thread:.0}% of a processor core) while the graphics card is at {gpu:.0}%. Typical in crowded areas and on servers with many scripts{}.",
            if health == "good" { "; background apps and RAM are not the cause" } else { "" }
        ),
        (Some(thread), None) if thread >= THREAD_AT_LIMIT_PCT => format!(
            "One game thread is at {thread:.0}% of a processor core. Graphics card load cannot be read on this PC, so the limit cannot be confirmed."
        ),
        (Some(thread), Some(gpu)) => format!(
            "Neither the graphics card ({gpu:.0}%) nor the busiest game thread ({thread:.0}% of a core) is at its limit. If the frame rate sits at a fixed number, a frame cap or VSync is holding it there."
        ),
        (Some(thread), None) => format!(
            "The busiest game thread is at {thread:.0}% of a processor core. Graphics card load cannot be read on this PC."
        ),
        (None, _) => String::new(),
    };
    Verdict { health, headline, detail, limit }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cpu_set_bytes(sets: &[(u32, u16, u8, u8)]) -> Vec<u8> {
        let mut out = Vec::new();
        for (id, group, class, flags) in sets {
            let mut entry = vec![0u8; 32];
            entry[0..4].copy_from_slice(&32u32.to_le_bytes());
            entry[8..12].copy_from_slice(&id.to_le_bytes());
            entry[12..14].copy_from_slice(&group.to_le_bytes());
            entry[18] = *class;
            entry[19] = *flags;
            out.extend(entry);
        }
        out
    }

    fn processor(fast: u32, efficiency: u32) -> Vec<(u32, u16, u8, u8)> {
        (0..fast).map(|i| (256 + i, 0, 1, 0)).chain((0..efficiency).map(|i| (256 + fast + i, 0, 0, 0))).collect()
    }

    #[test]
    fn finds_efficiency_cores_only_on_hybrid_processors() {
        // i5-13600KF: 6 fast cores with two threads each, 8 efficiency cores.
        let layout = efficiency_layout(&parse_cpu_sets(&cpu_set_bytes(&processor(12, 8)))).unwrap();
        assert_eq!((layout.fast_threads, layout.efficiency_threads), (12, 8));
        assert_eq!(layout.efficiency_ids, (268..276).collect::<Vec<u32>>());
        // i5-14400F: 12 fast threads, 4 efficiency cores.
        assert_eq!(efficiency_layout(&parse_cpu_sets(&cpu_set_bytes(&processor(12, 4)))).unwrap().efficiency_threads, 4);
        // Ryzen 5 3500: every core is the same kind.
        let same: Vec<_> = (0..6).map(|i| (256 + i, 0, 0, 0)).collect();
        assert_eq!(efficiency_layout(&parse_cpu_sets(&cpu_set_bytes(&same))), None);
        // Too few efficiency threads to move background apps onto.
        assert_eq!(efficiency_layout(&parse_cpu_sets(&cpu_set_bytes(&processor(8, 2)))), None);
        // More than one processor group: left alone.
        let mut groups = processor(12, 8);
        groups[19].1 = 1;
        assert_eq!(efficiency_layout(&parse_cpu_sets(&cpu_set_bytes(&groups))), None);
        // Cores Windows reserved for another program are not used.
        let mut reserved = processor(12, 8);
        reserved[12].3 = 0b10;
        assert_eq!(efficiency_layout(&parse_cpu_sets(&cpu_set_bytes(&reserved))).unwrap().efficiency_threads, 7);
    }

    #[test]
    fn cpu_set_list_survives_bigger_entries_and_cut_off_data() {
        let mut bytes = cpu_set_bytes(&processor(2, 4));
        // A newer Windows with 40-byte entries.
        let mut wide = vec![0u8; 40];
        wide[0..4].copy_from_slice(&40u32.to_le_bytes());
        wide[8..12].copy_from_slice(&999u32.to_le_bytes());
        bytes.extend(wide);
        assert_eq!(parse_cpu_sets(&bytes).len(), 7);
        assert_eq!(parse_cpu_sets(&bytes).last().unwrap().id, 999);
        assert_eq!(parse_cpu_sets(&bytes[..bytes.len() - 5]).len(), 6);
        assert_eq!(parse_cpu_sets(&bytes[..10]).len(), 0);
        assert!(parse_cpu_sets(&[0u8; 64]).is_empty());
    }

    /// Windows numbers logical processors in order and gives every thread of
    /// one core the index of that core's first thread.
    fn layout_bytes(fast_cores: u32, threads_per_fast_core: u32, efficiency_cores: u32) -> Vec<u8> {
        let mut out = Vec::new();
        let mut logical = 0u32;
        let mut push = |core_first: u32, class: u8, logical: u32| {
            let mut entry = vec![0u8; 32];
            entry[0..4].copy_from_slice(&32u32.to_le_bytes());
            entry[8..12].copy_from_slice(&(256 + logical).to_le_bytes());
            entry[14] = logical as u8;
            entry[15] = core_first as u8;
            entry[18] = class;
            out.extend(entry);
        };
        for _ in 0..fast_cores {
            let first = logical;
            for _ in 0..threads_per_fast_core { push(first, 1, logical); logical += 1; }
        }
        for _ in 0..efficiency_cores { push(logical, 0, logical); logical += 1; }
        out
    }

    #[test]
    fn counts_cores_and_threads_by_kind_from_windows() {
        // i7-14700F: 8 fast cores with two threads each, 12 efficiency cores, 28 threads.
        let i7 = cpu_topology(&parse_cpu_sets(&layout_bytes(8, 2, 12))).unwrap();
        assert_eq!(i7, CpuTopology { performance_cores: 8, performance_threads: 16, efficiency_cores: 12, efficiency_threads: 12, groups: 1 });
        assert_eq!(i7.performance_threads + i7.efficiency_threads, 28);
        // i5-14400F: 6 fast cores (12 threads), 4 efficiency cores, 16 threads.
        let i5 = cpu_topology(&parse_cpu_sets(&layout_bytes(6, 2, 4))).unwrap();
        assert_eq!((i5.performance_cores, i5.performance_threads, i5.efficiency_cores, i5.efficiency_threads), (6, 12, 4, 4));
        // Ryzen 5 3500: 6 cores, one thread each. Every core is the same kind,
        // so Windows reports one class and nothing counts as an efficiency core.
        let mut same = layout_bytes(6, 1, 0);
        for entry in same.chunks_mut(32) { entry[18] = 0; }
        let r3500 = cpu_topology(&parse_cpu_sets(&same)).unwrap();
        assert_eq!((r3500.performance_cores, r3500.performance_threads, r3500.efficiency_cores, r3500.efficiency_threads), (6, 6, 0, 0));
        // Ryzen 5 5600: 6 cores with two threads each.
        let mut smt = layout_bytes(6, 2, 0);
        for entry in smt.chunks_mut(32) { entry[18] = 0; }
        let r5600 = cpu_topology(&parse_cpu_sets(&smt)).unwrap();
        assert_eq!((r5600.performance_cores, r5600.performance_threads, r5600.efficiency_cores), (6, 12, 0));
        // The same core index in another processor group is a different core.
        let mut two_groups = layout_bytes(2, 2, 0);
        two_groups.extend(layout_bytes(2, 2, 0));
        for entry in two_groups.chunks_mut(32).skip(4) { entry[12] = 1; }
        let grouped = cpu_topology(&parse_cpu_sets(&two_groups)).unwrap();
        assert_eq!((grouped.performance_cores, grouped.performance_threads, grouped.groups), (4, 8, 2));
        // Nothing from Windows: no layout is made up.
        assert_eq!(cpu_topology(&[]), None);
    }

    fn process_bytes(pid: u64, working_set: u64, hard_faults: u32, cpu: (u64, u64), threads: &[(u64, u64, u64)], last: bool) -> Vec<u8> {
        let size = 256 + threads.len() * 80;
        let mut entry = vec![0u8; size];
        entry[0..4].copy_from_slice(&(if last { 0u32 } else { size as u32 }).to_le_bytes());
        entry[4..8].copy_from_slice(&(threads.len() as u32).to_le_bytes());
        entry[16..20].copy_from_slice(&hard_faults.to_le_bytes());
        entry[40..48].copy_from_slice(&cpu.0.to_le_bytes());
        entry[48..56].copy_from_slice(&cpu.1.to_le_bytes());
        entry[80..88].copy_from_slice(&pid.to_le_bytes());
        entry[144..152].copy_from_slice(&working_set.to_le_bytes());
        for (index, (tid, kernel, user)) in threads.iter().enumerate() {
            let base = 256 + index * 80;
            entry[base..base + 8].copy_from_slice(&kernel.to_le_bytes());
            entry[base + 8..base + 16].copy_from_slice(&user.to_le_bytes());
            entry[base + 48..base + 56].copy_from_slice(&tid.to_le_bytes());
        }
        entry
    }

    #[test]
    fn reads_processes_and_only_the_wanted_threads() {
        let mut bytes = process_bytes(0, 8192, 0, (0, 900), &[(0, 900, 0)], false);
        bytes.extend(process_bytes(4321, 9 * GIB, 77, (500, 250), &[(11, 100, 50), (12, 400, 200)], false));
        bytes.extend(process_bytes(5000, 300 * MIB, 3, (10, 20), &[(21, 10, 20)], true));
        let all = parse_process_snapshot(&bytes, |pid| pid == 4321);
        assert_eq!(all.len(), 3);
        assert_eq!(all[1], ProcessSample { pid: 4321, working_set: 9 * GIB, hard_faults: 77, cpu_time: 750, threads: vec![(11, 150), (12, 600)] });
        assert!(all[0].threads.is_empty() && all[2].threads.is_empty());
        assert_eq!(all[2].working_set, 300 * MIB);
    }

    #[test]
    fn malformed_process_list_never_reads_outside_the_buffer() {
        let good = process_bytes(1, 1, 1, (1, 1), &[(1, 1, 1)], false);
        // Next entry points past the end.
        let mut beyond = good.clone();
        beyond[0..4].copy_from_slice(&9_999_999u32.to_le_bytes());
        assert_eq!(parse_process_snapshot(&beyond, |_| true).len(), 1);
        // Next entry offset smaller than one entry (would loop).
        let mut tiny = good.clone();
        tiny[0..4].copy_from_slice(&8u32.to_le_bytes());
        tiny.extend(good.clone());
        assert_eq!(parse_process_snapshot(&tiny, |_| true).len(), 1);
        // Claims more threads than the buffer holds.
        let mut many = process_bytes(7, 1, 1, (1, 1), &[(1, 1, 1), (2, 2, 2)], true);
        many[4..8].copy_from_slice(&50_000u32.to_le_bytes());
        assert_eq!(parse_process_snapshot(&many, |_| true)[0].threads.len(), 2);
        // Cut off in the middle of an entry, and empty.
        assert!(parse_process_snapshot(&good[..200], |_| true).is_empty());
        assert!(parse_process_snapshot(&[], |_| true).is_empty());
    }

    #[test]
    fn measures_the_busiest_thread_between_two_readings() {
        let before: HashMap<u32, u64> = [(1, 1_000_000), (2, 5_000_000)].into_iter().collect();
        // Two seconds later: thread 1 used 1.9 s, thread 2 used 0.5 s, thread 3 is new.
        let after = [(1, 1_000_000 + 19_000_000), (2, 5_000_000 + 5_000_000), (3, 9_000_000)];
        let usage = thread_usage(&before, &after, 2.0).unwrap();
        assert!((usage.busiest_pct - 95.0).abs() < 0.01, "{usage:?}");
        assert!((usage.cores - 1.2).abs() < 0.001, "{usage:?}");
        // Timing jitter never shows more than one full core for one thread.
        assert_eq!(thread_usage(&before, &[(1, 1_000_000 + 30_000_000)], 2.0).unwrap().busiest_pct, 100.0);
        assert_eq!(thread_usage(&HashMap::new(), &after, 2.0), None);
        assert_eq!(thread_usage(&before, &after, 0.0), None);
        assert_eq!(thread_usage(&before, &[(9, 1)], 2.0), None);
    }

    #[test]
    fn ram_relief_starts_below_two_gb_on_16_gb() {
        assert_eq!(relief_threshold(8 * GIB), 2 * GIB);
        assert_eq!(relief_threshold(16 * GIB), 2 * GIB);
        assert_eq!(relief_threshold(32 * GIB), 4 * GIB);
        assert_eq!(relief_threshold(64 * GIB), 4 * GIB);
        assert!(relief_due(GIB, 16 * GIB, None, 0));
        assert!(!relief_due(3 * GIB, 16 * GIB, None, 0));
        // 30 s between runs that moved something, two minutes after one that did not.
        assert!(!relief_due(GIB, 16 * GIB, Some(20), 800 * MIB));
        assert!(relief_due(GIB, 16 * GIB, Some(31), 800 * MIB));
        assert!(!relief_due(GIB, 16 * GIB, Some(90), 10 * MIB));
        assert!(relief_due(GIB, 16 * GIB, Some(121), 10 * MIB));
        assert!(!relief_due(0, 0, None, 0));
    }

    #[test]
    fn busiest_programs_are_added_by_name_and_averaged() {
        let mut window = ProgramWindow::new();
        assert!(window.top(3).is_empty());
        window.push(&[("chrome.exe", 1.0), ("Chrome.exe", 0.5), ("dwm.exe", 0.2), ("quiet.exe", 0.01), ("", 3.0)]);
        window.push(&[("chrome.exe", 0.5), ("Discord.exe", 0.4)]);
        let top = window.top(3);
        // chrome 1.5 then 0.5, Discord 0 then 0.4, dwm 0.2 then 0; averaged over both readings.
        assert_eq!(program_list(&top), "chrome.exe (1.0), Discord.exe (0.2), dwm.exe (0.1)");
        assert_eq!(window.top(1).len(), 1);
        // Only the last few readings count.
        for _ in 0..WINDOW { window.push(&[("obs64.exe", 2.0)]); }
        assert_eq!(program_list(&window.top(3)), "obs64.exe (2.0)");

        assert!(is_fivem_program("FiveM_ChromeBrowser"));
        assert!(is_fivem_program("fivem.exe"));
        assert!(is_fivem_program("FiveM_b3258_GTAProcess.exe"));
        assert!(!is_fivem_program("five.exe"));
        assert!(!is_fivem_program("chrome.exe"));
        assert!(!is_fivem_program(""));
    }

    fn healthy() -> Reading {
        Reading {
            samples: 5, ram_total: 16 * GIB, ram_available: 5 * GIB, game_ram: 8 * GIB,
            busiest_thread_pct: Some(60.0), hard_faults_per_sec: Some(2.0), other_cores: Some(0.8),
            other_top: "chrome.exe".into(), logical_processors: 20, gpu_load_pct: Some(70.0),
        }
    }

    #[test]
    fn green_only_when_ram_and_processor_are_free() {
        assert_eq!(verdict(&Reading { samples: 2, ..healthy() }).health, "measuring");
        let good = verdict(&healthy());
        assert_eq!(good.health, "good");
        assert_eq!(good.detail, "5.0 GB of RAM free and other programs are using 0.8 of 20 processor threads.");

        // 16 GB PC with 1.0 GB free: nearly full (under 60% of the 2 GB mark).
        let tight = verdict(&Reading { ram_available: GIB, ..healthy() });
        assert_eq!(tight.health, "ram_tight");
        assert_eq!(tight.headline, "RAM is nearly full: 1.0 GB of 16 GB free");
        // 1.5 GB free is under the relief mark but not yet "nearly full".
        assert_eq!(verdict(&Reading { ram_available: GIB + GIB / 2, ..healthy() }).health, "good");
        // Under the mark and the game is reading from the drive: paging.
        let paging = verdict(&Reading { ram_available: GIB + GIB / 2, hard_faults_per_sec: Some(120.0), ..healthy() });
        assert_eq!(paging.health, "ram_paging");
        assert!(paging.detail.starts_with("About 120 times a second, with 1.5 GB of 16 GB free."), "{}", paging.detail);
        // Many drive reads with plenty of RAM free (loading a server) is not a RAM problem.
        assert_eq!(verdict(&Reading { hard_faults_per_sec: Some(500.0), ..healthy() }).health, "good");

        // 20 threads: other programs count from 5 cores; 6 threads: from 1.5.
        assert_eq!(verdict(&Reading { other_cores: Some(4.9), ..healthy() }).health, "good");
        let busy = verdict(&Reading { other_cores: Some(5.2), other_top: "MsMpEng.exe".into(), ..healthy() });
        assert_eq!(busy.health, "cpu_busy");
        assert_eq!(busy.detail, "5.2 of 20 processor threads are busy with other programs, mostly MsMpEng.exe.");
        let named = verdict(&Reading { other_cores: Some(6.8), other_top: "chrome.exe (3.1), Code.exe (1.2)".into(), logical_processors: 16, ..healthy() });
        assert_eq!(named.detail, "6.8 of 16 processor threads are busy with other programs, mostly chrome.exe (3.1), Code.exe (1.2).");
        assert_eq!(verdict(&Reading { other_cores: Some(1.6), logical_processors: 6, ..healthy() }).health, "cpu_busy");
        assert_eq!(verdict(&Reading { other_cores: None, ..healthy() }).detail, "5.0 GB of RAM free.");
        // Free RAM unreadable: no verdict is made up.
        assert_eq!(verdict(&Reading { ram_total: 0, ram_available: 0, ..healthy() }).health, "measuring");
    }

    #[test]
    fn names_what_is_at_its_limit_without_promising_frames() {
        let thread = verdict(&Reading { busiest_thread_pct: Some(96.0), gpu_load_pct: Some(61.0), ..healthy() });
        assert_eq!(thread.health, "good");
        assert_eq!(thread.limit, "At its limit right now: one game thread (96% of a processor core) while the graphics card is at 61%. Typical in crowded areas and on servers with many scripts; background apps and RAM are not the cause.");
        // With RAM nearly full the "not the cause" part is left out.
        let both = verdict(&Reading { busiest_thread_pct: Some(96.0), gpu_load_pct: Some(61.0), ram_available: GIB, ..healthy() });
        assert!(both.limit.ends_with("servers with many scripts."), "{}", both.limit);

        let gpu = verdict(&Reading { busiest_thread_pct: Some(96.0), gpu_load_pct: Some(99.0), ..healthy() });
        assert!(gpu.limit.starts_with("At its limit right now: the graphics card (99% used)."), "{}", gpu.limit);
        let neither = verdict(&healthy());
        assert!(neither.limit.starts_with("Neither the graphics card (70%) nor the busiest game thread (60% of a core) is at its limit."), "{}", neither.limit);
        // Busy thread with the graphics card between 90 and 95%: no limit is claimed.
        assert!(verdict(&Reading { busiest_thread_pct: Some(96.0), gpu_load_pct: Some(92.0), ..healthy() }).limit.starts_with("Neither"));

        let unknown = verdict(&Reading { busiest_thread_pct: Some(96.0), gpu_load_pct: None, ..healthy() });
        assert!(unknown.limit.contains("cannot be confirmed"), "{}", unknown.limit);
        assert!(verdict(&Reading { gpu_load_pct: None, ..healthy() }).limit.starts_with("The busiest game thread is at 60%"));
        assert_eq!(verdict(&Reading { busiest_thread_pct: None, gpu_load_pct: Some(50.0), ..healthy() }).limit, "");
        for text in [&thread, &gpu, &neither, &unknown] {
            assert!(!text.limit.to_lowercase().contains("fps") && !text.headline.to_lowercase().contains("fps"));
        }
    }

    #[test]
    fn rolling_average_keeps_the_last_readings() {
        let mut rolling = Rolling::new();
        assert_eq!(rolling.average(), None);
        for value in 1..=7 { rolling.push(value as f32); }
        assert_eq!(rolling.len(), WINDOW);
        assert_eq!(rolling.average(), Some(5.0));
    }

    #[test]
    fn connection_lines_mark_each_new_connection() {
        let ok = b"[   100] [b3889_GTAProce]  MainThrd/ ^2Received connectOK: ServerID 12, SlotID 11, HostID -1\n";
        let noise = b"[   200] [b3889_GTAProce]  MainThrd/ Server feature policy is -\n";
        let handshake = b"[    50] [b3889_GTAProce]  MainThrd/ OnConnectionProgress: Requesting server variables...\n";
        let mut log = Vec::new();
        log.extend_from_slice(handshake);
        assert_eq!(connection_marks(&log), ConnectionMarks { connected_at: None, phase: Some(ConnectionPhase::Connecting) });
        let first_at = log.len();
        log.extend_from_slice(ok);
        log.extend_from_slice(noise);
        assert_eq!(connection_marks(&log), ConnectionMarks { connected_at: Some(first_at), phase: Some(ConnectionPhase::Connected) });

        // A server restarting a resource mid-session writes download and mount
        // progress; that is not a new connection.
        log.extend_from_slice(b"[   300] MainThrd/ OnConnectionProgress: Downloading chat (1 of 1 - 0.10/0.10 MiB)\n");
        log.extend_from_slice(b"[   301] MainThrd/ OnConnectionProgress: Mounted chat (1 of 1)\n");
        assert_eq!(connection_marks(&log).phase, Some(ConnectionPhase::Connected));

        // Joining again: the old connection stops counting at the first handshake line.
        for step in ["Handshaking with server...", "Requesting server endpoints...", "Fetching info from server...", "Connecting to server... (attempt 2)"] {
            let mut next = log.clone();
            next.extend_from_slice(format!("[   800] MainThrd/ onconnectionprogress: {step}\r\n").as_bytes());
            assert_eq!(connection_marks(&next), ConnectionMarks { connected_at: Some(first_at), phase: Some(ConnectionPhase::Connecting) }, "{step}");
        }
        log.extend_from_slice(b"[   800] MainThrd/ OnConnectionProgress: Handshaking with server...\n");
        let second_at = log.len();
        log.extend_from_slice(b"[   900] MainThrd/ ^2received CONNECTOK: ServerID 3, SlotID 2, HostID -1\r\n");
        log.extend_from_slice(noise);
        assert_eq!(connection_marks(&log), ConnectionMarks { connected_at: Some(second_at), phase: Some(ConnectionPhase::Connected) });

        // A connection error after that: FiveM is back at its menu.
        log.extend_from_slice(b"[   950] MainThrd/ OnConnectionError: Connection timed out.\n");
        assert_eq!(connection_marks(&log), ConnectionMarks { connected_at: Some(second_at), phase: Some(ConnectionPhase::Failed) });

        // Bytes that are not valid text do not move the position.
        let mut odd = vec![0xff, 0xfe, b'\n'];
        odd.extend_from_slice(ok);
        assert_eq!(connection_marks(&odd).connected_at, Some(3));
        assert_eq!(connection_marks(noise), ConnectionMarks::default());
        assert_eq!(connection_marks(b""), ConnectionMarks::default());
    }

    #[test]
    fn connect_ok_lines_get_different_ids() {
        let first = b"[   100] MainThrd/ ^2Received connectOK: ServerID 12, SlotID 11, HostID -1\r\nnext line\n";
        let same = b"[   100] MainThrd/ ^2Received connectOK: ServerID 12, SlotID 11, HostID -1\n";
        let later = b"[   900] MainThrd/ ^2Received connectOK: ServerID 12, SlotID 11, HostID -1\n";
        // Only the line itself counts, not what follows it.
        assert_eq!(connection_line_id(first), connection_line_id(same));
        assert_ne!(connection_line_id(first), connection_line_id(later));
        assert_ne!(connection_line_id(b""), connection_line_id(same));
    }

    #[test]
    fn window_title_gives_the_server_name() {
        assert_eq!(server_name_from_window_title("FiveM\u{ae} by Cfx.re - default FXServer").as_deref(), Some("default FXServer"));
        assert_eq!(server_name_from_window_title("FiveM \u{2013} Palms RP | Serious RP - 18+").as_deref(), Some("Palms RP | Serious RP - 18+"));
        assert_eq!(server_name_from_window_title("FiveM\u{ae} by Cfx.re"), None);
        assert_eq!(server_name_from_window_title("FiveM - "), None);
        assert_eq!(server_name_from_window_title("Discord - FiveM"), None);
        assert!(is_fivem_window_title("FiveM\u{ae} by Cfx.re"));
        assert!(!is_fivem_window_title("Opti Gods"));
    }

    #[test]
    fn session_state_follows_the_log_then_the_window_title() {
        let server_window = vec!["FiveM\u{ae} by Cfx.re - default FXServer".to_string()];
        let menu_window = vec!["FiveM\u{ae} by Cfx.re".to_string()];

        // No connection lines in the log: the title is the only evidence.
        let titled = resolve_server_session(None, &server_window);
        assert_eq!((titled.state, titled.identified_by), ("server", "window_title"));
        assert_eq!(titled.server_name.as_deref(), Some("default FXServer"));
        assert_eq!(resolve_server_session(None, &menu_window).state, "main_menu");
        assert_eq!(resolve_server_session(None, &[]).state, "unknown");

        let connected = resolve_server_session(Some(ConnectionPhase::Connected), &server_window);
        assert_eq!((connected.state, connected.identified_by), ("server", "log"));
        assert_eq!(connected.server_name.as_deref(), Some("default FXServer"));
        // Confirmed by the log before the window shows a name.
        let unnamed = resolve_server_session(Some(ConnectionPhase::Connected), &menu_window);
        assert_eq!((unnamed.state, unnamed.server_name.clone()), ("server", None));

        // FiveM keeps the last server's name in its title: while it connects
        // again, or after a failed connection, that name must not be shown.
        let connecting = resolve_server_session(Some(ConnectionPhase::Connecting), &server_window);
        assert_eq!((connecting.state, connecting.server_name.clone(), connecting.identified_by), ("connecting", None, "log"));
        let failed = resolve_server_session(Some(ConnectionPhase::Failed), &server_window);
        assert_eq!((failed.state, failed.server_name.clone()), ("main_menu", None));
    }
}
