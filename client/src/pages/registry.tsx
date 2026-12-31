import { motion } from "framer-motion";
import { AppLayout } from "@/components/layout/app-layout";
import { TweakRow } from "@/components/tweak-row";
import { V2TweakSection } from "@/components/v2-tweak-section";
import { TabSmartBar } from "@/components/tab-smart-bar";
import { useOptimizationStore } from "@/store/use-optimization-store";
import { useHardwareInfo } from "@/hooks/use-hardware-info";
import { useOsDetection } from "@/hooks/use-os-detection";
import { computeSmartRecs } from "@/lib/smart-recommendations";
import { getOptimalWin32PrioritySeparation } from "@/lib/hardware-optimization";
import { Settings2, AlertTriangle, CheckCircle2, Info, ShieldAlert, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageGuide } from "@/components/page-guide";
import { getOptimalSystemResponsiveness, getSystemResponsivenessExplanation } from "@/lib/hardware-optimization";
import { applyTweakBatch, queueTweakBatch } from "@/lib/native-tweak-runner";
import { isNative } from "@/lib/tauri-bridge";
import { getPendingRecommendationIds } from "@/lib/recommendation-controls";
import { useToast } from "@/hooks/use-toast";

const ALL_REGISTRY_IDS = [
  "Win32PrioritySeparation","DisableHungAppDetection","SetTimerResolution","SetResponsiveness",
  "GameModeTweaks","EnableMSIMode","DisableCoreParking","DisableDynamicTick",
  "NetworkThrottling","InputLagTCP","DisableNagle","SetDNSPriority","DisableNDU",
  "OptimizeTCP","EnableTCPAutoTuning","DisablePowerThrottling","DisableIPv6",
  "OptimizeRAMUsage","DisableMemoryCompression","MemDisableKernelPaging",
  "DisablePagefileEncryption","ClearPagefileOnShutdown","MemDisableHeapTermination",
  "RegistryNTFSOptimize","RegistryIOPageLock","RegistryDPCLatency","RegistryLargePageHeap",
  "DisableXboxGameBar","DisableGameDVR","EnableHAGS","DisablePointerPrecision",
  "DisableAnimations","DisableTelemetry","DisableWindowsError","DisableFastStartup",
  "SysVisualBestPerf","SysHibernateOff","SysHypervisorOff",
  "SetHighPerformancePlan","DisableUSBSuspend","DisableCoreParking","DisablePowerThrottlingAdv",
  "DisableDefender","DisableAutoUpdate",
  "NetDNSCloudflare","NetDNSGoogle","NetDisableQoS","NetInterruptModeration","NetRSSQueues","NetAdapterPowerSave","NetTCPChimneyOffload",
  "Win11DisableVBS","Win11DisableHVCI","Win11ParkingCoreOverride",
  "ProcMMCSSGaming","ProcGPUSchedulerHigh",
  "IntelOldGenPowerOpt",
  "DisableAutoMaintenance",
  "ToolDPCLatencyCheck","CodDisableTelemetry","CodTdrDelay","CodMMCSS","CodQoSPolicy",
];
const REGISTRY_RECOMMENDED_IDS = [
  "Win32PrioritySeparation","SetTimerResolution","SetResponsiveness","GameModeTweaks","EnableMSIMode","DisableCoreParking",
  "OptimizeRAMUsage",
  "DisableXboxGameBar","DisableGameDVR","EnableHAGS",
  "SysVisualBestPerf","SysHibernateOff",
  "SetHighPerformancePlan",
  "NetDNSCloudflare","NetInterruptModeration","ProcMMCSSGaming","ProcGPUSchedulerHigh",
];

type Impact = "HIGH" | "MED" | "LOW";

interface TweakDef {
  id: string;
  title: string;
  desc: string;
  badge?: string;
  impact?: Impact;
  recommended?: boolean;
  warning?: string;
}

interface SectionProps {
  heading: string;
  tweaks: TweakDef[];
  tweakState: Record<string, boolean>;
  appliedAt: Record<string, number>;
  onSet: (id: string, val: boolean) => void;
  showRecommended?: boolean;
  smartRecIds?: Set<string>;
  onEnable: (ids: string[]) => void;
}

function Section({ heading, tweaks, tweakState, appliedAt, onSet, onEnable, showRecommended = true, smartRecIds }: SectionProps) {
  const recommended = tweaks
    .filter((t) => smartRecIds ? smartRecIds.has(t.id) : t.recommended)
    .map((t) => t.id);

  const allRecommendedOn = recommended.length > 0 && recommended.every((id) => isNative() ? Boolean(appliedAt[id]) : tweakState[id]);

  return (
    <section>
      <div className="flex items-center justify-between mb-4 px-1">
        <h2 className="text-sm font-bold uppercase tracking-wider text-red-500">{heading}</h2>
        {showRecommended && recommended.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
             onClick={() => onEnable(recommended)}
            disabled={allRecommendedOn}
            data-testid={`button-enable-recommended-${heading.replace(/\s+/g, '-').toLowerCase()}`}
            className="text-[10px] font-bold uppercase tracking-wider text-red-400 hover:text-red-300 hover:bg-red-500/10 border border-red-500/20 hover:border-red-500/40 px-2.5 py-1 h-auto rounded-md transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <CheckCircle2 className="w-3 h-3 mr-1" />
             {allRecommendedOn ? (isNative() ? "Recommended CONFIRMED" : "Recommended SELECTED") : `${isNative() ? "Apply" : "Select"} Recommended (${recommended.length})`}
          </Button>
        )}
      </div>
      <div className="space-y-5">
        {tweaks.map((item, i) => (
          <TweakRow
            key={item.id}
            id={item.id}
            title={item.title}
            description={item.desc}
            badge={item.badge}
            impact={item.impact}
            warning={item.warning}
            checked={tweakState[item.id] || false}
            onCheckedChange={(v) => onSet(item.id, v)}
            delay={i + 1}
          />
        ))}
      </div>
    </section>
  );
}

export default function Registry() {
  const { tweaks, appliedAt, setTweak } = useOptimizationStore();
  const { toast } = useToast();
  const hw = useHardwareInfo();
  const osInfo = useOsDetection();
  const smartRecs = computeSmartRecs(hw, osInfo);
  const recommendedPrioritySeparation = getOptimalWin32PrioritySeparation(hw);
  const enableRecommended = async (ids: string[]) => {
    const pending = getPendingRecommendationIds(ids, tweaks, appliedAt);
    if (!pending.length) {
      toast({ title: "Recommendations already confirmed", description: "Every compatible recommendation is already applied.", variant: "destructive" });
      return;
    }
    if (isNative()) {
      if (!window.confirm(`Apply ${pending.length} compatible registry recommendations now?`)) return;
      queueTweakBatch(pending);
      window.location.assign("/applied-tweaks?run=1");
      return;
    }
    const result = await applyTweakBatch(pending);
    toast({ title: `${result.selectedIds.length} registry recommendations selected`, description: "Download and run the .bat to apply them.", variant: result.failures.length && !result.selectedIds.length ? "destructive" : "success" });
  };

  const CPU_TWEAKS: TweakDef[] = [
    { id: "Win32PrioritySeparation", title: `Win32PrioritySeparation = 0x${recommendedPrioritySeparation.toString(16).toUpperCase()} (${recommendedPrioritySeparation} decimal)`, desc: "Hardware-matched scheduler value: 0x1A for fewer than 12 logical processors, or 0x26 for 12 or more.", badge: "RECOMMENDED", impact: "HIGH", recommended: true },
    { id: "DisableHungAppDetection", title: "Disable Hung App Detection Delay", desc: "Removes the 5-second wait for unresponsive app dialogs — kills hung processes instantly.", impact: "LOW" },
    { id: "SetTimerResolution", title: "Set System Timer to 0.5ms", desc: "Forces Windows timer interrupt to high-resolution — better CPU scheduling precision for games.", impact: "HIGH", badge: "RECOMMENDED", recommended: true },
    { id: "SetResponsiveness", title: "SystemResponsiveness = 10 (Universal)", desc: "Uses the same stable value on every PC: SystemResponsiveness=10 (0x0A), leaving 10% for audio and background apps.", badge: "RECOMMENDED", impact: "MED", recommended: true },
    { id: "GameModeTweaks", title: "MMCSS Games Task: High Priority", desc: "Sets Scheduling Category=High, SFIO Priority=High, GPU Priority=8 (DWORD), Priority=6 (DWORD), and MaximumPreRenderedFrames=1.", badge: "RECOMMENDED", impact: "HIGH", recommended: true },
    { id: "EnableMSIMode", title: "Enable MSI Mode for GPU", desc: "Forces Message Signaled Interrupts on the GPU — eliminates interrupt sharing latency with other PCI-e devices.", impact: "HIGH", badge: "RECOMMENDED", recommended: true },
    { id: "DisableCoreParking", title: "Disable CPU Core Parking", desc: "Sets the minimum number of unparked cores to 100% in the active power plan and checks the value, so Windows keeps every core awake instead of parking idle ones. Held back on the six Ryzen 9 chips that rely on Windows core parking in games. Undo puts the Windows default back.", badge: "RECOMMENDED", impact: "HIGH", recommended: true },
    { id: "DisableDynamicTick", title: "Disable Dynamic Tick (bcdedit)", desc: "Forces constant timer interrupt — reduces scheduler jitter at the cost of ~0.5% idle power.", impact: "MED" },
    { id: "DisableAutoMaintenance", title: "Disable Automatic Maintenance", desc: "Sets MaintenanceDisabled=1 in the Windows schedule — prevents Defender scans, disk cleanup, and maintenance tasks from launching mid-session. Re-enable via Control Panel > Security and Maintenance if needed.", impact: "MED" },
  ];

  const NETWORK_TWEAKS: TweakDef[] = [
    { id: "NetworkThrottling", title: "Remove Media-Playback Network Limit", desc: "Sets NetworkThrottlingIndex to off. Windows only limits non-media traffic (to about 10 packets per millisecond) while media is playing, and a game sends far fewer packets than that, so ping and input delay do not change. It can help large downloads that run while audio plays. Manual choice.", badge: "MANUAL", impact: "LOW", recommended: false },
    { id: "InputLagTCP", title: "TCP Ack / No-Delay Values (Global Key)", desc: "Writes TCP no-delay and acknowledgement values to the global TCP/IP key. Microsoft documents these values per network adapter, not on this key, so Windows is not documented to read them here. They are TCP settings and most game traffic uses UDP. No change to ping or input delay has been measured. The per-adapter version is Active Adapter TCP Latency Settings. Manual choice.", badge: "MANUAL", impact: "LOW", recommended: false },
    { id: "DisableNagle", title: "Nagle Values (Shared Keys)", desc: "Writes TCP no-delay and acknowledgement values to the shared TCP/IP keys instead of to a network adapter. Microsoft documents these values per network adapter, not on this key, so Windows is not documented to read them here. They are TCP settings and most game traffic uses UDP. No change to ping or input delay has been measured. The per-adapter version is Active Adapter TCP Latency Settings. Manual choice.", badge: "MANUAL", impact: "LOW", recommended: false },
    { id: "SetDNSPriority", title: "DNS Cache Lifetime", desc: "Keeps successful name lookups for up to a day, stops keeping failed ones, and turns off TCP timestamps. DNS only turns a server name into an address when you connect. It does not carry game packets, so it cannot change in-match ping or input delay. Manual choice.", impact: "LOW", recommended: false },
    { id: "DisableNDU", title: "Disable Network Data Usage Monitor", desc: "This driver only counts traffic for the data-usage pages in Task Manager and Settings; it does not decide how fast packets travel, so ping does not change. Turning it off fixed a memory leak on some older network drivers. Data-usage figures stop updating. Restart required. Manual choice.", impact: "LOW" },
    { id: "OptimizeTCP", title: "TCP Global Defaults", desc: "Auto-tuning sizes the TCP download window. It affects download speed, not ping, and Normal is already the default on Windows 10 and 11. The chimney and DCA options in this command no longer exist on current Windows and are ignored. Manual choice.", impact: "LOW" },
    { id: "EnableTCPAutoTuning", title: "TCP Auto-Tuning: Normal", desc: "Only useful if another tool turned auto-tuning off. It affects TCP download speed, not ping and not UDP game traffic. Manual choice.", impact: "LOW" },
    { id: "DisablePowerThrottling", title: "USB 3 Link Power Management Off", desc: "Sets USB 3 Link Power Management to Off in the active power plan, on battery and plugged in. This is a USB setting, not a network or CPU setting: it can stop USB devices such as headsets, mice or Wi-Fi dongles from briefly dropping out. It does not change ping.", impact: "MED" },
    { id: "DisableIPv6", title: "Prefer IPv4 Over IPv6 (Old 'Disable IPv6')", desc: "Despite the old name, this no longer turns IPv6 off: it writes the same value as Prefer IPv4 Over IPv6. It does not lower ping. Manual choice.", impact: "LOW" },
  ];

  const MEMORY_TWEAKS: TweakDef[] = [
    { id: "OptimizeRAMUsage", title: "Flush RAM Standby List (Aggressive Trim)", desc: "Frees cached standby memory more frequently to give games priority access to physical RAM.", impact: "MED", badge: "RECOMMENDED", recommended: true },
    { id: "DisableMemoryCompression", title: "Disable Memory Compression", desc: "Stops CPU-heavy RAM compression — only safe on 32GB+ systems. On 16GB or less, disabling compression can cause games to page to disk, leading to stutters and freezes.", badge: "32GB+ RAM", impact: "MED", recommended: false, warning: "Memory compression is critical on 16 GB or less. Disabling it on low-RAM systems causes disk paging and severe stutters. Only enable this if your PC has 32 GB or more RAM." },
    { id: "MemDisableKernelPaging", title: "Disable Kernel Paging (Disable Paging Executive)", desc: "Keeps core OS code in RAM instead of being paged to disk — reduces micro-stutter from kernel page faults.", impact: "LOW", warning: "Requires at least 8 GB RAM. On low-memory systems this can cause instability. Only enable on 8 GB+ systems with a pagefile present." },
    { id: "EnableLargeSystemCache", title: "Enable Large System Cache (File I/O Boost)", desc: "Tells Windows to use all available RAM for the system file cache instead of the working-set trimmer — dramatically speeds up large file reads/writes. Ideal for 32 GB+ workstations, streamers, and video editors.", impact: "MED", badge: "NOT FOR GAMING", warning: "⚠ DO NOT enable this if you play games (especially FiveM / GTA). LargeSystemCache=1 is a Windows Server setting that aggressively trims game process working sets, causing crash 0xDEED in FiveM and random CTDs in other games. Only use this on non-gaming workstations with 32 GB+ RAM dedicated to file I/O workloads." },
    { id: "DisablePagefileEncryption", title: "Disable Pagefile Encryption", desc: "Removes AES-128 encryption overhead on pagefile.sys reads/writes.", impact: "LOW" },
    { id: "ClearPagefileOnShutdown", title: "Clear Pagefile on Shutdown", desc: "Wipes pagefile when PC shuts down — minor privacy and fragmentation benefit.", impact: "LOW", warning: "Clearing the pagefile on every shutdown adds 10–60 seconds to your shutdown time depending on pagefile size. This is a minor privacy benefit with a real-time cost. It also requires a pagefile to be present — if you disabled virtual memory, this has no effect." },
    { id: "MemDisableHeapTermination", title: "Tune Heap Decommit Threshold", desc: "Sets HeapDeCommitFreeBlockThreshold=0x40000 — reduces memory fragmentation in long game sessions.", impact: "LOW" },
  ];

  const VISUAL_TWEAKS: TweakDef[] = [
    { id: "DisableXboxGameBar", title: "Disable Xbox Game Bar (Registry + Uninstall)", desc: "Prevents Game Bar from injecting into game processes and removes the overlay entirely.", impact: "HIGH", badge: "RECOMMENDED", recommended: true },
    { id: "DisableGameDVR", title: "Disable GameDVR Background Recording", desc: "Stops Windows from recording game footage in background — frees GPU encoder bandwidth.", impact: "HIGH", badge: "RECOMMENDED", recommended: true },
    { id: "EnableHAGS", title: "Enable HAGS (Hardware Accelerated GPU Scheduling)", desc: "Offloads GPU memory scheduling to dedicated VRAM controller — lower frame-time variance.", badge: "RTX 2000+ / RX 6000+", impact: "HIGH", recommended: true },
    { id: "DisablePointerPrecision", title: "Disable Enhance Pointer Precision (Mouse Accel)", desc: "Turns off mouse acceleration entirely for raw input and consistent aim. ⚠️ Some users prefer smooth mouse acceleration in games like FiveM — test before enabling. Use if you want 1:1 mouse-to-screen movement (competitive aim). Skip if you prefer smooth camera tracking.", impact: "HIGH" },
    { id: "SysVisualBestPerf", title: "Set Visual Effects to Best Performance", desc: "Sets Windows visual FX to 'Best Performance' — disables all compositor animations, transparency, thumbnail previews. Frees GPU VRAM and CPU cycles that DWM was consuming. Sets UserPreferencesMask and VisualFXSetting=2.", badge: "RECOMMENDED", impact: "HIGH", recommended: true },
    { id: "SysHibernateOff", title: "Disable Hibernation (Reclaim hiberfil.sys)", desc: "Runs powercfg /h off and removes hiberfil.sys. Reclaims disk space equal to your installed RAM (8–32GB). Fixes Fast Startup issues caused by corrupted hibernate images. Incompatible with Fast Startup — disable that first.", badge: "RECOMMENDED", impact: "MED", recommended: true },
    { id: "SysHypervisorOff", title: "Disable Hyper-V Hypervisor (Recover 3–8% CPU)", desc: "Sets bcdedit hypervisorlaunchtype=off and disables VBS (Virtualization-Based Security). If you don't use WSL2, Docker, or Android emulators, the Hyper-V hypervisor runs silently and taxes every system call with a VM exit overhead. Disabling it frees 3–8% CPU for games. Requires reboot.", badge: "ADVANCED", impact: "HIGH", warning: "This disables Hyper-V and Virtualization-Based Security. If you use WSL2, Docker, or Android emulators, do not enable this — they will stop working until you re-enable it via bcdedit /set hypervisorlaunchtype auto and a reboot." },
    { id: "DisableAnimations", title: "Disable All UI Animations", desc: "Turns off window open/close animations, menu fades, and taskbar transitions — snappier UI.", impact: "MED" },
    { id: "DisableTelemetry", title: "Disable Telemetry via Registry", desc: "Sets AllowTelemetry=0 — complements the DiagTrack service disable.", impact: "MED" },
    { id: "DisableFastStartup", title: "Disable Fast Startup (Hibernate Boot)", desc: "Forces a full cold boot instead of resuming from hibernate — fixes driver issues and state corruption.", impact: "MED", recommended: true },
    { id: "DisableWindowsError", title: "Disable Windows Error Reporting (WER)", desc: "Stops WER from freezing a crashed process for minutes while collecting a memory dump.", impact: "MED" },
  ];

  const POWER_TWEAKS: TweakDef[] = [
    { id: "SetHighPerformancePlan", title: "Activate the Opti Gods Power Plan", desc: "Creates the Opti Gods Power Plan from the Windows Ultimate Performance plan (or from your current plan when Windows does not offer that one) and makes it the active plan. The Windows app also sets four processor speed-up and slow-down settings in it and turns USB 3 link power saving off. No voltage, boost limit or core pinning setting is changed. Undo switches back to the Balanced plan.", badge: "RECOMMENDED", impact: "HIGH", recommended: true },
    { id: "DisableUSBSuspend", title: "Disable USB Selective Suspend", desc: "Prevents Windows from sleeping USB ports — eliminates controller and headset input stutter.", impact: "MED", recommended: true },
    { id: "DisablePowerThrottlingAdv", title: "Disable Power Throttling (Advanced Registry Path)", desc: "Targets the specific PowerSettings GUID path and disables power throttling at the driver level.", badge: "NEW", impact: "MED" },
    ...(hw.isIntelCore && hw.cpuGeneration >= 4 && hw.cpuGeneration <= 8 ? [
      { id: "IntelOldGenPowerOpt", title: "Intel 4th–8th Gen: Minimum and Maximum Processor State = 100%", desc: "Sets minimum and maximum processor state to 100% in the active power plan and checks both values. It does not switch the power plan and does not change Windows power throttling. No FPS gain has been measured for it, so it is never recommended automatically. Undo puts back the values this PC had before.", badge: "Intel 4th–8th Gen" },
    ] : []),
  ];

  const KERNEL_TWEAKS: TweakDef[] = [
    { id: "RegistryNTFSOptimize", title: "NTFS: Disable Last Access Timestamp + 8.3 Filenames", desc: "Turns off NTFS last-access timestamps (removes a disk write on each file read) and legacy 8.3 short file names, and sets MftZoneReservation=2. It removes some disk writes; no FPS or input-delay change has been measured.", badge: "NTFS", impact: "MED" },
    { id: "RegistryIOPageLock", title: "Raise IOPageLockLimit for 16GB/32GB RAM Systems", desc: "Sets IOPageLockLimit based on total RAM — 2GB for 32GB systems, 1GB for 16GB. Allows the kernel to lock more physical pages for DMA/I/O operations. Reduces streaming stutter and improves asset throughput in open-world games. Safe on systems with 16GB+.", badge: "MEMORY", impact: "MED", warning: "Only beneficial on systems with 16 GB+ RAM. On 8 GB or less, raising IOPageLockLimit can starve user-space processes of physical pages." },
    { id: "RegistryDPCLatency", title: "Retired — DPC Latency Bundle", desc: "This legacy action no longer changes anything. It used to turn off AHCI link power management, switch the boot clock to TSC and disable dynamic tick, and it was switched off because it destabilized some driver and hardware combinations. No DPC or input-delay figure was ever measured for it. To look for DPC spikes, use the DPC Latency page.", badge: "RETIRED", impact: "LOW" },
    { id: "RegistryLargePageHeap", title: "Set Accurate CPU Cache Hints + Disable Superfetch", desc: "Writes SecondLevelDataCache=512KB and ThirdLevelDataCache=16384KB (matching Ryzen 5 3500 L2/L3). Enables Prefetcher mode 3 (App+Boot) and disables Superfetch. Windows uses cache size hints for heap allocation alignment — accurate values reduce cache line conflicts in memory-intensive game threads.", badge: "MEMORY", impact: "LOW" },
  ];

  const ADVANCED_NETWORK_TWEAKS: TweakDef[] = [
    { id: "NetDNSCloudflare", title: "Cloudflare DNS (1.1.1.1)", desc: "DNS turns a name into an address when you connect. Cloudflare can resolve names faster or more reliably than a slow provider DNS. It does not carry game packets and does not change in-match ping.", badge: "RECOMMENDED", impact: "MED", recommended: true },
    { id: "NetDNSGoogle", title: "Google DNS (8.8.8.8)", desc: "An alternative to Cloudflare DNS; apply only one DNS choice. DNS only turns a server name into an address when you connect. It does not carry game packets, so it cannot change in-match ping or input delay. Manual choice.", impact: "LOW" },
    { id: "NetDisableQoS", title: "QoS Reservable Bandwidth Limit: Zero", desc: "Windows does not hold back part of your connection: Microsoft states the reserve is only used when a program asks for priority, and every other program uses it the rest of the time. This setting does not free bandwidth and does not lower ping. Manual choice.", badge: "MANUAL", impact: "LOW", recommended: false },
    { id: "NetInterruptModeration", title: "Interrupt Moderation Off", desc: "Adapters normally wait a moment so several packets can share one interrupt. Turning that off removes the wait, which is a fraction of a millisecond per packet, and costs more CPU work during large downloads. The setting is read back, and adapters without it are skipped and reported. Restart required. It does not change your route to the game server.", badge: "RECOMMENDED", impact: "MED", recommended: true },
    { id: "NetRSSQueues", title: "RSS Receive Queues", desc: "Runs the same checked step as RSS: 4 Receive Queues. Receive-side scaling spreads incoming packets across CPU cores. That matters at very high packet rates such as large downloads; a game receives too few packets for it to change ping or input delay. The setting is read back, and adapters without it are skipped and reported. Manual choice.", impact: "LOW" },
    { id: "NetAdapterPowerSave", title: "Ethernet Energy Saving + Flow Control Off", desc: "Energy Efficient Ethernet lets the link sleep between packets; on a few adapters and switches that causes short drops, and turning it off fixes them. Flow control off stops the adapter pausing traffic, which can add packet loss on a congested link. Neither changes ping on a healthy connection. Each setting is read back, and adapters without them are skipped and reported. Restart required. Manual choice.", impact: "LOW" },
    { id: "NetTCPChimneyOffload", title: "TCP Chimney Offload Off (Retired Setting)", desc: "Chimney Offload was retired in Windows 10, so this does nothing on current PCs apart from setting auto-tuning to Normal, the default. It does not change ping. Manual choice.", impact: "LOW" },
  ];

  const WIN11_GAMING_TWEAKS: TweakDef[] = [
    { id: "Win11DisableVBS", title: "Disable VBS (Virtualization-Based Security)", desc: "Disables VBS via registry and bcdedit — recovers 5–10% CPU overhead from hypervisor-enforced code integrity checks. Safe to disable on personal gaming PCs.", badge: "WIN11", impact: "HIGH", warning: "Disabling VBS removes memory integrity protection. Only safe on personal gaming PCs — not recommended for enterprise or shared systems." },
    { id: "Win11DisableHVCI", title: "Disable HVCI (Memory Integrity)", desc: "Turns off Hypervisor-Enforced Code Integrity — eliminates kernel-mode validation overhead on every driver call. 3–8% FPS improvement in CPU-bound titles.", badge: "WIN11", impact: "HIGH", warning: "Disabling HVCI allows unsigned or vulnerable kernel drivers to load. Only disable on a personal gaming-only PC." },
    { id: "Win11ParkingCoreOverride", title: "Core Parking: Keep All Cores Unparked (same step)", desc: "Runs the same step as Disable CPU Core Parking: minimum unparked cores = 100% in the active power plan. There is no separate Windows 11 setting, so turning on either one is enough.", badge: "WIN11" },
  ];

  const PROCESS_TWEAKS: TweakDef[] = [
    { id: "ProcMMCSSGaming", title: "MMCSS Gaming Profile: High Priority", desc: "Sets Scheduling Category=High, SFIO Priority=High, GPU Priority=8, Priority=6, and Background Only=False.", badge: "RECOMMENDED", impact: "HIGH", recommended: true },
    { id: "ProcGPUSchedulerHigh", title: "GPU Scheduler Priority: High", desc: "Sets GPU scheduling priority to 8 (High) for game processes via IFEO PerfOptions — ensures GPU work queue is serviced before background compute.", badge: "RECOMMENDED", impact: "HIGH", recommended: true },
  ];

  const RISKY_TWEAKS: TweakDef[] = [
    { id: "DisableAutoUpdate", title: "Disable Windows Update Service", desc: "Disables wuauserv until you restore it. No verified FiveM performance benefit; blocks security patches. Manual-only and excluded from the 100% score.", badge: "RISKY", impact: "MED", warning: "This stops Windows from receiving security updates and can leave Windows behind on required compatibility fixes. Opti Gods never applies it automatically or counts it toward the 100% score. Keep Windows Update enabled for FiveM unless you have a specific reason to disable it." },
    { id: "DisableDefender", title: "Disable Windows Defender Real-Time Protection", desc: "Disables real-time scanning. Can free 5–15% CPU during heavy I/O loads. Only do this if you have an alternative AV.", badge: "RISKY", impact: "MED", warning: "This removes your real-time antivirus protection. Your PC will no longer actively block malware, ransomware, or malicious downloads. Only enable this if you have a third-party antivirus (such as Malwarebytes, ESET, or Bitdefender) installed and active." },
  ];

  return (
    <AppLayout>
      <div className="space-y-8 w-full pb-10">
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex items-center gap-3 mb-8"
        >
          <div className="p-3 bg-zinc-900 rounded-lg border border-white/5">
            <Settings2 className="w-6 h-6 text-red-500" />
          </div>
          <div>
            <h1 className="text-2xl font-display font-bold">Registry Tweaks</h1>
            <p className="text-zinc-500 text-sm">Deep Windows registry modifications for maximum system and gaming performance</p>
          </div>
        </motion.div>

        <PageGuide pageName="Registry Tweaks" />

        {/* Impact legend */}
        <div className="flex items-center gap-4 px-1 mb-2">
          <span className="text-[10px] text-zinc-600 uppercase tracking-wider">Impact:</span>
          {[
            { label: "HIGH", dot: "bg-red-500", text: "text-red-400" },
            { label: "MED", dot: "bg-amber-400", text: "text-amber-400" },
            { label: "LOW", dot: "bg-zinc-500", text: "text-zinc-500" },
          ].map((item) => (
            <span key={item.label} className={`inline-flex items-center gap-1 text-[10px] font-bold ${item.text}`}>
              <span className={`w-2 h-2 rounded-full ${item.dot}`} />
              {item.label}
            </span>
          ))}
          <span className="ml-auto text-[10px] text-zinc-600 italic">Click "Enable Recommended" on any section to apply curated safe picks</span>
        </div>

        {/* Hardware-optimized recommendation banner */}
        {!hw.loading && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            className="p-4 rounded-lg border border-amber-500/30 bg-amber-500/5 flex items-start gap-3"
          >
            <Zap className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="flex-1 text-xs leading-relaxed space-y-1">
              <p className="text-amber-400 font-semibold">Hardware-Optimized Settings Detected</p>
              <p className="text-zinc-300">
                {getSystemResponsivenessExplanation(hw, getOptimalSystemResponsiveness(hw))}
              </p>
              <p className="text-zinc-500 text-[11px] mt-2">
                💡 Tweak irrelevance: GPU-specific tweaks skip automatically if you don't have that GPU; memory tweaks check your RAM; hardware-specific profiles only show if matched. Just enable "Recommended" for a safe starting point tailored to your PC.
              </p>
            </div>
          </motion.div>
        )}

        <TabSmartBar
          tweakIds={ALL_REGISTRY_IDS}
          recommendedIds={REGISTRY_RECOMMENDED_IDS}
          label="Registry"
          context="These tweaks modify Windows registry keys that control CPU scheduling, network stack behavior, GPU scheduling, and power plan. All changes are reversible — download the script and run it as Administrator."
          tips={[
            "Win32PrioritySeparation + Timer Resolution are the two most impactful tweaks for gaming.",
            "Network rows do not change your route to the game server. Cloudflare DNS only speeds up name lookups; most other network rows are manual choices.",
            "Disable XboxGameBar and GameDVR — both inject into game processes even when 'off' in settings.",
          ]}
        />

        <div className="space-y-10">
          {/* CPU + Power bundled — reduces visible section count */}
          <Section heading="CPU, Power & Timer" tweaks={[...CPU_TWEAKS, ...POWER_TWEAKS]} tweakState={tweaks} appliedAt={appliedAt} onSet={setTweak} onEnable={enableRecommended} smartRecIds={smartRecs.ids} />

          {/* Network — basic + advanced DNS/QoS bundled */}
          <Section heading="Network & Internet" tweaks={[...NETWORK_TWEAKS, ...ADVANCED_NETWORK_TWEAKS]} tweakState={tweaks} appliedAt={appliedAt} onSet={setTweak} onEnable={enableRecommended} smartRecIds={smartRecs.ids} />

          {/* Memory section with RAM-aware safety note */}
          <div className="space-y-5">
             <Section heading="Memory Management" tweaks={MEMORY_TWEAKS} tweakState={tweaks} appliedAt={appliedAt} onSet={setTweak} onEnable={enableRecommended} smartRecIds={smartRecs.ids} />
            {!hw.loading && hw.ramGB <= 4 && hw.ramGB > 0 && (
              <div className="flex items-start gap-3 px-4 py-3 rounded-lg border border-amber-500/25 bg-amber-500/5">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <p className="text-xs text-zinc-300 leading-relaxed">
                  <span className="text-amber-400 font-semibold">Low RAM detected (≤4 GB).</span>{" "}
                  Skip <span className="text-white font-medium">Disable Memory Compression</span> — on systems with 4 GB or less, Windows memory compression actively frees physical RAM for games. Disabling it will make your system run out of RAM faster.
                </p>
              </div>
            )}
          </div>

          {/* Visual + Kernel bundled */}
          <div className="space-y-5">
             <Section heading="Visual, Kernel & System" tweaks={[...VISUAL_TWEAKS, ...KERNEL_TWEAKS]} tweakState={tweaks} appliedAt={appliedAt} onSet={setTweak} onEnable={enableRecommended} smartRecIds={smartRecs.ids} />
            {!hw.loading && hw.isIntel && (
              <div className="flex items-start gap-3 px-4 py-3 rounded-lg border border-zinc-700 bg-zinc-900/60">
                <ShieldAlert className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
                <p className="text-xs text-zinc-300 leading-relaxed">
                  <span className="text-zinc-200 font-semibold">Intel GPU detected.</span>{" "}
                  <span className="text-white font-medium">HAGS</span> has mixed results on Intel integrated graphics — designed for discrete NVIDIA RTX 2000+ and AMD RX 6000+ GPUs.
                </p>
              </div>
            )}
          </div>

          {/* Process + Win11 bundled */}
          <Section heading="Process Scheduling & Win11" tweaks={[...PROCESS_TWEAKS, ...WIN11_GAMING_TWEAKS]} tweakState={tweaks} appliedAt={appliedAt} onSet={setTweak} onEnable={enableRecommended} smartRecIds={smartRecs.ids} />

          <section>
            <div className="flex items-start gap-3 p-4 rounded-lg bg-zinc-900/60 border border-zinc-800 mb-4">
              <AlertTriangle className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-bold uppercase tracking-wider text-red-500">Advanced / Risky — Use with Caution</h3>
                <p className="text-xs text-zinc-400">The tweaks below have real performance benefits but carry risk. Read descriptions carefully.</p>
              </div>
            </div>
            <div className="space-y-5">
              {RISKY_TWEAKS.map((item, i) => (
                <TweakRow
                  key={item.id}
                  id={item.id}
                  title={item.title}
                  description={item.desc}
                  badge={item.badge}
                  impact={item.impact}
                  checked={tweaks[item.id] || false}
                  onCheckedChange={(v) => setTweak(item.id, v)}
                  delay={i + 1}
                />
              ))}
            </div>
          </section>

          <V2TweakSection
            heading="Network — DNS and Manual Settings"
            accent="blue"
            testIdSuffix="net-advanced"
            ids={["NetDNSCloudflare","NetDNSGoogle","NetDNSQuad9","NetMTUAutotune","NetTCPAutotuneAggressive","NetRSSTuning","NetDisableLargeSendOffload"]}
          />

          <V2TweakSection
            heading="Security Tradeoffs"
            accent="amber"
            testIdSuffix="security-tradeoffs"
            description="These weaken Windows hardening to claw back FPS. On the desktop (Tauri) build, they're gated automatically when a known-incompatible anti-cheat is detected. On the web build, gating depends on which AC-diagnostic toggles you've enabled below."
            ids={["SecDetectVBSStatus","Win11DisableVBS","SecDisableMemoryIntegrity","SecDisableCredentialGuard","SecDisableMitigationsForGames"]}
          />

          <V2TweakSection
            heading="Anti-Cheat Awareness (Diagnostics)"
            accent="purple"
            testIdSuffix="ac-diagnostics"
            description="Web build: these toggles are manual self-reports — flip the ones that match what you actually have installed, and other risky tweaks auto-disable to keep you ban-safe. Desktop (Tauri) build: real anti-cheat services are detected automatically via the kernel bridge. Coverage today: Vanguard blocks 5 kernel-level tweaks (VBS, HVCI, Credential Guard, Memory Integrity, kernel paging). EAC additionally blocks kernel paging. BattlEye and FACEIT detection is wired but no tweaks in V2 trip their gates yet — entries will be added as community reports come in."
            ids={["ACDetectVanguard","ACDetectEAC","ACDetectBattlEyeFACEIT"]}
          />

          <V2TweakSection
            heading="Input & Mouse Polling"
            accent="emerald"
            testIdSuffix="input-polling"
            ids={["InputUSBPollingCheck","InputRawAccelBanner","InputMousePollHzVerify"]}
          />


        </div>
      </div>
    </AppLayout>
  );
}
