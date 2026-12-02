//! Xbox sign-in by code for the GTA 6 tab: the user opens microsoft.com/link on any device and types
//! the code shown in Opti Gods. The password is never seen by this app. Only the refresh token and
//! the gamertag are saved (Windows Credential Manager).
//!
//! This is the first step of an own Xbox client. Streaming from the console is NOT part of it yet.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const CLIENT_ID: &str = "1f907974-e22b-4810-a9de-d9647380c97e";
const SCOPE: &str = "xboxlive.signin openid profile offline_access";
const DEVICE_CODE_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
const TOKEN_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const KEYRING_SERVICE: &str = "OptiGodsXbox";
const KEYRING_ACCOUNT: &str = "session";
/// Bumped for every new code or sign-out so an older polling loop stops itself.
static FLOW: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Deserialize, Clone, Default)]
struct Saved { refresh_token: String, gamertag: String, picture: String }

#[derive(Serialize, Clone)]
pub struct XboxCode { pub user_code: String, pub verification_uri: String, pub expires_in: u64 }

#[derive(Serialize, Clone, Default)]
pub struct XboxAuthState { pub signed_in: bool, pub gamertag: String, pub picture: String, pub error: String }

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder().timeout(Duration::from_secs(30)).build().map_err(|e| format!("Could not start the network client: {e}"))
}
fn entry() -> Result<keyring::Entry, String> { keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).map_err(|e| format!("Windows credential store unavailable: {e}")) }
fn load() -> Option<Saved> { serde_json::from_str(&entry().ok()?.get_password().ok()?).ok() }
fn store(s: &Saved) -> Result<(), String> {
    entry()?.set_password(&serde_json::to_string(s).map_err(|e| e.to_string())?).map_err(|e| format!("Could not save the Xbox login: {e}"))
}

async fn post_form(c: &reqwest::Client, url: &str, form: &[(&str, &str)]) -> Result<(u16, serde_json::Value), String> {
    let body = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(form.iter()).finish();
    let r = c.post(url).header("Content-Type", "application/x-www-form-urlencoded").body(body).send().await.map_err(|e| format!("Network error talking to Microsoft: {e}"))?;
    let code = r.status().as_u16();
    Ok((code, r.json::<serde_json::Value>().await.unwrap_or(serde_json::Value::Null)))
}
async fn post_json(c: &reqwest::Client, url: &str, body: serde_json::Value) -> Result<serde_json::Value, String> {
    let r = c.post(url).header("x-xbl-contract-version", "1").header("Accept", "application/json").json(&body).send().await.map_err(|e| format!("Network error talking to Xbox: {e}"))?;
    let status = r.status();
    let v = r.json::<serde_json::Value>().await.unwrap_or(serde_json::Value::Null);
    if !status.is_success() {
        let xerr = v.get("XErr").and_then(|x| x.as_u64());
        return Err(match xerr {
            Some(2148916233) => "This Microsoft account has no Xbox profile. Create one at xbox.com first.".to_string(),
            Some(2148916238) => "This is a child account; an adult must add it to a Microsoft family first.".to_string(),
            Some(2148916235) => "Xbox Live is not available in your country.".to_string(),
            _ => format!("Xbox sign-in was refused (HTTP {} {}).", status.as_u16(), xerr.map(|x| format!("code {x}")).unwrap_or_default()),
        });
    }
    Ok(v)
}

/// Turns a Microsoft access token into Xbox Live identity: (gamertag, profile picture).
async fn xbox_identity(c: &reqwest::Client, access_token: &str) -> Result<(String, String), String> {
    let user = post_json(c, "https://user.auth.xboxlive.com/user/authenticate", serde_json::json!({
        "Properties": { "AuthMethod": "RPS", "SiteName": "user.auth.xboxlive.com", "RpsTicket": format!("d={access_token}") },
        "RelyingParty": "http://auth.xboxlive.com", "TokenType": "JWT" })).await?;
    let user_token = user.get("Token").and_then(|t| t.as_str()).ok_or("Xbox did not return a user token.")?;
    let xsts = post_json(c, "https://xsts.auth.xboxlive.com/xsts/authorize", serde_json::json!({
        "Properties": { "SandboxId": "RETAIL", "UserTokens": [user_token] },
        "RelyingParty": "http://xboxlive.com", "TokenType": "JWT" })).await?;
    let token = xsts.get("Token").and_then(|t| t.as_str()).ok_or("Xbox did not return an access token.")?;
    let claim = xsts.pointer("/DisplayClaims/xui/0").cloned().unwrap_or(serde_json::Value::Null);
    let uhs = claim.get("uhs").and_then(|t| t.as_str()).ok_or("Xbox did not return a user hash.")?;
    let mut gamertag = claim.get("gtg").and_then(|t| t.as_str()).unwrap_or("").to_string();
    let mut picture = String::new();
    // Profile details are a nice-to-have: a failure here must not fail the sign-in.
    if let Ok(r) = c.get("https://profile.xboxlive.com/users/me/profile/settings?settings=Gamertag,GameDisplayPicRaw")
        .header("Authorization", format!("XBL3.0 x={uhs};{token}")).header("x-xbl-contract-version", "2").send().await {
        if let Ok(v) = r.json::<serde_json::Value>().await {
            if let Some(list) = v.pointer("/profileUsers/0/settings").and_then(|s| s.as_array()) {
                for item in list {
                    let (id, val) = (item.get("id").and_then(|x| x.as_str()).unwrap_or(""), item.get("value").and_then(|x| x.as_str()).unwrap_or(""));
                    if id == "Gamertag" && !val.is_empty() { gamertag = val.to_string(); }
                    if id == "GameDisplayPicRaw" { picture = val.to_string(); }
                }
            }
        }
    }
    if gamertag.is_empty() { gamertag = "Xbox player".to_string(); }
    Ok((gamertag, picture))
}

fn emit(app: &AppHandle, s: XboxAuthState) { let _ = app.emit("optigods:xbox-auth", s); }

/// Asks Microsoft for a sign-in code and starts waiting for the user to enter it.
#[tauri::command]
pub async fn gta6_xbox_code_start(app: AppHandle) -> Result<XboxCode, String> {
    let c = client()?;
    let (status, v) = post_form(&c, DEVICE_CODE_URL, &[("client_id", CLIENT_ID), ("scope", SCOPE)]).await?;
    if status != 200 {
        return Err(format!("Microsoft would not give a sign-in code (HTTP {status}): {}", v.get("error_description").and_then(|x| x.as_str()).unwrap_or("no details")));
    }
    let device_code = v.get("device_code").and_then(|x| x.as_str()).ok_or("Microsoft sent no device code.")?.to_string();
    let user_code = v.get("user_code").and_then(|x| x.as_str()).ok_or("Microsoft sent no user code.")?.to_string();
    let verification_uri = v.get("verification_uri").and_then(|x| x.as_str()).unwrap_or("https://www.microsoft.com/link").to_string();
    let expires_in = v.get("expires_in").and_then(|x| x.as_u64()).unwrap_or(900);
    let mut interval = v.get("interval").and_then(|x| x.as_u64()).unwrap_or(5).max(2);
    let my = FLOW.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        let started = std::time::Instant::now();
        let fail = |app: &AppHandle, text: String| emit(app, XboxAuthState { error: text, ..Default::default() });
        loop {
            tokio::time::sleep(Duration::from_secs(interval)).await;
            if FLOW.load(Ordering::SeqCst) != my { return; }
            if started.elapsed().as_secs() > expires_in { return fail(&app, "The code expired. Press Sign in for a new one.".into()); }
            let c = match client() { Ok(c) => c, Err(e) => return fail(&app, e) };
            let (status, v) = match post_form(&c, TOKEN_URL, &[("grant_type", "urn:ietf:params:oauth:grant-type:device_code"), ("device_code", &device_code), ("client_id", CLIENT_ID)]).await {
                Ok(x) => x, Err(e) => { log::warn!("[xbox] poll: {e}"); continue; }
            };
            if status == 200 {
                let access = v.get("access_token").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let refresh = v.get("refresh_token").and_then(|x| x.as_str()).unwrap_or("").to_string();
                if access.is_empty() { return fail(&app, "Microsoft signed you in but sent no access token.".into()); }
                return match xbox_identity(&c, &access).await {
                    Ok((gamertag, picture)) => {
                        if let Err(e) = store(&Saved { refresh_token: refresh, gamertag: gamertag.clone(), picture: picture.clone() }) { return fail(&app, e); }
                        emit(&app, XboxAuthState { signed_in: true, gamertag, picture, error: String::new() });
                    }
                    Err(e) => fail(&app, e),
                };
            }
            match v.get("error").and_then(|x| x.as_str()).unwrap_or("") {
                "authorization_pending" => {}
                "slow_down" => interval += 5,
                "authorization_declined" => return fail(&app, "Sign-in was cancelled on the Microsoft page.".into()),
                "expired_token" => return fail(&app, "The code expired. Press Sign in for a new one.".into()),
                other => return fail(&app, format!("Microsoft sign-in failed ({other}): {}", v.get("error_description").and_then(|x| x.as_str()).unwrap_or(""))),
            }
        }
    });
    Ok(XboxCode { user_code, verification_uri, expires_in })
}

/// What is saved on this PC. No network call: the saved gamertag and picture only.
#[tauri::command]
pub fn gta6_xbox_status() -> XboxAuthState {
    match load() { Some(s) => XboxAuthState { signed_in: true, gamertag: s.gamertag, picture: s.picture, error: String::new() }, None => XboxAuthState::default() }
}

/// Stops any waiting code and removes the saved Xbox login from this PC.
#[tauri::command]
pub fn gta6_xbox_signout() -> Result<(), String> {
    FLOW.fetch_add(1, Ordering::SeqCst);
    match entry()?.delete_credential() { Ok(()) => Ok(()), Err(keyring::Error::NoEntry) => Ok(()), Err(e) => Err(format!("Could not remove the saved Xbox login: {e}")) }
}
