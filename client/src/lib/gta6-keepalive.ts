import { useSyncExternalStore } from "react";

// 5.2.173: while the GTA 6 tab is streaming, the page stays mounted when the user opens another Opti Gods tab, so the
// Xbox stream is not closed. App.tsx reads this to keep it; the GTA 6 page sets it while its own player is playing.
let live = false;
const subs = new Set<() => void>();
export function setGta6Live(on: boolean) {
  if (live === on) return;
  live = on;
  subs.forEach((f) => f());
}
export function useGta6Live() {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => live);
}
