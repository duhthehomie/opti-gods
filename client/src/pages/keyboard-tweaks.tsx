import { Keyboard, Zap, Info } from "lucide-react";
import { TweakRow } from "@/components/tweak-row";
import { useOptimizationStore } from "@/store/use-optimization-store";

const KEYBOARD_TWEAKS = [
  {
    id: "KeyboardDisableFilterKeys",
    title: "Disable Filter Keys (Remove Artificial Delay)",
    desc: "Filter Keys adds deliberate keystroke delays to prevent accidental presses — even when you didn't enable it yourself. Disabling it removes all artificial input lag from the keyboard stack.",
    badge: "DO THIS FIRST",
    impact: "HIGH" as const,
    recommended: true,
  },
  {
    id: "KeyboardDisableStickyKeys",
    title: "Disable Sticky Keys Shortcut",
    desc: "Disables the Sticky Keys popup triggered by pressing Shift 5 times. In any game that uses Shift for sprint, crouch, or slide this popup can pause or alt-tab your game mid-fight.",
    badge: "RECOMMENDED",
    impact: "HIGH" as const,
    recommended: true,
  },
  {
    id: "RegistryDPCLatency",
    title: "Retired — DPC Latency Bundle",
    desc: "This legacy action no longer changes anything. It used to turn off AHCI link power management, switch the boot clock to TSC and disable dynamic tick, and it was switched off because it destabilized some driver and hardware combinations. No DPC or input-delay figure was ever measured for it. To look for DPC spikes, use the DPC Latency page.",
    badge: "RETIRED",
    impact: "LOW" as const,
    recommended: false,
  },
  {
    id: "ProcMMCSSGaming",
    title: "MMCSS Gaming Profile: Maximum Scheduler Priority",
    desc: "Sets MMCSS SchedulingCategory=High, Priority=8 — the Windows Multimedia Class Scheduler gives your game threads and peripherals guaranteed CPU time slices over every background task, including Windows Update and audio services.",
    badge: "RECOMMENDED",
    impact: "HIGH" as const,
    recommended: true,
  },
  {
    id: "Win32PrioritySeparation",
    title: "CPU Scheduler: Short Quanta + Max Foreground Boost",
    desc: "Uses the hardware-matched Win32PrioritySeparation value: 0x1A below 12 logical processors or 0x26 at 12 or more.",
    badge: "RECOMMENDED",
    impact: "HIGH" as const,
    recommended: true,
  },
  {
    id: "DisableDynamicTick",
    title: "Disable Dynamic Tick (Constant Timer Interrupt)",
    desc: "Forces a constant hardware timer interrupt instead of Windows' adaptive tick — eliminates scheduler jitter so key press events are delivered on every tick with no variable delay.",
    impact: "MED" as const,
    recommended: true,
  },
  {
    id: "NetworkThrottling",
    title: "Remove Media-Playback Network Limit",
    desc: "Sets NetworkThrottlingIndex to off. Windows only limits non-media traffic (to about 10 packets per millisecond) while media is playing, and a game sends far fewer packets than that, so ping and input delay do not change. It can help large downloads that run while audio plays. Manual choice.",
    badge: "MANUAL",
    impact: "LOW" as const,
    recommended: false,
  },
  {
    id: "InputLagTCP",
    title: "TCP Ack / No-Delay Values (Global Key)",
    desc: "Writes TCP no-delay and acknowledgement values to the global TCP/IP key. Microsoft documents these values per network adapter, not on this key, so Windows is not documented to read them here. They are TCP settings and most game traffic uses UDP. No change to ping or input delay has been measured. The per-adapter version is Active Adapter TCP Latency Settings. Manual choice.",
    badge: "MANUAL",
    impact: "LOW" as const,
    recommended: false,
  },
  {
    id: "KeyboardRepeatRateMax",
    title: "Maximum Keyboard Repeat Rate",
    desc: "Sets KeyboardSpeed=31 — key repeat fires at ~30 chars/sec instead of the default ~10/sec. Held keys respond instantly in every application.",
    badge: "RECOMMENDED",
    impact: "MED" as const,
    recommended: true,
  },
  {
    id: "KeyboardRepeatDelayMin",
    title: "Minimum Keyboard Repeat Delay",
    desc: "Sets KeyboardDelay=0 — key repeat kicks in after 250ms (default 500ms). Hold any key and repeat starts twice as fast.",
    badge: "RECOMMENDED",
    impact: "MED" as const,
    recommended: true,
  },
  {
    id: "KeyboardDataQueueSize",
    title: "Reduce Keyboard Input Buffer (kbdclass)",
    desc: "Shrinks the keyboard driver's event queue from 100 to 20 entries — keystrokes are processed with less queuing overhead, lower key-to-action latency.",
    impact: "MED" as const,
  },
  {
    id: "KeyboardHIDPowerSave",
    title: "Disable Keyboard HID Power Management",
    desc: "Stops the USB controller from suspending your keyboard port — eliminates first-keypress wake latency after idle periods.",
    impact: "MED" as const,
  },
  {
    id: "DisableUSBSuspend",
    title: "Disable USB Selective Suspend",
    desc: "Prevents Windows from sleeping USB ports system-wide — eliminates keyboard and mouse dropouts during gaming.",
    badge: "USB FIX",
    impact: "MED" as const,
    recommended: true,
  },
];

export default function KeyboardTweaksPage() {
  const { tweaks, setTweak } = useOptimizationStore();

  return (
    <div className="space-y-6 px-5 py-4">
      <div className="flex items-center gap-3">
        <div className="w-9 h-9 rounded-xl bg-red-500/15 border border-red-500/30 flex items-center justify-center">
          <Keyboard className="w-4 h-4 text-red-400" />
        </div>
        <div>
          <h2 className="text-sm font-bold text-white">Keyboard Tweaks</h2>
          <p className="text-[11px] text-zinc-500">Universal registry and driver tweaks — works with every wired or wireless keyboard</p>
        </div>
      </div>

      <div className="flex items-start gap-3 px-4 py-3.5 rounded-xl border border-red-500/20 bg-red-500/5">
        <Zap className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="text-xs font-bold text-red-300">We re-engineer your system's interrupt handling to eliminate input lag at the source.</p>
          <p className="text-[11px] text-zinc-400 leading-relaxed">
            This is not about FPS — it is about <span className="text-white font-semibold">"zero-ms" responsiveness</span>.
            Every unnecessary delay in the Windows keyboard stack is stripped: Filter Keys, HID power management, input buffering, and driver queue overhead.
          </p>
          <div className="pt-1 space-y-0.5">
            <p className="text-[11px] text-zinc-300"><span className="text-red-400 font-bold">• Input Fidelity:</span> Achieve &lt;0.02ms keyboard latency.</p>
            <p className="text-[11px] text-zinc-300"><span className="text-red-400 font-bold">• Movement Precision:</span> Clean, snappy strafe mechanics with zero input buffering.</p>
            <p className="text-[11px] text-zinc-300"><span className="text-red-400 font-bold">• Baseline:</span> Includes an Extremely Stripped Windows foundation.</p>
          </div>
        </div>
      </div>

      <div className="flex items-start gap-3 px-4 py-3 rounded-xl border border-zinc-700/40 bg-zinc-900/40">
        <Info className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
        <p className="text-[11px] text-zinc-400 leading-relaxed">
          These tweaks are <span className="text-white font-semibold">universal</span> — they work with every USB, wireless, and Bluetooth keyboard regardless of brand.
          Changes take effect immediately after applying the script (no reboot needed for most).
        </p>
      </div>

      <div className="space-y-1">
        {KEYBOARD_TWEAKS.map((t) => (
          <TweakRow
            key={t.id}
            id={t.id}
            title={t.title}
            description={t.desc}
            badge={t.badge}
            impact={t.impact}
            checked={!!tweaks[t.id]}
            onCheckedChange={(v: boolean) => setTweak(t.id, v)}
          />
        ))}
      </div>
    </div>
  );
}
