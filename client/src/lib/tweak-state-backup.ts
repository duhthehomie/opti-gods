/**
 * AppData copies of the tweak queue's memory (5.2.159). Clearing WebView2 browsing data once wiped the
 * "can't apply on this PC" list, so permanent skips were queued again. Every write to these keys is
 * also saved natively; at startup a missing key is restored from AppData before anything is scored.
 */
// Uses the injected Tauri bridge directly (no @tauri-apps/api in the web bundle; no import cycle with tauri-bridge).
type Internals = { invoke: <R>(c: string, a?: unknown) => Promise<R> };
const internals = () => (window as unknown as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;
const invoke = <R,>(cmd: string, args: Record<string, unknown>): Promise<R> => {
  const t = internals();
  return t ? t.invoke<R>(cmd, args) : Promise.reject(new Error("not the Windows app"));
};

const BACKED_UP: Record<string, string> = {
  "optigods-not-applicable-tweaks": "not-applicable",
  "optigods-not-applicable-seen": "not-applicable-seen",
  "optigods-native-run-state": "run-state",
};

const native = () => typeof window !== "undefined" && Boolean(internals());

/** Mirror one localStorage value into AppData (best effort, never blocks the caller). */
export function backupTweakState(key: string, json: string): void {
  const name = BACKED_UP[key];
  if (!name || !native()) return;
  void invoke("og_state_save", { name, json }).catch((e: unknown) => console.warn(`tweak state backup ${name}: ${String(e)}`));
}

/** Restore any backed-up key that localStorage lost. Call before the app renders. */
export async function restoreTweakState(): Promise<void> {
  if (!native()) return;
  await Promise.all(Object.entries(BACKED_UP).map(async ([key, name]) => {
    try {
      if (localStorage.getItem(key)) return;
      const json = await invoke<string | null>("og_state_load", { name });
      if (!json) return;
      JSON.parse(json);
      localStorage.setItem(key, json);
      console.info(`tweak state restored from AppData: ${name}`);
    } catch (e) { console.warn(`tweak state restore ${name}: ${String(e)}`); }
  }));
}
