import type { Gta6LayerSettings } from "@/lib/tauri-bridge";
import type { Gta6Stats } from "@/components/gta6-xhome-player";

const METHOD_NAMES = ["Blend", "Motion-aware", "Motion tracking"];

/** Frame rate and pacing panel under the picture (outside fullscreen), so the numbers never cover the game. */
export function Gta6StatsPanel({ st, s }: { st: Gta6Stats; s: Gta6LayerSettings }) {
  const still = st.fps === 0 && st.sent > 0;
  // Pacing: how evenly frames reach the screen. Wobble under 10% of the frame time looks even.
  const ratio = st.ftMs ? st.jitterMs / st.ftMs : 0;
  const pacing = !st.ftMs ? "Measuring" : ratio < 0.1 ? "Even" : ratio < 0.25 ? "Slightly uneven" : "Uneven";
  const pacingColor = !st.ftMs ? "#ffffff99" : ratio < 0.1 ? "#3ee07a" : ratio < 0.25 ? "#ffcf3d" : "#ff5a6a";
  const fg = !s.enabled ? "Layer off" : s.vsr && s.mult <= 1 ? "Off (RTX upscaling only)" : s.vsr && st.rtx !== "fg" ? "RTX only (RTX + frame gen could not start)" : st.eff > 1 ? `${st.eff}x ${METHOD_NAMES[s.method] ?? ""}${st.eff < s.mult ? ` (${s.mult}x capped to ${st.hz} Hz)` : ""}` : "Off";
  const up = st.src && st.src === st.dst ? "No upscaling" : s.vsr ? (st.rtx === "fg" ? "Opti Gods frame gen → NVIDIA RTX" : "NVIDIA RTX") : s.enabled ? "Opti Gods" : "Windows stretch";
  const Cell = ({ label, value, color, testId }: { label: string; value: string; color?: string; testId: string }) => (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-wider text-white/50">{label}</div>
      <div className="truncate text-sm font-bold" style={{ color: color ?? "#fff" }} data-testid={testId}>{value}</div>
    </div>
  );
  return (
    <div className="shrink-0 grid grid-cols-2 gap-3 rounded-2xl px-4 py-2.5 sm:grid-cols-[auto_1fr_1fr]" data-testid="gta6-stats-panel"
      style={{ background: "rgba(255,255,255,.04)", border: "1px solid rgba(180,92,255,.35)", fontFamily: "Consolas, monospace" }}>
      <div className="pr-3 sm:border-r sm:border-white/10">
        <div className="text-[10px] uppercase tracking-wider text-white/50">Frame rate</div>
        <div className="text-2xl font-black leading-none text-[#ff9a3d]" data-testid="text-gta6-panel-fps">{still ? "Still" : st.out}<span className="ml-1 text-xs text-white/60">FPS</span></div>
        <div className="mt-0.5 text-[10px] text-white/60">{st.fast && st.out > st.hz ? `uncapped · screen shows up to ${st.hz}` : `${st.hz} Hz screen`}</div>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Cell label="Game" value={`${st.fps} FPS`} testId="text-gta6-panel-game" />
        <Cell label="1% low" value={st.low ? st.low.toFixed(0) : "–"} testId="text-gta6-panel-low" />
        <Cell label="Frame gen" value={fg} testId="text-gta6-panel-fg" />
      </div>
      <div className="col-span-2 grid grid-cols-3 gap-3 sm:col-span-1">
        <Cell label={`Pacing ${s.pace ? "ON" : "OFF"}`} value={pacing} color={pacingColor} testId="text-gta6-panel-pacing" />
        <Cell label="Frame time" value={st.ftMs ? `${st.ftMs.toFixed(1)} ± ${st.jitterMs.toFixed(1)} ms` : "–"} testId="text-gta6-panel-ft" />
        <Cell label={st.src ? `${st.src} → ${st.dst || "?"}` : "Picture"} value={up} testId="text-gta6-panel-up" />
      </div>
    </div>
  );
}
