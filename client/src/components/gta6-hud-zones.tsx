import { useRef, useState } from "react";
import { GTA_HUD_ZONES } from "@/lib/framegen-v2";

type Zone = [number, number, number, number];
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/**
 * HUD zones for frame generation v2: up to 4 boxes drawn over a still picture of the stream. Inside a
 * box the picture is crossfaded in place, never moved, so the minimap and money/wanted text don't warp.
 * Drag a box to move it, drag its bottom-right corner to resize. Values are 0..1 from the top-left.
 */
export function Gta6HudZones({ zones, snapshot, onChange }: { zones: Zone[]; snapshot: string | null; onChange: (z: Zone[]) => void }) {
  const area = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<Zone[] | null>(null);
  const shown = live ?? zones;
  const drag = (e: React.PointerEvent, i: number, mode: "move" | "size") => {
    e.preventDefault(); e.stopPropagation();
    const r = area.current?.getBoundingClientRect(); if (!r) return;
    const sx = e.clientX, sy = e.clientY, z0 = shown[i];
    let cur = shown;
    const mv = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / r.width, dy = (ev.clientY - sy) / r.height;
      const n: Zone = mode === "move"
        ? (() => { const w = z0[2] - z0[0], h = z0[3] - z0[1]; const x = clamp(Math.min(1 - w, z0[0] + dx)), y = clamp(Math.min(1 - h, z0[1] + dy)); return [x, y, x + w, y + h]; })()
        : [z0[0], z0[1], clamp(Math.max(z0[0] + 0.03, z0[2] + dx)), clamp(Math.max(z0[1] + 0.03, z0[3] + dy))];
      cur = shown.map((z, k) => (k === i ? n : z)); setLive(cur);
    };
    const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); setLive(null); onChange(cur.map(z => z.map(v => Math.round(v * 1000) / 1000) as Zone)); };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
  };
  return (
    <div className="space-y-1.5" data-testid="gta6-hud-zones">
      <div ref={area} className="relative w-full overflow-hidden rounded-lg bg-black select-none" style={{ aspectRatio: "16 / 9" }}>
        {snapshot ? <img src={snapshot} alt="" className="absolute inset-0 h-full w-full object-fill opacity-80" draggable={false} />
          : <div className="absolute inset-0 flex items-center justify-center text-[11px] text-white/40">Start streaming to see the picture here</div>}
        {shown.map((z, i) => (
          <div key={i} data-testid={`gta6-hud-zone-${i}`} onPointerDown={e => drag(e, i, "move")} className="absolute cursor-move"
            style={{ left: `${z[0] * 100}%`, top: `${z[1] * 100}%`, width: `${(z[2] - z[0]) * 100}%`, height: `${(z[3] - z[1]) * 100}%`, background: "rgba(255,51,204,.25)", border: "2px solid #ff33cc" }}>
            <button type="button" data-testid={`button-gta6-hud-zone-remove-${i}`} onPointerDown={e => e.stopPropagation()} onClick={() => onChange(zones.filter((_, k) => k !== i))} className="absolute left-0.5 top-0.5 rounded bg-black/70 px-1 text-[10px] leading-4 text-white">×</button>
            <div onPointerDown={e => drag(e, i, "size")} className="absolute -bottom-1 -right-1 h-3 w-3 cursor-nwse-resize rounded-sm" style={{ background: "#ff33cc" }} />
          </div>
        ))}
      </div>
      <div className="flex gap-1.5">
        <button type="button" data-testid="button-gta6-hud-zone-add" disabled={zones.length >= 4} onClick={() => onChange([...zones, [0.4, 0.4, 0.6, 0.55]])} className="rounded-full border border-white/20 px-3 py-1 text-[11px] font-bold text-white hover:bg-white/10 disabled:opacity-40">Add box</button>
        <button type="button" data-testid="button-gta6-hud-zone-reset" onClick={() => onChange(GTA_HUD_ZONES.map(z => [...z] as Zone))} className="rounded-full border border-white/20 px-3 py-1 text-[11px] font-bold text-white hover:bg-white/10">Reset to GTA defaults</button>
      </div>
    </div>
  );
}
