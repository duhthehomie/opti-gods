//! PlayStation helpers for the GTA 6 tab. Opti Gods has no PlayStation streaming
//! engine of its own. Host discovery lives here: it sends the same UDP "SRCH" probe
//! the PlayStation Remote Play apps send and reports which consoles answer; it
//! changes nothing on the console. The rest downloads and starts chiaki-ng, a
//! separate open-source player, and prepares its window so the GTA 6 page can
//! show a capture of it.

use serde::Serialize;
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

#[derive(Serialize, Clone)]
pub struct PsHost {
    pub address: String,
    pub name: String,
    pub kind: String,
    /// "ready" or "standby" (rest mode); anything else is reported verbatim.
    pub state: String,
}

fn parse_reply(from: IpAddr, text: &str) -> Option<PsHost> {
    let mut lines = text.lines();
    let first = lines.next()?;
    if !first.starts_with("HTTP/1.1 ") { return None; }
    let code = first.trim_start_matches("HTTP/1.1 ").trim().to_string();
    let state = if code.starts_with("200") { "ready".to_string() }
        else if code.starts_with("620") { "standby".to_string() }
        else { code };
    let (mut name, mut kind) = (String::new(), String::new());
    for line in lines {
        if let Some((key, value)) = line.split_once(':') {
            match key.trim().to_ascii_lowercase().as_str() {
                "host-name" => name = value.trim().to_string(),
                "host-type" => kind = value.trim().to_string(),
                _ => {}
            }
        }
    }
    if kind.is_empty() { return None; }
    Some(PsHost { address: from.to_string(), name, kind, state })
}

/// Looks for PlayStation consoles on the local network, or probes one address.
#[tauri::command]
pub async fn gta6_ps_search(address: Option<String>) -> Result<Vec<PsHost>, String> {
    tokio::task::spawn_blocking(move || {
        let target: Option<IpAddr> = match address.as_deref().map(str::trim).filter(|a| !a.is_empty() && *a != "192.168.1.x") {
            Some(text) => Some(text.parse().map_err(|_| "That is not a valid IP address. Example: 192.168.1.20".to_string())?),
            None => None,
        };
        let socket = UdpSocket::bind("0.0.0.0:0").map_err(|e| format!("Could not open a network socket: {e}"))?;
        socket.set_broadcast(true).map_err(|e| format!("Could not enable network discovery: {e}"))?;
        socket.set_read_timeout(Some(Duration::from_millis(250))).map_err(|e| e.to_string())?;
        // PS5 answers on UDP 9302 (protocol 00030010), PS4 on UDP 987 (protocol 00020020). Sending the PS5 probe to
        // port 987 only (5.2.190 and older) never reached a PS5, so every search found nothing.
        let probes: [(u16, &[u8]); 2] = [
            (9302, &b"SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00030010\n"[..]),
            (987, &b"SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00020020\n"[..]),
        ];
        let mut sent = false;
        for (port, probe) in probes {
            let ip = target.unwrap_or(IpAddr::from([255, 255, 255, 255]));
            sent |= socket.send_to(probe, SocketAddr::new(ip, port)).is_ok();
        }
        if !sent { return Err("Windows did not let Opti Gods send the discovery message. Check your firewall or network adapter.".to_string()); }
        let mut hosts: Vec<PsHost> = Vec::new();
        let deadline = Instant::now() + Duration::from_millis(2500);
        let mut buffer = [0u8; 2048];
        while Instant::now() < deadline {
            if let Ok((len, from)) = socket.recv_from(&mut buffer) {
                if let Some(host) = parse_reply(from.ip(), &String::from_utf8_lossy(&buffer[..len])) {
                    if !hosts.iter().any(|known| known.address == host.address) { hosts.push(host); }
                }
            }
        }
        Ok(hosts)
    }).await.map_err(|e| format!("Discovery worker failed: {e}"))?
}

// ─── PlayStation player (chiaki-ng, free open-source Remote Play) ───────────────
// Opti Gods downloads the portable player once, opens it for the one-time pairing, and afterwards starts the
// stream directly. The picture is shown in the player's own window.

#[derive(Serialize)]
pub struct PsPlayer { pub installed: bool, pub paired: bool }

#[cfg(windows)]
fn player_dir() -> std::path::PathBuf {
    let base = std::env::var_os("LOCALAPPDATA").unwrap_or_else(|| "C:\\Users\\Public".into());
    std::path::PathBuf::from(base).join("OptiGods").join("chiaki-ng")
}

#[cfg(windows)]
fn find_player_exe(dir: &std::path::Path, depth: u32) -> Option<std::path::PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut folders = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() { folders.push(path); }
        else if path.file_name().and_then(|n| n.to_str()).map(|n| n.eq_ignore_ascii_case("chiaki.exe")).unwrap_or(false) { return Some(path); }
    }
    if depth == 0 { return None; }
    folders.into_iter().find_map(|d| find_player_exe(&d, depth - 1))
}

#[cfg(windows)]
fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW)
}

/// Whether the player is downloaded and whether a console is already paired in it (the player keeps its
/// registered consoles in the current user's registry, so pairing is needed only once).
#[tauri::command]
pub fn gta6_ps_player_status() -> PsPlayer {
    #[cfg(windows)]
    {
        let installed = find_player_exe(&player_dir(), 3).is_some();
        let mut cmd = std::process::Command::new("reg");
        cmd.args(["query", "HKCU\\Software\\Chiaki\\Chiaki", "/s"]);
        let paired = hidden(&mut cmd).output().map(|o| String::from_utf8_lossy(&o.stdout).contains("registered_hosts")).unwrap_or(false);
        PsPlayer { installed, paired }
    }
    #[cfg(not(windows))]
    { PsPlayer { installed: false, paired: false } }
}

/// Downloads the newest portable chiaki-ng from its GitHub releases and unpacks it for this Windows user.
#[tauri::command]
pub async fn gta6_ps_player_install() -> Result<(), String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(move || {
            let dir = player_dir();
            std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the player folder: {e}"))?;
            let script = format!(
                "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; \
                 $rel=Invoke-RestMethod -Uri 'https://api.github.com/repos/streetpea/chiaki-ng/releases/latest' -Headers @{{'User-Agent'='OptiGods'}}; \
                 $asset=$rel.assets | Where-Object {{ $_.name -like 'chiaki-ng-win_x64-MSYS2-portable-*.zip' }} | Select-Object -First 1; \
                 if(-not $asset){{ throw 'The player download was not found on GitHub.' }}; \
                 $zip=Join-Path $env:TEMP 'optigods-chiaki-ng.zip'; Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing; \
                 Expand-Archive -Path $zip -DestinationPath '{}' -Force; Remove-Item $zip -Force",
                dir.display().to_string().replace('\'', "''"));
            let mut cmd = std::process::Command::new("powershell");
            cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script]);
            let out = hidden(&mut cmd).output().map_err(|e| format!("Could not start the player download: {e}"))?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr);
                return Err(format!("The player download failed: {}", err.lines().next().unwrap_or("unknown error")));
            }
            if find_player_exe(&dir, 3).is_none() { return Err("The player downloaded but chiaki.exe was not found inside it.".to_string()); }
            Ok(())
        }).await.map_err(|e| format!("Player download worker failed: {e}"))?
    }
    #[cfg(not(windows))]
    { Err("The PlayStation player is available in the Windows app.".to_string()) }
}

/// Opens the player so the console can be registered once.
#[tauri::command]
pub fn gta6_ps_player_open() -> Result<(), String> {
    #[cfg(windows)]
    {
        let exe = find_player_exe(&player_dir(), 3).ok_or("The player is not installed yet.")?;
        std::process::Command::new(&exe).current_dir(exe.parent().unwrap_or(&player_dir())).spawn().map_err(|e| format!("Could not open the player: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    { Err("The PlayStation player is available in the Windows app.".to_string()) }
}

/// Starts the stream for a console that is already paired.
#[tauri::command]
pub async fn gta6_ps_player_start(host: String, nickname: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(move || {
            let exe = find_player_exe(&player_dir(), 3).ok_or("The player is not installed yet.")?;
            let host = host.trim().to_string();
            if host.parse::<IpAddr>().is_err() { return Err("Enter your PlayStation's IP address first.".to_string()); }
            let nickname = nickname.trim().to_string();
            if nickname.is_empty() { return Err("Press Search once so Opti Gods knows your PlayStation's name.".to_string()); }
            let mut child = std::process::Command::new(&exe)
                .current_dir(exe.parent().unwrap_or(&player_dir()))
                .args(["stream", nickname.as_str(), host.as_str(), "--fullscreen"])
                .spawn().map_err(|e| format!("Could not start the player: {e}"))?;
            // A player that closes within a few seconds did not start the stream (unknown console name or not paired).
            std::thread::sleep(Duration::from_secs(5));
            match child.try_wait() {
                Ok(Some(status)) => Err(format!("The player closed right away (exit {}). Pair this PlayStation again, then press Start streaming.", status.code().unwrap_or(-1))),
                _ => Ok(()),
            }
        }).await.map_err(|e| format!("Player start worker failed: {e}"))?
    }
    #[cfg(not(windows))]
    { let _ = (host, nickname); Err("The PlayStation player is available in the Windows app.".to_string()) }
}

/// Strips the title bar and border from the player window and moves it far off screen (still drawn by Windows),
/// so the Opti Gods player can capture just the picture. Prints the window title; exit 3 = no window yet.
#[cfg(windows)]
const PS_WINDOW_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
Add-Type -Namespace OG -Name W -MemberDefinition '
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
[DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
[DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int i, int v);
'
$p = Get-Process -Name chiaki -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { exit 3 }
$h = $p.MainWindowHandle
$style = [OG.W]::GetWindowLong($h, -16)
$style = $style -band (-bnot 0x00CF0000)
[void][OG.W]::SetWindowLong($h, -16, $style)
[void][OG.W]::SetWindowPos($h, [IntPtr]::Zero, -20000, 0, 1920, 1080, 0x74)
Write-Output $p.MainWindowTitle
"#;

/// Starts the player for the Opti Gods GTA 6 player page: no fullscreen, 1080p 60, and the window is moved off
/// screen with no frame, so the page can show its picture (with our hotbar, frame generation and fullscreen).
#[tauri::command]
pub async fn gta6_ps_capture_start(host: String, nickname: String) -> Result<String, String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(move || {
            let exe = find_player_exe(&player_dir(), 3).ok_or("The player is not installed yet.")?;
            let host = host.trim().to_string();
            if host.parse::<IpAddr>().is_err() { return Err("Enter your PlayStation's IP address first.".to_string()); }
            let nickname = nickname.trim().to_string();
            if nickname.is_empty() { return Err("Press Search once so Opti Gods knows your PlayStation's name.".to_string()); }
            // Best effort: ask the player for 1080p at 60 frames a second (its default is lower). Harmless if a name is unknown to it.
            for (k, v) in [("resolution_local", "4"), ("resolution_remote", "4"), ("fps", "60"), ("fps_local", "60"), ("fps_remote", "60")] {
                let mut c = std::process::Command::new("reg");
                hidden(&mut c).args(["add", r"HKCU\Software\Chiaki\Chiaki\settings", "/v", k, "/t", "REG_DWORD", "/d", v, "/f"]);
                let _ = c.output();
            }
            // Only one player at a time.
            { let mut c = std::process::Command::new("taskkill"); hidden(&mut c).args(["/IM", "chiaki.exe", "/F"]); let _ = c.output(); }
            std::thread::sleep(Duration::from_millis(500));
            let mut child = std::process::Command::new(&exe)
                .current_dir(exe.parent().unwrap_or(&player_dir()))
                .args(["stream", nickname.as_str(), host.as_str()])
                .spawn().map_err(|e| format!("Could not start the player: {e}"))?;
            let started = Instant::now();
            let mut last = String::from("the player window did not appear");
            while started.elapsed() < Duration::from_secs(25) {
                std::thread::sleep(Duration::from_millis(700));
                if let Ok(Some(status)) = child.try_wait() {
                    return Err(format!("The player closed right away (exit {}). Pair this PlayStation again, then press Start streaming.", status.code().unwrap_or(-1)));
                }
                let mut c = std::process::Command::new(crate::commands::windows_powershell_executable());
                hidden(&mut c).args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS_WINDOW_SCRIPT]);
                match c.output() {
                    Ok(o) if o.status.success() => return Ok(String::from_utf8_lossy(&o.stdout).trim().to_string()),
                    Ok(o) if o.status.code() == Some(3) => {}
                    Ok(o) => last = format!("window setup failed: {}", String::from_utf8_lossy(&o.stderr).trim()),
                    Err(e) => last = format!("window setup could not run: {e}"),
                }
            }
            Err(format!("Could not prepare the player window ({last})."))
        }).await.map_err(|e| format!("Player start worker failed: {e}"))?
    }
    #[cfg(not(windows))]
    { let _ = (host, nickname); Err("The PlayStation player is available in the Windows app.".to_string()) }
}

/// Closes the PlayStation player (the Opti Gods page stopped streaming).
#[tauri::command]
pub fn gta6_ps_capture_stop() -> Result<(), String> {
    #[cfg(windows)]
    { stop_player_blocking(); Ok(()) }
    #[cfg(not(windows))]
    { Err("The PlayStation player is available in the Windows app.".to_string()) }
}

/// Also called when Opti Gods exits, so a hidden player never keeps streaming (and playing sound) on its own.
#[cfg(windows)]
pub fn stop_player_blocking() {
    let mut c = std::process::Command::new("taskkill");
    hidden(&mut c).args(["/IM", "chiaki.exe", "/F"]);
    let _ = c.output();
}

/// GTA 6 tab Gaming Mode: tells the Gaming Mode agent to treat the Opti Gods window as the game.
#[tauri::command]
pub fn gta6_gaming_focus(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let flag = crate::commands::gaming_mode::data_dir().join("gta6-app");
        if on {
            let exe = std::env::current_exe().map_err(|e| format!("Could not find the Opti Gods program: {e}"))?;
            let name = exe.file_name().and_then(|n| n.to_str()).ok_or("Opti Gods program name is unreadable.")?.to_string();
            if let Some(dir) = flag.parent() { std::fs::create_dir_all(dir).map_err(|e| format!("Could not prepare Gaming Mode folder: {e}"))?; }
            std::fs::write(&flag, name).map_err(|e| format!("Could not save the GTA 6 Gaming Mode flag: {e}"))
        } else {
            match std::fs::remove_file(&flag) { Ok(()) => Ok(()), Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()), Err(e) => Err(format!("Could not clear the GTA 6 Gaming Mode flag: {e}")) }
        }
    }
    #[cfg(not(windows))]
    { let _ = on; Err("Gaming Mode is available in the Windows app.".to_string()) }
}
