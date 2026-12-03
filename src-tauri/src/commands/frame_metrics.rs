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
    frames_seen: u64,
    header_seen: bool,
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
    fn reports_missing_frame_column() {
        let mut w = FrameWindow::default();
        w.ingest("Application,ProcessID,Other");
        w.ingest("x.exe,1,2");
        assert!(w.frame_column_missing());
        assert_eq!(w.frames_seen(), 0);
    }
}
