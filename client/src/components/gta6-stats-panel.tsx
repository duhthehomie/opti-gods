import type { Gta6LayerSettings } from "@/lib/tauri-bridge";
import type { Gta6Stats } from "@/components/gta6-xhome-player";
import { mixName, mixOf } from "@/lib/gta6-framegen";
import { UNCAPPED, uncappedTip } from "@/components/gta6-xhome-player";

/** Frame rate and pacing box next to or under the picture (outside fullscreen), so the numbers never cover the game. */
export function Gta6StatsPanel({ st, s, side, source = "Xbox", unc: uncRun = false, scr = null }: { st: Gta6Stats; s: Gta6LayerSettings; side?: boolean; source?: "Xbox" | "PlayStation"; unc?: boolean; scr?: { shown: number; tearing: boolean } | null }) {
  const still = st.fps === 0 && st.sent > 0;
  // Pacing: how evenly frames reach the screen. Wobble under 10% of the frame time looks even.
  const ratio = st.ftMs ? st.jitterMs / st.ftMs : 0;
  const pacing = !st.ftMs ? "Measuring" : ratio < 0.1 ? "Even" : ratio < 0.25 ? "Slightly uneven" : "Uneven";
  const pacingColor = !st.ftMs ? "#ffffff99" : ratio < 0.1 ? "#3ee07a" : ratio < 0.25 ? "#ffcf3d" : "#ff5a6a";
  const v2 = st.eng === "v2";
  const fg = !s.enabled ? "Layer off" : s.vsr && s.mult === 1 ? "Off (RTX upscaling only)" : s.vsr && st.rtx !== "fg" ? "RTX only (RTX + frame gen could not start)" : st.eff > 1
    ? (v2 ? `v2 ${s.mult === 0 ? "Match screen" : s.mult === UNCAPPED ? "Uncapped" : `${s.mult}x cap`} (${st.eff}x)` : `${st.eff}x ${mixName(mixOf(s))}${s.mult > 1 && st.eff < s.mult ? ` (${s.mult}x capped to ${st.hz} Hz)` : ""}`) : "Off";
  const up = st.src && st.src === st.dst ? "No upscaling" : s.vsr ? (st.rtx === "fg" ? "Opti Gods frame gen → NVIDIA RTX" : "NVIDIA RTX") : s.enabled ? "Opti Gods" : "Windows stretch";
  const unc = (s.mult | 0) === UNCAPPED, fgMade = st.eff > 1;
  const rows: { label: string; value: string; color?: string; testId: string; tip?: string }[] = [
    ...(fgMade ? [
      { label: "Made with Framegen", value: `${st.out} FPS`, testId: "text-gta6-panel-made", tip: uncRun ? "Uncapped: frames sent to Windows each second, counted like a game's FPS counter" : unc ? uncappedTip(st.hz) : "Frames Opti Gods frame gen makes each second" },
    ] : []),
    // Uncapped: how many of those Windows really showed, from the last Screen check (PresentMon).
    ...(uncRun ? [{ label: "Reached the screen", value: scr ? `${scr.shown}/s (${scr.tearing ? "tearing on" : "no tearing"})` : "press Screen check", testId: "text-gta6-panel-reached", tip: "From the last Screen check: frames Windows really put on the screen" }] : []),
    // The console's own raw game frames (before frame gen).
    { label: `From ${source}`, value: `${st.fps} FPS`, testId: "text-gta6-panel-game", tip: `Raw game frames coming from your ${source}, before Opti Gods frame gen` },
    { label: "1% low", value: st.low ? st.low.toFixed(0) : "–", testId: "text-gta6-panel-low" },
    ...(st.busy ? [{ label: "Network", value: `Busy, smoothing +${st.busy} ms`, color: "#ffcf3d", testId: "text-gta6-panel-busy", tip: "Something else is using your connection (a download?). Opti Gods holds a little more video so late frames play evenly instead of freezing. Turns off by itself after 45 s without a freeze." }] : []),
    { label: "Frame gen", value: fg, testId: "text-gta6-panel-fg" },
    { label: v2 ? "Pacing v2" : `Pacing ${s.pace ? "ON" : "OFF"}`, value: pacing, color: pacingColor, testId: "text-gta6-panel-pacing" },
    { label: "Frame time", value: st.ftMs ? `${st.ftMs.toFixed(1)} ± ${st.jitterMs.toFixed(1)} ms` : "–", testId: "text-gta6-panel-ft" },
    ...(v2 && st.latMs ? [{ label: "Added delay", value: `≈ ${Math.round(st.latMs)} ms`, color: st.latMs <= 45 ? "#3ee07a" : st.latMs <= 65 ? "#ffcf3d" : "#ff5a6a", testId: "text-gta6-panel-delay", tip: "Estimate of what Opti Gods adds. Green up to 45 ms, yellow up to 65 ms. Does not include the game, the Xbox, the network or your screen." }] : []),
    ...(v2 && st.eff > 1 ? [
      { label: "Quality", value: st.q < 0 ? "Manual" : `L${st.q}`, testId: "text-gta6-panel-quality" },
      { label: "Strength", value: `${Math.round(st.str * 100)}%${st.cut ? "  CUT" : ""}`, color: st.cut ? "#ff4fa3" : undefined, testId: "text-gta6-panel-strength" },
    ] : []),
    { label: st.src ? `${st.src} → ${st.dst || "?"}` : "Picture", value: up, testId: "text-gta6-panel-up" },
  ];
  // More frames than the screen can show (and not Uncapped): NVIDIA Smooth Motion or AMD AFMF is likely generating on top.
  const stacking = st.hz > 0 && st.out > st.hz * 1.1 && (s.mult | 0) !== UNCAPPED;
  if (stacking) rows.push({ label: "Warning", value: "Driver frame gen may be stacking", color: "#ffcf3d", testId: "text-gta6-panel-stacking" });
  // Compact box: beside the picture when the window has room on the side, otherwise one short row under it.
  return (
    <div className={side ? "w-[210px] rounded-xl px-3 py-2 space-y-1" : "shrink-0 self-center flex flex-wrap items-center justify-center gap-x-4 gap-y-1 rounded-xl px-3 py-1.5 max-w-full"} data-testid="gta6-stats-panel"
      style={{ background: "rgba(29,0,46,.85)", border: "1px solid rgba(180,92,255,.35)", fontFamily: "Consolas, monospace" }}>
      <div className={side ? "flex items-baseline justify-between" : "flex items-baseline gap-1.5"}>
        <span className="text-lg font-black leading-none text-[#ff9a3d]" data-testid="text-gta6-panel-fps">{still ? "Still" : st.out}<span className="ml-1 text-[10px] text-white/60">FPS</span></span>
        <span className="text-[10px] text-white/60">{`${st.hz} Hz screen`}</span>
      </div>
      {rows.map(r => (
        <div key={r.testId} title={r.tip} className={side ? "flex items-baseline justify-between gap-2 text-[11px]" : "flex items-baseline gap-1 text-[11px]"}>
          <span className="shrink-0 text-white/50">{r.label}</span>
          <span className={side ? "truncate text-right font-bold" : "font-bold"} title={r.tip ?? r.value} style={{ color: r.color ?? "#fff" }} data-testid={r.testId}>{r.value}</span>
        </div>
      ))}
    </div>
  );
}
