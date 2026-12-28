import { useEffect } from "react";
import {
  getProcessReducerModeStatus,
  isNative,
  requestProcessClose,
  scanProcessReducer,
  type ProcessReducerItem,
} from "@/lib/tauri-bridge";

export interface BackgroundProcessEvent {
  timestamp: string;
  pid: number;
  name: string;
  path: string;
  ok: boolean;
  message: string;
}

export const PROCESS_REDUCER_LOG_KEY = "og-process-reducer-events-v1";
const LOG_UPDATED_EVENT = "og-process-reducer-log-updated";
const MODE_CHANGED_EVENT = "og-process-reducer-mode-changed";

function appendEvents(events: BackgroundProcessEvent[]) {
  if (!events.length) return;
  try {
    const previous = JSON.parse(localStorage.getItem(PROCESS_REDUCER_LOG_KEY) || "[]");
    const safePrevious = Array.isArray(previous) ? previous as BackgroundProcessEvent[] : [];
    const next = [...safePrevious, ...events].slice(-100);
    localStorage.setItem(PROCESS_REDUCER_LOG_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(LOG_UPDATED_EVENT, { detail: next }));
  } catch {
    // Process decisions still happen if the optional in-app log cannot persist.
  }
}

export function readProcessReducerEvents(): BackgroundProcessEvent[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROCESS_REDUCER_LOG_KEY) || "[]");
    return Array.isArray(parsed) ? parsed as BackgroundProcessEvent[] : [];
  } catch {
    return [];
  }
}

export function subscribeProcessReducerEvents(callback: (events: BackgroundProcessEvent[]) => void) {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<BackgroundProcessEvent[]>).detail;
    callback(Array.isArray(detail) ? detail : readProcessReducerEvents());
  };
  window.addEventListener(LOG_UPDATED_EVENT, listener);
  return () => window.removeEventListener(LOG_UPDATED_EVENT, listener);
}

export function notifyProcessReducerModeChanged() {
  window.dispatchEvent(new Event(MODE_CHANGED_EVENT));
}

export function ProcessReducerBackgroundMonitor() {
  const native = isNative();

  useEffect(() => {
    if (!native) return;
    let stopped = false;
    let running = false;
    const lastAttemptAt = new Map<number, number>();

    const runPass = async () => {
      if (stopped || running) return;
      running = true;
      try {
        const mode = await getProcessReducerModeStatus();
        if (!mode.enabled) return;
        const snapshot = await scanProcessReducer();
        const now = Date.now();
        const targets = snapshot.processes.filter((process: ProcessReducerItem) =>
          process.can_close
          && process.background_mode_auto
          && now - (lastAttemptAt.get(process.pid) ?? 0) >= 60_000,
        );
        if (!targets.length) return;

        const results = await Promise.all(targets.map(async (process) => {
          lastAttemptAt.set(process.pid, Date.now());
          try {
            const result = await requestProcessClose(process);
            return {
              timestamp: new Date().toISOString(),
              pid: process.pid,
              name: process.name,
              path: process.image_path ?? "",
              ok: result.ok,
              message: result.message,
            } satisfies BackgroundProcessEvent;
          } catch (error) {
            return {
              timestamp: new Date().toISOString(),
              pid: process.pid,
              name: process.name,
              path: process.image_path ?? "",
              ok: false,
              message: error instanceof Error ? error.message : "Windows could not close this process.",
            } satisfies BackgroundProcessEvent;
          }
        }));
        appendEvents(results);
      } catch (error) {
        appendEvents([{
          timestamp: new Date().toISOString(),
          pid: 0,
          name: "Background monitor",
          path: "",
          ok: false,
          message: error instanceof Error ? error.message : "The process monitor could not complete its scan.",
        }]);
      } finally {
        running = false;
      }
    };

    const onModeChange = () => { void runPass(); };
    window.addEventListener(MODE_CHANGED_EVENT, onModeChange);
    void runPass();
    const timer = window.setInterval(() => { void runPass(); }, 15_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener(MODE_CHANGED_EVENT, onModeChange);
    };
  }, [native]);

  return null;
}
