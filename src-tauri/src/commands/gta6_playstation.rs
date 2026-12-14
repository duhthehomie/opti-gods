//! PlayStation setup helpers for the GTA 6 tab. Only host discovery lives here;
//! it sends the same UDP "SRCH" probe the PlayStation Remote Play apps send and
//! reports which consoles answer. It changes nothing on the console.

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
