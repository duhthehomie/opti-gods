import { ExternalLink, X } from "lucide-react";
import { openExternal } from "@/lib/tauri-bridge";
import { guard } from "@/lib/gta6-errors";
import { useHardwareInfo } from "@/hooks/use-hardware-info";

/**
 * Real frame generation for the stream. Opti Gods' own layer only blends frames, which smears.
 * Driver-level frame generation (NVIDIA Smooth Motion, AMD Fluid Motion Frames) or a paid
 * third-party app is how users reach high frame rates with less smearing.
 * Whether a driver feature picks up this app's window depends on the driver and is not verified.
 */
export function FrameGenPopup({ onClose }: { onClose: () => void }) {
  const hw = useHardwareInfo();
  const g = `${hw.gpuName} ${hw.gpuVendor}`.toLowerCase();
  const nv = /nvidia|geforce|rtx|gtx/.test(g), amd = /amd|radeon|\brx\b/.test(g);
  const card = (key: string, title: string, mine: boolean, who: string, steps: string[], note: string, link?: { label: string; url: string }) => (
    <div className="rounded-lg border p-3 space-y-1.5" style={{ borderColor: mine ? "rgba(255,90,170,.7)" : "rgba(255,255,255,.12)", background: mine ? "rgba(255,60,150,.08)" : "transparent" }} data-testid={`framegen-${key}`}>
      <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-black text-white">{title}</h3>{mine && <span className="text-[9px] font-bold uppercase tracking-widest text-pink-300">Your graphics card</span>}</div>
      <p className="text-[11px] text-zinc-400">{who}</p>
      <ol className="list-decimal pl-4 space-y-0.5 text-[11px] text-zinc-200">{steps.map(s => <li key={s}>{s}</li>)}</ol>
      <p className="text-[10px] text-zinc-500">{note}</p>
      {link && <button type="button" onClick={guard(`open ${link.label}`, () => openExternal(link.url))} className="inline-flex items-center gap-1.5 rounded-full border border-white/20 px-3 py-1 text-[11px] font-bold text-white hover:bg-white/10"><ExternalLink className="h-3 w-3" />{link.label}</button>}
    </div>
  );
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70" data-og-blocks-native="true" data-testid="gta6-framegen">
      <div className="relative max-h-[88vh] w-[560px] max-w-[94vw] overflow-auto rounded-2xl border border-white/10 bg-zinc-950 p-5 shadow-2xl space-y-3">
        <button type="button" aria-label="Close" onClick={onClose} className="absolute right-3 top-3 text-zinc-500 hover:text-white"><X className="h-4 w-4" /></button>
        <div><h2 className="text-base font-black text-white">Frame generation</h2>
          <p className="text-[11px] text-zinc-400">The Opti Gods multiplier only blends frames, so high multipliers (6x–8x) smear. For smoother high FPS use one of these. Opti Gods does not turn them on for you.</p>
          <p className="mt-1 text-[11px] font-bold text-amber-300" data-testid="text-framegen-afmf-warning">Turn AMD Fluid Motion Frames OFF for Opti Gods when using our frame generation. Using both doubles frame generation and adds smearing.</p></div>
        {card("nvidia", "NVIDIA Smooth Motion", nv, "RTX 40 and RTX 50 cards, with the NVIDIA app installed.",
          ["Open the NVIDIA app and go to Graphics.", "Open Program Settings and add the Opti Gods app (OptiGods.exe).", "Turn Smooth Motion on for it, then use Fullscreen in the stream."],
          "Not verified for streamed video: it works on programs the driver treats as a game, so it may not apply here.", { label: "NVIDIA app download", url: "https://www.nvidia.com/en-us/software/nvidia-app/" })}
        {card("amd", "AMD Fluid Motion Frames", amd, "Radeon RX 6000, 7000 and 9000 cards with Adrenalin drivers.",
          ["Open AMD Software: Adrenalin Edition and go to Gaming, then Graphics.", "Turn on AMD Fluid Motion Frames.", "Use Fullscreen in the stream."],
          "Not verified for streamed video: Fluid Motion Frames targets DirectX 11 and 12 games in fullscreen. Turn AMD Fluid Motion Frames OFF for Opti Gods when using our frame generation. Using both doubles frame generation and adds smearing.")}
        {card("ls", "Lossless Scaling (paid, any graphics card)", false, "A separate app sold on Steam by its developer. Opti Gods does not include it.",
          ["Buy and install Lossless Scaling from Steam.", "Start the stream in Opti Gods, press Fullscreen, then run Lossless Scaling and pick the Opti Gods window.", "Choose its frame generation (LSFG) mode."],
          "It can look better than blending at high multipliers because it estimates motion. Some smearing remains at 8x.", { label: "Lossless Scaling on Steam", url: "https://store.steampowered.com/app/993090/Lossless_Scaling/" })}
        <button type="button" onClick={onClose} className="h-9 w-full rounded-lg border border-white/10 text-xs font-bold text-zinc-300 hover:bg-white/5">Close</button>
      </div>
    </div>
  );
}
