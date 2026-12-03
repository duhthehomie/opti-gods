// AMD Fluid Motion Frames (AFMF, AMD's driver frame generation) for the GTA 6 tab.
//
// Opti Gods makes its own frames in the GTA 6 player; AFMF on top of that stacks two frame generators
// (smearing and uneven pacing). On AMD PCs the tab turns the global AFMF setting off while a stream
// runs and puts the user's own value back afterwards, like NVIDIA Smooth Motion.
//
// Uses AMD's ADLX library (amdadlx64.dll, installed with the AMD driver) through its C interface:
// IADLXSystem::Get3DSettingsServices -> QueryInterface("IADLX3DSettingsServices1")
// -> GetAMDFluidMotionFrames -> IsSupported / IsEnabled / SetEnabled.
// Vtable orders are from the ADLX SDK headers (ISystem.h, I3DSettings1.h).

#[cfg(windows)]
mod adlx {
    use std::ffi::c_void;

    type AdlxResult = i32;
    const ADLX_OK: AdlxResult = 0;
    const ADLX_ALREADY_ENABLED: AdlxResult = 1;
    const ADLX_ALREADY_INITIALIZED: AdlxResult = 2;
    fn ok(r: AdlxResult) -> bool { r == ADLX_OK || r == ADLX_ALREADY_ENABLED || r == ADLX_ALREADY_INITIALIZED }

    type QueryFullVersionFn = unsafe extern "C" fn(*mut u64) -> AdlxResult;
    type InitializeFn = unsafe extern "C" fn(u64, *mut *mut c_void) -> AdlxResult;
    type TerminateFn = unsafe extern "C" fn() -> AdlxResult;

    // Every ADLX C interface is { const Vtbl* pVtbl }; methods are __stdcall ("system").
    unsafe fn vtbl(obj: *mut c_void) -> *const *const c_void { *(obj as *const *const *const c_void) }
    unsafe fn method(obj: *mut c_void, index: usize) -> *const c_void { *vtbl(obj).add(index) }

    // IADLXSystem (not reference counted)
    const SYSTEM_GET_3D_SETTINGS_SERVICES: usize = 7;
    // IADLXInterface base (Acquire, Release, QueryInterface)
    const IFACE_RELEASE: usize = 1;
    const IFACE_QUERY_INTERFACE: usize = 2;
    // IADLX3DSettingsServices1
    const SERVICES1_GET_AFMF: usize = 17;
    // IADLX3DAMDFluidMotionFrames
    const AFMF_IS_SUPPORTED: usize = 3;
    const AFMF_IS_ENABLED: usize = 4;
    const AFMF_SET_ENABLED: usize = 5;

    type GetObjFn = unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> AdlxResult;
    type QueryFn = unsafe extern "system" fn(*mut c_void, *const u16, *mut *mut c_void) -> AdlxResult;
    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> i32;
    type GetBoolFn = unsafe extern "system" fn(*mut c_void, *mut u8) -> AdlxResult;
    type SetBoolFn = unsafe extern "system" fn(*mut c_void, u8) -> AdlxResult;

    struct Released(*mut c_void);
    impl Drop for Released {
        fn drop(&mut self) {
            if !self.0.is_null() { unsafe { let f: ReleaseFn = std::mem::transmute(method(self.0, IFACE_RELEASE)); f(self.0); } }
        }
    }

    /// set = None reads. Ok(None) = no AMD driver library, or AFMF is not supported on this PC/driver.
    pub fn afmf(set: Option<bool>) -> Result<Option<bool>, String> {
        // Only present on PCs with an AMD driver; anything else is "no AFMF here".
        let lib = match unsafe { libloading::Library::new("amdadlx64.dll") } { Ok(l) => l, Err(_) => return Ok(None) };
        unsafe {
            let query: libloading::Symbol<QueryFullVersionFn> = match lib.get(b"ADLXQueryFullVersion\0") { Ok(f) => f, Err(_) => return Ok(None) };
            let init: libloading::Symbol<InitializeFn> = lib.get(b"ADLXInitialize\0").map_err(|e| format!("AMD driver library has no ADLXInitialize: {e}"))?;
            let term: libloading::Symbol<TerminateFn> = lib.get(b"ADLXTerminate\0").map_err(|e| format!("AMD driver library has no ADLXTerminate: {e}"))?;
            let mut version = 0u64;
            let r = query(&mut version);
            if !ok(r) { return Err(format!("AMD driver library version check failed (code {r})")); }
            let mut system: *mut c_void = std::ptr::null_mut();
            let r = init(version, &mut system);
            if !ok(r) || system.is_null() { return Err(format!("AMD driver library did not start (code {r}); update the AMD driver")); }
            let result = (|| -> Result<Option<bool>, String> {
                let mut svc: *mut c_void = std::ptr::null_mut();
                let get3d: GetObjFn = std::mem::transmute(method(system, SYSTEM_GET_3D_SETTINGS_SERVICES));
                let r = get3d(system, &mut svc);
                if !ok(r) || svc.is_null() { return Ok(None); }
                let _svc = Released(svc);
                let iid: Vec<u16> = "IADLX3DSettingsServices1\0".encode_utf16().collect();
                let mut svc1: *mut c_void = std::ptr::null_mut();
                let qi: QueryFn = std::mem::transmute(method(svc, IFACE_QUERY_INTERFACE));
                let r = qi(svc, iid.as_ptr(), &mut svc1);
                if !ok(r) || svc1.is_null() { return Ok(None); } // driver too old for AFMF control
                let _svc1 = Released(svc1);
                let mut afmf: *mut c_void = std::ptr::null_mut();
                let get_afmf: GetObjFn = std::mem::transmute(method(svc1, SERVICES1_GET_AFMF));
                let r = get_afmf(svc1, &mut afmf);
                if !ok(r) || afmf.is_null() { return Ok(None); }
                let _afmf = Released(afmf);
                let mut supported = 0u8;
                let is_sup: GetBoolFn = std::mem::transmute(method(afmf, AFMF_IS_SUPPORTED));
                if !ok(is_sup(afmf, &mut supported)) || supported == 0 { return Ok(None); }
                if let Some(on) = set {
                    let set_en: SetBoolFn = std::mem::transmute(method(afmf, AFMF_SET_ENABLED));
                    let r = set_en(afmf, u8::from(on));
                    if !ok(r) { return Err(format!("The AMD driver refused the AFMF change (code {r})")); }
                }
                let mut enabled = 0u8;
                let is_en: GetBoolFn = std::mem::transmute(method(afmf, AFMF_IS_ENABLED));
                let r = is_en(afmf, &mut enabled);
                if !ok(r) { return Err(format!("Could not read AFMF from the AMD driver (code {r})")); }
                Ok(Some(enabled != 0))
            })();
            term();
            result
        }
    }
}

#[cfg(windows)]
fn saved_path() -> Option<std::path::PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|d| std::path::PathBuf::from(d).join("gg.optigods.desktop").join("amd-afmf-restore.txt"))
}

/// Puts AFMF back on if Opti Gods turned it off (stream ended, tab left, app exit, or a crash last time).
/// Ok(None) = nothing was saved.
#[cfg(windows)]
pub fn afmf_restore_blocking() -> Result<Option<bool>, String> {
    let Some(path) = saved_path() else { return Ok(None) };
    if !path.exists() { return Ok(None); }
    let got = adlx::afmf(Some(true)).map_err(|e| format!("Could not turn AMD Fluid Motion Frames back on ({e}). Turn it on in AMD Software: Gaming, Graphics, AMD Fluid Motion Frames."))?;
    let _ = std::fs::remove_file(&path);
    Ok(got)
}

/// Starting a stream on an AMD PC: AFMF off while Opti Gods frame gen runs.
/// Returns Some(true) when AFMF was on and was turned off (it is turned back on later), Some(false) when it
/// was already off, None when this PC has no AFMF to control.
#[tauri::command]
pub async fn amd_afmf_off_for_stream() -> Result<Option<bool>, String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(|| {
            let Some(path) = saved_path() else { return Ok(None) };
            if path.exists() { // already turned off by an earlier stream that was not restored yet
                return adlx::afmf(Some(false)).map(|g| g.map(|_| true));
            }
            match adlx::afmf(None)? {
                None => Ok(None),
                Some(false) => Ok(Some(false)),
                Some(true) => {
                    if let Some(dir) = path.parent() { let _ = std::fs::create_dir_all(dir); }
                    std::fs::write(&path, "1").map_err(|e| format!("Could not save the AFMF setting, so it was not changed: {e}"))?;
                    match adlx::afmf(Some(false)) {
                        Ok(Some(false)) => Ok(Some(true)),
                        Ok(_) => { let _ = std::fs::remove_file(&path); Err("The AMD driver did not keep AFMF off.".into()) }
                        Err(e) => { let _ = std::fs::remove_file(&path); Err(e) }
                    }
                }
            }
        }).await.map_err(|e| format!("AFMF task failed: {e}"))?
    }
    #[cfg(not(windows))]
    { Ok(None) }
}

#[tauri::command]
pub async fn amd_afmf_restore() -> Result<Option<bool>, String> {
    #[cfg(windows)]
    { tokio::task::spawn_blocking(afmf_restore_blocking).await.map_err(|e| format!("AFMF restore failed: {e}"))? }
    #[cfg(not(windows))]
    { Ok(None) }
}
