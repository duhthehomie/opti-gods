//! PresentMon CSV interpretation, independent of Windows for regression tests.
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

pub fn csv_fields(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = line.trim().chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => { field.push('"'); chars.next(); }
            '"' => quoted = !quoted,
            ',' if !quoted => fields.push(std::mem::take(&mut field)),
            _ => field.push(c),
        }
    }
    fields.push(field);
    fields
}

#[derive(Default)]
pub struct FrameWindow {
    columns: Vec<String>,
    // Separate swap chains: summing a launcher/overlay's frames inflates FPS.
    chains: HashMap<(u32, String), VecDeque<(Instant, f64)>>,
    // Per swap chain: application name, latest PresentMode, AllowsTearing, and when each present was
    // dropped (never reached the screen), for the GTA 6 tab's screen check.
    meta: HashMap<(u32, String), (String, String, bool)>,
    dropped: HashMap<(u32, String), VecDeque<(Instant, bool)>>,
    // Whole-recording frame counts per swap chain, kept only while a recording runs.
    tallies: HashMap<(u32, String), FrameTally>,
    session_active: bool,
    frames_seen: u64,
    header_seen: bool,
}

/// Frame times of a whole recording, counted in 0.1 ms steps so a recording of
/// any length stays small. Frames slower than 500 ms share the last step.
const TALLY_STEP_MS: f64 = 0.1;
const TALLY_STEPS: usize = 5001;
/// Fewer frames than this cannot support a 1% low.
const TALLY_MIN_FRAMES: u64 = 100;
const TALLY_MAX_CHAINS: usize = 32;

#[derive(Clone)]
pub struct FrameTally {
    steps: Vec<u32>,
    frames: u64,
    total_ms: f64,
    total_sq_ms: f64,
}

impl Default for FrameTally {
    fn default() -> Self { Self { steps: vec![0; TALLY_STEPS], frames: 0, total_ms: 0.0, total_sq_ms: 0.0 } }
}

/// What one recording measured. Every value comes from counted frames; none is estimated.
#[derive(Debug, Clone, PartialEq)]
pub struct FrameSummary {
    pub frames: u64,
    /// Seconds the counted frames took.
    pub seconds: f64,
    /// Frames divided by the time they took, not an average of FPS readings.
    pub average_fps: f64,
    /// FPS at the 99th-percentile frame time: 1 frame in 100 was slower.
    pub low_1pct_fps: f64,
    pub p99_frame_ms: f64,
    /// Standard deviation of frame time in ms; lower means more even pacing.
    pub frame_time_stdev_ms: f64,
    /// Share of frames that took more than twice the average frame time.
    pub slow_frame_pct: f64,
}

impl FrameTally {
    pub fn add(&mut self, ms: f64) {
        if !ms.is_finite() || ms <= 0.0 { return; }
        let step = ((ms / TALLY_STEP_MS).round() as usize).min(TALLY_STEPS - 1);
        self.steps[step] = self.steps[step].saturating_add(1);
        self.frames += 1;
        self.total_ms += ms;
        self.total_sq_ms += ms * ms;
    }

    pub fn merge(&mut self, other: &FrameTally) {
        for (mine, theirs) in self.steps.iter_mut().zip(other.steps.iter()) { *mine = mine.saturating_add(*theirs); }
        self.frames += other.frames;
        self.total_ms += other.total_ms;
        self.total_sq_ms += other.total_sq_ms;
    }

    pub fn frames(&self) -> u64 { self.frames }

    pub fn summary(&self) -> Option<FrameSummary> {
        if self.frames < TALLY_MIN_FRAMES || self.total_ms <= 0.0 { return None; }
        let frames = self.frames as f64;
        let mean = self.total_ms / frames;
        let variance = (self.total_sq_ms / frames - mean * mean).max(0.0);
        // Smallest step that at least 99% of the frames are at or below.
        let needed = (frames * 0.99).ceil() as u64;
        let mut counted = 0u64;
        let mut p99_step = TALLY_STEPS - 1;
        for (step, count) in self.steps.iter().enumerate() {
            counted += u64::from(*count);
            if counted >= needed { p99_step = step; break; }
        }
        let p99 = (p99_step as f64 * TALLY_STEP_MS).max(TALLY_STEP_MS);
        let slow_from = ((mean * 2.0 / TALLY_STEP_MS).floor() as usize + 1).min(TALLY_STEPS);
        let slow: u64 = self.steps[slow_from..].iter().map(|count| u64::from(*count)).sum();
        let round = |value: f64, places: i32| { let scale = 10f64.powi(places); (value * scale).round() / scale };
        Some(FrameSummary {
            frames: self.frames,
            seconds: round(self.total_ms / 1000.0, 1),
            average_fps: round(1000.0 / mean, 1),
            low_1pct_fps: round(1000.0 / p99, 1),
            p99_frame_ms: round(p99, 1),
            frame_time_stdev_ms: round(variance.sqrt(), 2),
            slow_frame_pct: round(slow as f64 * 100.0 / frames, 2),
        })
    }
}

impl FrameWindow {
    pub fn ingest(&mut self, line: &str) {
        let row = csv_fields(line);
        if row.first().map(|v| v.eq_ignore_ascii_case("Application")) == Some(true) {
            self.columns = row;
            self.header_seen = true;
            return;
        }
        // PresentMon 1.x/--v1_metrics writes msBetweenPresents; 2.x writes
        // MsBetweenPresents. Match names case-insensitively.
        let column = |names: &[&str]| {
            self.columns
                .iter()
                .position(|v| names.iter().any(|n| v.eq_ignore_ascii_case(n)))
                .and_then(|i| row.get(i))
        };
        let Some(pid) = column(&["ProcessID"]).and_then(|v| v.parse::<u32>().ok()) else { return };
        let Some(ms) = column(&["MsBetweenPresents", "MsBetweenAppStart"]).and_then(|v| v.parse::<f64>().ok()) else { return };
        if !ms.is_finite() || ms <= 0.0 || ms > 10000.0 { return; }
        self.frames_seen += 1;
        let key = (pid, column(&["SwapChainAddress"]).cloned().unwrap_or_default());
        let now = Instant::now();
        // Bound process/swap-chain churn, as well as samples within each chain.
        self.chains.retain(|_, q| q.back().map(|(t, _)| now.duration_since(*t) < Duration::from_secs(3)).unwrap_or(false));
        let chains = &self.chains;
        self.meta.retain(|k, _| chains.contains_key(k));
        self.dropped.retain(|k, _| chains.contains_key(k));
        if !self.chains.contains_key(&key) && self.chains.len() >= 32 { return; }
        let app = column(&["Application"]).cloned().unwrap_or_default();
        let mode = column(&["PresentMode"]).cloned().unwrap_or_default();
        let tearing = column(&["AllowsTearing"]).map(|v| v.trim() == "1").unwrap_or(false);
        let was_dropped = column(&["Dropped"]).map(|v| v.trim() == "1").unwrap_or(false);
        self.meta.insert(key.clone(), (app, mode, tearing));
        if self.session_active && (self.tallies.contains_key(&key) || self.tallies.len() < TALLY_MAX_CHAINS) {
            self.tallies.entry(key.clone()).or_default().add(ms);
        }
        let drops = self.dropped.entry(key.clone()).or_default();
        drops.push_back((now, was_dropped));
        while drops.len() > 4096 || drops.front().map(|(t, _)| now.duration_since(*t) > Duration::from_secs(2)).unwrap_or(false) {
            drops.pop_front();
        }
        let queue = self.chains.entry(key).or_default();
        queue.push_back((now, ms));
        while queue.len() > 4096 || queue.front().map(|(t, _)| now.duration_since(*t) > Duration::from_secs(2)).unwrap_or(false) {
            queue.pop_front();
        }
    }

    pub fn frames_seen(&self) -> u64 { self.frames_seen }

    /// Start counting whole-recording frame statistics from now.
    pub fn begin_session(&mut self) {
        self.tallies.clear();
        self.session_active = true;
    }

    /// Stop counting and summarise the given processes. A game that restarted
    /// under a new process ID counts as one recording. For each process only
    /// its busiest swap chain is used, so launcher and overlay frames are left out.
    pub fn end_session(&mut self, pids: &[u32]) -> Option<FrameSummary> {
        self.session_active = false;
        let mut merged = FrameTally::default();
        for (index, pid) in pids.iter().enumerate() {
            if pids[..index].contains(pid) { continue; }
            let busiest = self.tallies.iter().filter(|((owner, _), _)| owner == pid).map(|(_, tally)| tally).max_by_key(|tally| tally.frames());
            if let Some(tally) = busiest { merged.merge(tally); }
        }
        self.tallies.clear();
        merged.summary()
    }

    /// Header arrived but has no usable frame-time column.
    pub fn frame_column_missing(&self) -> bool {
        self.header_seen
            && !self.columns.iter().any(|c| c.eq_ignore_ascii_case("MsBetweenPresents") || c.eq_ignore_ascii_case("MsBetweenAppStart"))
    }

    pub fn reading(&self, pid: u32) -> Option<(f64, f64)> {
        let now = Instant::now();
        let rows: Vec<_> = self.chains.iter().filter(|((p, _), _)| *p == pid).map(|(_, q)| {
            q.iter().filter(|(t, _)| now.duration_since(*t) < Duration::from_secs(2)).collect::<Vec<_>>()
        }).filter(|q| q.len() >= 2).max_by_key(|q| q.len())?;
        let mean = rows.iter().map(|(_, ms)| ms).sum::<f64>() / rows.len() as f64;
        Some((1000.0 / mean, mean))
    }
}

/// Busiest swap chain of one application over the last 2 s.
#[derive(Debug, Clone, PartialEq)]
pub struct AppPresents {
    /// Presents per second (frames handed to Windows).
    pub presented: f64,
    /// Presents per second that reached the screen (not marked Dropped).
    pub displayed: f64,
    pub mode: String,
    pub tearing: bool,
    pub chains: usize,
}

impl FrameWindow {
    pub fn app_presents(&self, app: &str) -> Option<AppPresents> {
        let now = Instant::now();
        let recent = Duration::from_secs(2);
        let keys: Vec<_> = self.meta.iter().filter(|(_, m)| m.0.eq_ignore_ascii_case(app)).map(|(k, _)| k.clone()).collect();
        let best = keys.iter().filter_map(|k| {
            let q = self.chains.get(k)?;
            let rows: Vec<_> = q.iter().filter(|(t, _)| now.duration_since(*t) < recent).collect();
            if rows.len() < 2 { return None; }
            Some((k, rows))
        }).max_by_key(|(_, rows)| rows.len())?;
        let (key, rows) = best;
        let mean = rows.iter().map(|(_, ms)| ms).sum::<f64>() / rows.len() as f64;
        let presented = 1000.0 / mean;
        let (shown, total) = self.dropped.get(key).map(|d| {
            let r: Vec<_> = d.iter().filter(|(t, _)| now.duration_since(*t) < recent).collect();
            (r.iter().filter(|(_, dropped)| !*dropped).count(), r.len())
        }).unwrap_or((0, 0));
        let displayed = if total > 0 { presented * shown as f64 / total as f64 } else { presented };
        let meta = self.meta.get(key)?;
        Some(AppPresents { presented, displayed, mode: meta.1.clone(), tearing: meta.2, chains: keys.len() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separates_processes_and_swapchains() {
        let mut w = FrameWindow::default();
        w.ingest("Application,ProcessID,SwapChainAddress,MsBetweenPresents");
        for _ in 0..10 { w.ingest("\"FiveM_b3889_GTAProcess.exe\",42,0xa,10"); }
        for _ in 0..3 { w.ingest("FiveM.exe,42,0xb,2"); }
        w.ingest("other.exe,99,0xc,1");
        assert_eq!(w.reading(42), Some((100.0, 10.0)));
        assert_eq!(w.frames_seen(), 14);
        assert!(!w.frame_column_missing());
        assert_eq!(w.reading(100), None);
    }
    #[test]
    fn rejects_missing_and_invalid_measurements() {
        let mut w = FrameWindow::default();
        w.ingest("Application,ProcessID,MsBetweenPresents");
        for value in ["0", "-1", "NaN", "NA", "inf"] { w.ingest(&format!("FiveM.exe,42,{value}")); }
        assert_eq!(w.reading(42), None);
        assert_eq!(csv_fields("\"a,b\",42,\"x\"\"y\""), vec!["a,b", "42", "x\"y"]);
    }
    #[test]
    fn accepts_v1_lowercase_columns() {
        let mut w = FrameWindow::default();
        w.ingest("Application,ProcessID,SwapChainAddress,Runtime,SyncInterval,PresentFlags,AllowsTearing,PresentMode,Dropped,TimeInSeconds,msInPresentAPI,msBetweenPresents");
        for _ in 0..5 { w.ingest("FortniteClient-Win64-Shipping.exe,14060,0x1,DXGI,0,0,1,Hardware: Independent Flip,0,1.0,0.1,6.25"); }
        let (fps, ms) = w.reading(14060).unwrap();
        assert!((fps - 160.0).abs() < 0.01 && (ms - 6.25).abs() < 0.001);
    }
    #[test]
    fn summarises_webview_presents() {
        let mut w = FrameWindow::default();
        w.ingest("Application,ProcessID,SwapChainAddress,Runtime,SyncInterval,PresentFlags,AllowsTearing,PresentMode,Dropped,TimeInSeconds,msInPresentAPI,msBetweenPresents");
        for i in 0..20 { w.ingest(&format!("msedgewebview2.exe,7,0x1,DXGI,0,512,1,Hardware: Independent Flip,{},1.0,0.1,4.0", u8::from(i % 4 == 0))); }
        for _ in 0..3 { w.ingest("msedgewebview2.exe,8,0x2,DXGI,1,0,0,Composed: Flip,0,1.0,0.1,16.0"); }
        let p = w.app_presents("MSEdgeWebView2.exe").unwrap();
        assert!((p.presented - 250.0).abs() < 0.01);
        assert!((p.displayed - 187.5).abs() < 0.01);
        assert_eq!(p.mode, "Hardware: Independent Flip");
        assert!(p.tearing);
        assert_eq!(p.chains, 2);
        assert_eq!(w.app_presents("other.exe"), None);
    }
    #[test]
    fn recording_summary_separates_average_low_and_evenness() {
        // 990 frames at 10 ms and 10 frames at 50 ms: a high average with hitches.
        let mut hitchy = FrameTally::default();
        for _ in 0..990 { hitchy.add(10.0); }
        for _ in 0..10 { hitchy.add(50.0); }
        let h = hitchy.summary().unwrap();
        assert_eq!(h.frames, 1000);
        assert_eq!(h.seconds, 10.4);
        assert_eq!(h.average_fps, 96.2); // 1000 frames / 10.4 s, not the mean of per-frame FPS (99.2)
        assert_eq!(h.p99_frame_ms, 10.0);
        assert_eq!(h.slow_frame_pct, 1.0);
        assert!((h.frame_time_stdev_ms - 3.98).abs() < 0.01);
        // 2% slow frames: the 1% low drops while the average barely moves.
        let mut worse = FrameTally::default();
        for _ in 0..980 { worse.add(10.0); }
        for _ in 0..20 { worse.add(50.0); }
        let w = worse.summary().unwrap();
        assert_eq!(w.low_1pct_fps, 20.0);
        assert_eq!(w.p99_frame_ms, 50.0);
        assert!(w.average_fps > 92.0 && w.average_fps < 93.0);
        // Even pacing at the same frame time: no spread, no slow frames.
        let mut even = FrameTally::default();
        for _ in 0..500 { even.add(10.0); }
        let e = even.summary().unwrap();
        assert_eq!((e.average_fps, e.low_1pct_fps, e.frame_time_stdev_ms, e.slow_frame_pct), (100.0, 100.0, 0.0, 0.0));
        // Too few frames for a 1% low: no result instead of a guess.
        let mut short = FrameTally::default();
        for _ in 0..99 { short.add(10.0); }
        assert_eq!(short.summary(), None);
        for value in [0.0, -1.0, f64::NAN, f64::INFINITY] { short.add(value); }
        assert_eq!(short.frames(), 99);
    }
    #[test]
    fn recording_session_counts_only_the_game_swap_chain() {
        let mut w = FrameWindow::default();
        w.ingest("Application,ProcessID,SwapChainAddress,MsBetweenPresents");
        // Before a recording starts nothing is counted.
        for _ in 0..200 { w.ingest("FiveM_b3889_GTAProcess.exe,42,0xa,5"); }
        assert_eq!(w.end_session(&[42]), None);
        w.begin_session();
        for _ in 0..150 { w.ingest("FiveM_b3889_GTAProcess.exe,42,0xa,10"); }
        for _ in 0..40 { w.ingest("FiveM_b3889_GTAProcess.exe,42,0xb,2"); }   // overlay chain of the same process
        for _ in 0..300 { w.ingest("Discord.exe,99,0xc,4"); }                  // another app
        for _ in 0..150 { w.ingest("FiveM_b3889_GTAProcess.exe,77,0xd,20"); }  // the game restarted under a new PID
        let s = w.end_session(&[42, 77, 42]).unwrap();
        assert_eq!(s.frames, 300);
        assert_eq!(s.seconds, 4.5);
        assert_eq!(s.average_fps, 66.7);
        assert_eq!(s.low_1pct_fps, 50.0);
        // Ending clears the counts; a second end has nothing to report.
        assert_eq!(w.end_session(&[42, 77]), None);
        w.begin_session();
        for _ in 0..100 { w.ingest("FiveM_b3889_GTAProcess.exe,42,0xa,8"); }
        assert_eq!(w.end_session(&[42]).unwrap().average_fps, 125.0);
        assert_eq!(w.end_session(&[1]), None);
    }
    #[test]
    fn reports_missing_frame_column() {
        let mut w = FrameWindow::default();
        w.ingest("Application,ProcessID,Other");
        w.ingest("x.exe,1,2");
        assert!(w.frame_column_missing());
        assert_eq!(w.frames_seen(), 0);
    }
}
