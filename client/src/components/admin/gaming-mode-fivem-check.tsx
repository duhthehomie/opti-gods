import { cn } from "@/lib/utils";
import type { NativeGamingModeFivem } from "@/lib/tauri-bridge";

const GIB = 1024 ** 3;
const gb = (bytes: number) => (bytes / GIB).toFixed(1);
const amount = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

const TONES = {
  good: { box: "border-emerald-500/40 bg-emerald-500/10", dot: "bg-emerald-400", text: "text-emerald-300" },
  warn: { box: "border-amber-500/40 bg-amber-500/10", dot: "bg-amber-400", text: "text-amber-300" },
  bad: { box: "border-red-500/50 bg-red-500/10", dot: "bg-red-500", text: "text-red-300" },
  idle: { box: "border-white/10 bg-white/5", dot: "bg-zinc-500", text: "text-zinc-300" },
} as const;

function toneFor(health: NativeGamingModeFivem["health"]) {
  if (health === "good") return TONES.good;
  if (health === "ram_paging") return TONES.bad;
  if (health === "ram_tight" || health === "cpu_busy") return TONES.warn;
  return TONES.idle;
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="rounded-md border border-white/10 bg-black/40 px-2 py-1" data-testid={testId}>
      <div className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">{label}</div>
      <div className="font-mono text-xs font-bold text-white">{value}</div>
    </div>
  );
}

/**
 * FiveM frame check in Gaming Mode: what Windows reports is limiting the game
 * right now, and what Gaming Mode did about it. Readings only: no frame rate
 * is estimated or promised here.
 */
export function FivemFrameCheck({ reading, detailed = false }: { reading: NativeGamingModeFivem; detailed?: boolean }) {
  const tone = toneFor(reading.health);
  const measuring = reading.health === "measuring" || reading.health === "";
  const ramKnown = reading.ram_total_bytes > 0;
  const lowRam = reading.relief_below_bytes > 0 && reading.ram_free_bytes < reading.relief_below_bytes;
  const lastRelief = reading.relief_last_ms > 0
    ? new Date(reading.relief_last_ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : null;

  const relief = reading.relief_runs > 0
    ? `RAM relief moved ${amount(reading.relief_moved_mb)} of idle background apps out of RAM (${reading.relief_runs === 1 ? "once" : `${reading.relief_runs} times`}${lastRelief ? `, last at ${lastRelief}` : ""}).`
    : lowRam
      ? "RAM relief found no idle background app holding enough RAM to move."
      : reading.relief_below_bytes > 0
        ? `RAM relief is ready: it runs when free RAM drops under ${gb(reading.relief_below_bytes)} GB.`
        : null;

  const cores = !reading.hybrid
    ? null
    : reading.steered > 0
      ? `Fast cores kept for the game: ${reading.steered} slowed background ${reading.steered === 1 ? "process is" : "processes are"} on the efficiency cores (${reading.efficiency_threads} of ${reading.logical_processors} processor threads).`
      : "Fast cores: no slowed background app to move to the efficiency cores right now.";

  return (
    <div className={cn("mt-2 rounded-md border px-2.5 py-2", tone.box)} data-testid="gaming-mode-fivem-check">
      <div className="text-[9px] font-bold uppercase tracking-widest text-zinc-400">FiveM frame check</div>
      <div className="mt-0.5 flex items-start gap-2">
        <span className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", tone.dot, measuring && "animate-pulse")} data-testid={`dot-gaming-mode-fivem-${reading.health || "measuring"}`} />
        <div className="min-w-0">
          <div className={cn("text-xs font-bold", tone.text)} data-testid="text-gaming-mode-fivem-headline">
            {reading.headline || "Measuring FiveM"}
          </div>
          {reading.detail && <div className="text-[11px] text-zinc-300" data-testid="text-gaming-mode-fivem-detail">{reading.detail}</div>}
        </div>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-1.5 lg:grid-cols-3">
        <Stat label="Game RAM" value={`${gb(reading.game_ram_bytes)} GB`} testId="stat-gaming-mode-fivem-game-ram" />
        <Stat
          label="Free RAM"
          value={ramKnown ? `${gb(reading.ram_free_bytes)} of ${Math.round(reading.ram_total_bytes / GIB)} GB` : "No reading"}
          testId="stat-gaming-mode-fivem-free-ram"
        />
        <Stat
          label="Busiest game thread"
          value={reading.busiest_thread_pct != null ? `${Math.round(reading.busiest_thread_pct)}% of a core` : "Measuring…"}
          testId="stat-gaming-mode-fivem-thread"
        />
        <Stat
          label="Graphics card"
          value={reading.gpu_load_pct != null ? `${Math.round(reading.gpu_load_pct)}% used` : "No reading (NVIDIA only)"}
          testId="stat-gaming-mode-fivem-gpu"
        />
        <Stat
          label="Other programs"
          value={reading.other_cores != null ? `${reading.other_cores.toFixed(1)} of ${reading.logical_processors} threads` : "Measuring…"}
          testId="stat-gaming-mode-fivem-other"
        />
        {detailed && (
          <Stat
            label="Game, all threads"
            value={reading.game_cores != null ? `${reading.game_cores.toFixed(1)} cores` : "Measuring…"}
            testId="stat-gaming-mode-fivem-game-cores"
          />
        )}
      </div>

      {reading.limit && <div className="mt-2 text-[11px] text-zinc-200" data-testid="text-gaming-mode-fivem-limit">{reading.limit}</div>}
      {reading.other_top && (
        <div className="mt-1 text-[11px] text-zinc-400" data-testid="text-gaming-mode-fivem-other-programs">
          Busiest other programs (threads each): {reading.other_top}
        </div>
      )}
      {reading.fivem_helper_cores != null && reading.fivem_helper_cores >= 0.1 && (
        <div className="mt-1 text-[11px] text-zinc-400" data-testid="text-gaming-mode-fivem-helpers">
          FiveM's own helper programs (in-game browser and launcher): {reading.fivem_helper_cores.toFixed(1)} threads, not counted as other programs
        </div>
      )}
      {relief && <div className="mt-1 text-[11px] text-zinc-400" data-testid="text-gaming-mode-fivem-relief">{relief}</div>}
      {cores && <div className="mt-1 text-[11px] text-zinc-400" data-testid="text-gaming-mode-fivem-cores">{cores}</div>}
      {detailed && (
        <div className="mt-1 text-[10px] text-zinc-500" data-testid="text-gaming-mode-fivem-raw">
          PID {reading.pid} · {reading.samples} readings · memory read back from the drive {reading.hard_faults_per_sec != null ? `${reading.hard_faults_per_sec.toFixed(0)} times/s` : "measuring"}
          {reading.hybrid ? ` · ${reading.fast_threads} fast + ${reading.efficiency_threads} efficiency threads` : " · one kind of core"}
        </div>
      )}
    </div>
  );
}
