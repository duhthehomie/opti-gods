import { getMissingRecommendationIds } from "@/lib/missing-recommendations";
import { getProValidationActionIds } from "@/lib/pro-validation-actions";
import { getPendingNvidiaPresetIds, canRunNvidiaPreset, isCurrentNvidiaPresetVerified } from "@/lib/nvidia-preset-eligibility";
import { getConfirmedRecommendationIds, getCountedConfirmedIds, getScoredRecommendationIds, useInstalledProfileGameIds } from "@/lib/recommendation-scope";
import { apiUrl } from "@/lib/api-base";
import { AppLayout } from "@/components/layout/app-layout";
import { useHardwareInfo, saveScannedInfo, normalizeSystemModel } from "@/hooks/use-hardware-info";
import { useOsDetection } from "@/hooks/use-os-detection";
import { computeSmartRecs, getEligibleSmartRecommendationIds, getPendingRecommendationIds } from "@/lib/smart-recommendations";
import { getTweakCompatibility } from "@/lib/tweak-compatibility";
import { getAppliedTweakState } from "@/lib/applied-tweak-state";
import { TWEAK_REGISTRY } from "@/lib/tweak-registry";
import { MANUAL_ONLY_TWEAK_IDS } from "@shared/manual-only-tweak-ids";
import { useLiveStats } from "@/hooks/use-live-stats";
import { scanHardware, isNative, onFileDrop, readTauriTextFile, prepareCpuMonitoring, savePerformanceRecording } from "@/lib/tauri-bridge";
import type { NativeHardwareScan } from "@/lib/tauri-bridge";
import {
  Cpu, MonitorPlay, MemoryStick, HardDrive, Activity, Sparkles,
  Loader2, Wifi, Thermometer, Monitor, Wind, RefreshCw,
  AlertTriangle, CheckCircle2, Zap, ScanLine, ChevronRight,
  Download, Upload, X, MonitorCheck, Radio, Search,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useState, useEffect, useCallback, useRef } from "react";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { playFeedbackSound, useToast } from "@/hooks/use-toast";
import { playOptimizationActionSound } from "@/lib/action-sound";
import { useProStatus } from "@/lib/pro-status";
import { useOptimizationStore } from "@/store/use-optimization-store";
import {
  queueTweakBatch,
  readNativeTweakRun,
  subscribeNativeTweakRun,
  type NativeTweakRunState,
} from "@/lib/native-tweak-runner";
import { uploadValidatedHardwareScan } from "@/lib/hardware-scan-sync";
import { useGamingModeAccess } from "@/hooks/use-gaming-mode-access";
import { GamingModePanel } from "@/components/admin/gaming-mode-panel";
// ── Persistent key for HW Monitor scan data ──────────────────────────────────
const HW_MONITOR_KEY  = "optigods-hwmonitor-data";
const NATIVE_SCAN_KEY = "optigods-native-scan-v2";

function loadHwMonitor(): HwMonitorData | null {
  try { const r = localStorage.getItem(HW_MONITOR_KEY); return r ? JSON.parse(r) as HwMonitorData : null; } catch { return null; }
}

function loadNativeScan(): import("@/lib/tauri-bridge").NativeHardwareScan | null {
  try { const r = localStorage.getItem(NATIVE_SCAN_KEY); return r ? JSON.parse(r) : null; } catch { return null; }
}

function saveNativeScan(data: import("@/lib/tauri-bridge").NativeHardwareScan) {
  try { localStorage.setItem(NATIVE_SCAN_KEY, JSON.stringify(data)); } catch {}
}

// ── HW Monitor import data shape ─────────────────────────────────────────────
interface HwMonitorData {
  gpu_temp_c?: number | null;
  gpu_load_pct?: number | null;
  gpu_fan_pct?: number | null;
  gpu_name?: string;
  gpu_vram_used_mb?: number;
  gpu_vram_total_mb?: number;
  cpu_temp_c?: number | null;
  cpu_load_pct?: number | null;
  cpu_name?: string;
  cpu_cores?: number;
  cpu_threads?: number;
  cpu_mhz?: number;
  ram_total_gb?: number;
  ram_free_gb?: number;
  ram_used_pct?: number;
  ram_mhz?: number | null;
  disks?: Array<{ drive: string; free_gb: number; size_gb: number; used_pct: number }>;
  fans?: Array<{ name: string; speed_pct?: number | null; speed_rpm?: number | null }>;
  fan_count?: number;
  timestamp?: string;
  cpu_temp_note?: string;
  system_model?: string | null;
}

// ── Animated number (counts up when value first appears) ─────────────────────
function AnimatedNum({ value, suffix = "" }: { value: number; suffix?: string }) {
  const [displayed, setDisplayed] = useState(0);
  useEffect(() => {
    const end = value;
    const duration = 700;
    const startTime = performance.now();
    const tick = (now: number) => {
      const p = Math.min((now - startTime) / duration, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      setDisplayed(Math.round(end * eased));
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, [value]);
  return <>{displayed}{suffix}</>;
}

// ── Stat card ────────────────────────────────────────────────────────────────
function Stat({
  icon: Icon, label, value, sub, highlight, accent, compact,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string; value: string; sub?: string;
  highlight?: boolean; accent?: "red" | "amber" | "green" | "blue";
  compact?: boolean;
}) {
  const colors = {
    red:   "border-red-500/20 bg-red-500/[0.03] text-red-400",
    amber: "border-amber-500/20 bg-amber-500/[0.03] text-amber-400",
    green: "border-green-500/20 bg-green-500/[0.03] text-green-400",
    blue:  "border-blue-500/20 bg-blue-500/[0.03] text-blue-400",
  };
  const chosen = accent ? colors[accent] : (highlight ? colors.red : "border-white/5");
  return (
    <div
      data-testid={`stat-${label.toLowerCase().replace(/\s/g, "-")}`}
      className={cn(
        compact ? "flex min-h-[64px] min-w-0 flex-col justify-between p-2" : "p-2",
        "min-w-0 rounded-lg border bg-zinc-950/40",
        chosen,
      )}
    >
      <div className={cn("flex items-center gap-2 uppercase font-bold tracking-wider",
        "mb-1 text-[10px]",
        accent ? colors[accent].split(" ")[2] : (highlight ? "text-red-400" : "text-zinc-500")
      )}>
        <Icon className={compact ? "h-3.5 w-3.5 shrink-0" : "w-3.5 h-3.5"} />
        {label}
      </div>
      <div className="min-w-0">
        <p className={cn("text-white font-mono font-semibold leading-tight [overflow-wrap:anywhere]", compact ? "text-[12px]" : "text-[13px]")}>{value}</p>
        {sub && <p className={cn("text-zinc-500 mt-0.5 leading-tight [overflow-wrap:anywhere]", compact ? "text-[9px]" : "text-[10px]")}>{sub}</p>}
      </div>
    </div>
  );
}

// ── Missing-data row ─────────────────────────────────────────────────────────
function MissingRow({ label, gain }: { label: string; gain: string }) {
  return (
    <div className="flex items-start gap-3 py-2 border-b border-white/5 last:border-0">
      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <p className="text-[11px] text-zinc-300 font-medium">{label}</p>
        <p className="text-[10px] text-zinc-500 mt-0.5">{gain}</p>
      </div>
    </div>
  );
}

// ── Fan display helper ────────────────────────────────────────────────────────
// countOverride: from HW Monitor JSON import — used when it detects more fans
// than the native WMI scan (WMI Win32_Fan misses fans on many AMD systems).
function fanLabel(scan: NativeHardwareScan, countOverride?: number | null): { label: string; sub?: string } {
  const native  = scan.fan_count ?? 0;
  const count   = (countOverride != null && countOverride > native) ? countOverride : native;
  if (count > 0) {
    const chassis = (scan.chassis || "").toLowerCase();
    const isLaptop = chassis === "laptop" || chassis === "notebook";
    return {
      label: `${count} detected fan source${count === 1 ? "" : "s"}`,
      sub: isLaptop ? "GPU + laptop firmware detection" : "Windows firmware report · press Read CPU to read every fan header",
    };
  }
  const chassis = (scan.chassis || "").toLowerCase();
  if (chassis === "laptop" || chassis === "notebook") {
    return { label: "Stock (Laptop)", sub: "Integrated heat-pipe" };
  }
  return { label: "Air Cooled", sub: "Fan count not exposed via WMI" };
}

// ── Temp badge ───────────────────────────────────────────────────────────────
function tempAccent(c: number): "green" | "amber" | "red" {
  if (c < 60) return "green";
  if (c < 80) return "amber";
  return "red";
}

// ── Not-detected CTA (web / no scan) ─────────────────────────────────────────
function NotDetectedPanel({ onScan, scanning }: { onScan: () => void; scanning: boolean }) {
  const hw = useHardwareInfo();
  const os = useOsDetection();

  const gpuKnown = hw.gpuName && hw.gpuName !== "Unknown GPU" && hw.gpuName !== "Detecting...";
  const cpuKnown = hw.cpuCores > 0;
  const ramKnown = hw.ramGB > 0;

  const missing: { label: string; gain: string }[] = [];
  if (!gpuKnown)
    missing.push({ label: "GPU not detected", gain: "Exact model, VRAM, and vendor — needed to select NVIDIA/AMD-specific tweaks" });
  if (!cpuKnown)
    missing.push({ label: "CPU not detected", gain: "Core/thread count and brand for scheduler + priority tweaks" });
  if (!ramKnown)
    missing.push({ label: "RAM amount unknown", gain: "Exact GB and MHz — used to set pagefile size and memory compression" });
  missing.push({ label: "Motherboard unknown", gain: "Needed for chipset-specific network and PCIe tweaks" });
  missing.push({ label: "Fan count / cooling unknown", gain: "Shows real fan count and live CPU temperature" });
  missing.push({ label: "Anti-cheat scan not run", gain: "Detects Vanguard / EAC / BattlEye — hides incompatible tweaks automatically" });

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-2"
    >
      {/* CTA hero */}
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.04] p-3">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 shrink-0">
            <ScanLine className="w-4 h-4 text-amber-400" />
          </div>
          <div className="flex-1">
            <h2 className="text-base font-bold text-white mb-1">
              System not fully detected
            </h2>
            <p className="text-xs text-zinc-400 leading-snug mb-2">
              Opti Gods detected your hardware partially via browser APIs. Run the
              native deep scan to get exact specs, live CPU temperature, fan count,
              anti-cheat detection and personalised tweak matching.
            </p>
            <Button
              data-testid="button-instant-scan"
              onClick={onScan}
              disabled={scanning}
              className="bg-red-600 hover:bg-red-500 text-white font-bold gap-2 h-10"
            >
              {scanning ? (
                <><Loader2 className="w-4 h-4 animate-spin" /> Scanning…</>
              ) : (
                <><Zap className="w-4 h-4" /> Instant Scan</>
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* What we do know */}
      {(gpuKnown || cpuKnown || ramKnown) && (
          <div className="rounded-lg border border-white/5 bg-zinc-950/40 p-3">
          <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-2">
            Partially detected
          </p>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-px auto-rows-fr">
            {gpuKnown && (
              <Stat icon={MonitorPlay} label="GPU" value={hw.gpuName} highlight />
            )}
            {cpuKnown && (
              <Stat icon={Cpu} label="CPU" value={hw.cpuLabel}
                sub={`${hw.cpuCores} threads detected`} highlight />
            )}
            {ramKnown && (
              <Stat icon={MemoryStick} label="RAM"
                value={hw.ramLabel}
                sub="Approx — browser-limited" />
            )}
            <Stat icon={HardDrive} label="OS"
              value={os.os || "Detecting…"}
              sub={os.build ? `Build ${os.build}` : undefined} />
          </div>
        </div>
      )}

      {/* What's missing */}
      <div className="rounded-lg border border-white/5 bg-zinc-950/40 p-3">
        <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-1">
          What a full scan unlocks
        </p>
        <p className="text-[10px] text-zinc-600 mb-2">
          Data that requires native OS access — not available in browser mode
        </p>
        {missing.map((m, i) => (
          <MissingRow key={i} label={m.label} gain={m.gain} />
        ))}
      </div>

      {/* Opti Gods benefit pill row */}
      <div className="rounded-lg border border-red-500/15 bg-red-500/[0.03] p-3">
        <p className="text-[10px] font-bold uppercase tracking-widest text-red-400/70 mb-2">
          What Opti Gods gives you after scan
        </p>
        <div className="flex flex-wrap gap-2">
          {[
            "Exact GPU tweak set", "CPU scheduler tuning", "RAM speed tweaks",
            "Live CPU temp", "Fan count", "Anti-cheat safe mode",
            "Motherboard NIC tweaks", "Chassis-aware preset",
          ].map(b => (
            <span key={b} className="flex items-center gap-1 text-[10px] font-medium px-2.5 py-1 rounded-full bg-red-500/8 border border-red-500/15 text-red-300">
              <CheckCircle2 className="w-2.5 h-2.5 text-red-400" />
              {b}
            </span>
          ))}
        </div>
      </div>
    </motion.div>
  );
}

// ── Full native scan results ──────────────────────────────────────────────────
function NativeScanResults({ scan, onRescan, rescanning, hwMonitor }: {
  scan: NativeHardwareScan;
  onRescan: () => void;
  rescanning: boolean;
  hwMonitor?: HwMonitorData | null;
}) {
  const os = useOsDetection();
  const liveStats = useLiveStats(scan.ram_gb || 16, true);
  const gamingModeAccess = useGamingModeAccess();
  const { toast } = useToast();
  const [sensorSetupBusy, setSensorSetupBusy] = useState(false);
  const enableCpuSensors = async () => {
    if (sensorSetupBusy || !isNative()) return;
    setSensorSetupBusy(true);
    try {
      toast({ title: "CPU sensor setup", description: await prepareCpuMonitoring() });
    } catch (error) {
      toast({ title: "CPU sensor setup did not complete", description: error instanceof Error ? error.message : String(error), variant: "destructive" });
    } finally { setSensorSetupBusy(false); }
  };
  const cpuTemp = liveStats.cpuTemp;
  const gpuTemp = liveStats.gpuTemp;
  // Prefer motherboard fan headers read by the sensor helper (needs the signed
  // driver from "Read CPU"); Windows WMI usually reports only the CPU header.
  const boardFans = liveStats.fanHeadersSpinning;
  const fan = boardFans != null && boardFans > 0
    ? { label: `${boardFans} fan header${boardFans === 1 ? "" : "s"} spinning`, sub: "Motherboard RPM sensors · fans on one hub or splitter share a header" }
    : fanLabel(scan, hwMonitor?.fan_count ?? null);
  // Use HW Monitor ram_mhz if native scan didn't capture it
  const ramMhz = scan.ram_mhz || (hwMonitor?.ram_mhz ?? null);
  const isLaptop = (scan.chassis || "").toLowerCase() === "laptop";
  const cpuTempDescription = cpuTemp == null
    ? liveStats.isStale ? "Last CPU reading is unavailable" : "No CPU package sensor returned a live reading"
    : liveStats.cpuTempSource === "imported"
      ? "Saved HW Monitor reading"
      : liveStats.isStale ? "Last live reading · stale" : "Live CPU temperature · updates automatically";
  const gpuTempDescription = gpuTemp == null
    ? liveStats.isStale ? "Last GPU reading is unavailable" : "No GPU temperature sensor returned a live reading"
    : liveStats.gpuTempSource === "imported"
      ? "Saved HW Monitor reading"
      : liveStats.isStale ? "Last live reading · stale"
        : `Live GPU sensor${liveStats.sampledAt ? ` · sampled ${new Date(liveStats.sampledAt).toLocaleTimeString()}` : ""}`;

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6 auto-rows-fr gap-px">
          <Stat icon={MonitorPlay} label="GPU" value={scan.gpu || "Unknown"}
            sub={scan.vram_mb ? `${Math.round(scan.vram_mb / 1024)} GB VRAM` : undefined} highlight compact />
          <Stat icon={Thermometer} label="GPU Temp" value={gpuTemp != null ? `${gpuTemp.toFixed(1)}°C` : "Unavailable"}
            sub={gpuTempDescription}
            accent={gpuTemp != null ? tempAccent(gpuTemp) : undefined} compact />
          <Stat icon={Cpu} label="CPU" value={scan.cpu || "Unknown"} highlight compact />
          <Stat icon={Thermometer} label="CPU Temp"
            value={cpuTemp != null ? `${cpuTemp.toFixed(1)}°C` : "Unavailable"}
            sub={cpuTemp != null ? cpuTempDescription : liveStats.cpuSensorStatus === "driver_required"
              ? "Signed CPU sensor driver required"
              : liveStats.cpuSensorStatus === "sensor_unavailable" ? "CPU sensor access blocked or unsupported"
              : liveStats.cpuSensorStatus || "CPU sensors starting"}
            accent={cpuTemp != null ? tempAccent(cpuTemp) : undefined} compact />
        <Stat icon={MemoryStick} label="RAM"
          value={scan.ram_gb ? `${scan.ram_gb} GB` : "Unknown"}
          sub={ramMhz ? `${ramMhz} MHz` : undefined} highlight compact />
        <Stat icon={HardDrive} label="OS" value={os.os || "Detecting…"}
          sub={os.build ? `Build ${os.build}` : undefined} compact />
        <Stat icon={Sparkles} label="Form Factor"
          value={isLaptop ? "Laptop" : "Desktop"}
          sub={scan.chassis || undefined} compact />

        {/* Cooling — real fan count when WMI exposes it */}
        <Stat icon={Wind} label="Cooling" value={fan.label} sub={fan.sub} compact />


          <Stat icon={Monitor} label="Motherboard" value={scan.motherboard || "Unavailable"} compact />
          {scan.monitors && scan.monitors.length > 0 && (
            <Stat icon={Monitor} label="Monitors" value={`${scan.monitors.length} monitor${scan.monitors.length === 1 ? "" : "s"}`}
              sub={scan.monitors.map(monitor => `${monitor.name}${monitor.max_hz ? ` · max ${monitor.max_hz} Hz` : ""}`).join(" / ")} compact />
          )}
          {scan.refresh_hz != null && scan.refresh_hz > 1 && (
            <Stat icon={Monitor} label="Max Refresh Rate" value={`${scan.refresh_hz} Hz`}
              sub={scan.monitors?.filter(m => (m.max_hz ?? m.current_hz) === scan.refresh_hz).map(m => m.name).join(" · ") || "Connected monitor"} compact />
          )}
          <Stat
            icon={Wifi}
            label="Network"
            value={scan.network_ssid || scan.nic_vendor || "Unavailable"}
            sub={scan.network_band ? `${scan.network_band} Wi-Fi` : (scan.network_ssid ? "Connected Wi-Fi" : undefined)}
            compact
          />
      </div>

      {isNative() && cpuTemp == null && (
        <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
          <span>Read CPU enables the official signed sensor driver in the app if needed.</span>
          <button data-testid="button-setup-cpu-sensors" onClick={() => void enableCpuSensors()} disabled={sensorSetupBusy}
            className="rounded border border-red-500/30 px-2 py-1 font-bold text-red-300 disabled:opacity-50">
            {sensorSetupBusy ? "Reading CPU…" : "Read CPU"}
          </button>
        </div>
      )}
      {/* Anti-cheat */}
      {scan.anticheats && scan.anticheats.length > 0 && (
        <div className="rounded-lg border border-yellow-500/20 bg-yellow-500/[0.04] p-3">
          <div className="text-[10px] font-bold uppercase tracking-wider text-yellow-400 mb-1.5">
            Anti-Cheat Detected
          </div>
          <div className="flex flex-wrap gap-2">
            {scan.anticheats.map(ac => (
              <span key={ac}
                className="text-[11px] px-2 py-0.5 rounded bg-yellow-500/10 border border-yellow-500/20 text-yellow-300 font-mono">
                {ac}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Temperature sensor coverage */}
      {cpuTemp == null && gpuTemp == null && (
        <div className="rounded-xl border border-white/5 bg-zinc-950/30 px-4 py-3 flex items-center gap-3">
          <Thermometer className="w-4 h-4 text-zinc-600 shrink-0" />
          <p className="text-[11px] text-zinc-500">
            Live CPU and GPU temperatures are unavailable from this PC's current firmware and sensor drivers.
          </p>
        </div>
      )}

      {/* Re-scan button */}
      <div className="flex justify-end">
        <button
          data-testid="button-rescan"
          onClick={onRescan}
          disabled={rescanning}
          className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-800/60 border border-white/8 hover:bg-zinc-700/60 hover:border-white/15 transition-colors text-zinc-300 text-[11px] font-semibold disabled:opacity-50"
        >
          <RefreshCw className={cn("w-3.5 h-3.5", rescanning && "animate-spin")} />
          {rescanning ? "Scanning…" : "Re-scan hardware"}
        </button>
      </div>

      {/* Gaming Mode — every Pro account, plus accounts unlocked in the admin panel */}
      {gamingModeAccess && (
        <div data-testid="section-ai-gaming-mode">
          <GamingModePanel variant="player" />
        </div>
      )}
    </div>
  );
}

// ── Smart Recs Breakdown Panel ────────────────────────────────────────────────
const _expertIdSet = new Set(TWEAK_REGISTRY.filter(t => t.safety === "expert").map(t => t.id));

function SmartRecsBreakdown() {
  const hw = useHardwareInfo();
  const os = useOsDetection();
  const recs = computeSmartRecs(hw, os);
  const { tweaks } = useOptimizationStore();
  const { toast } = useToast();
  const isPro = useProStatus();
  const installedProfileGames = useInstalledProfileGameIds();
  const native = isNative();
  const [applied, setApplied] = useState(false);
  const [tweakSearch, setTweakSearch] = useState("");
  const [confirmedAppliedState, setConfirmedAppliedState] = useState<Record<string, boolean>>({});
  const [nativeAppliedStateReady, setNativeAppliedStateReady] = useState(!native);
  const [nativeAppliedStateError, setNativeAppliedStateError] = useState(false);
  const [lastNativeRun, setLastNativeRun] = useState<NativeTweakRunState | null>(() => native ? readNativeTweakRun() : null);

  const pendingNvidiaIds = getPendingNvidiaPresetIds({
    native, pro: isPro, hardwareScanned: hw.scanned,
    dedicatedNvidiaGpuCount: hw.gpus.filter(gpu => gpu.vendor === "nvidia" && !gpu.isIntegrated).length,
  });
  const presetEligible = canRunNvidiaPreset({
    native, pro: isPro, hardwareScanned: hw.scanned,
    dedicatedNvidiaGpuCount: hw.gpus.filter(gpu => gpu.vendor === "nvidia" && !gpu.isIntegrated).length,
  });
  // Same scope and confirmation rules as the dashboard score, so both counts match.
  const safeIds = getScoredRecommendationIds(recs.ids, presetEligible, installedProfileGames.ids);
  const total = safeIds.length;
  const expertIds = Array.from(recs.ids).filter(id => _expertIdSet.has(id) && id in tweaks);
  const latestRunIsTerminal = native
    && Boolean(lastNativeRun)
    && lastNativeRun!.items.length > 0
    && ["completed", "failed", "stopped"].includes(lastNativeRun!.status);
  const failedRunIds = latestRunIsTerminal
    ? Array.from(new Set(
      lastNativeRun!.items
        .filter(item => item.status === "failed")
        .map(item => item.id)
        .filter(id => safeIds.includes(id)),
    ))
    : [];
  const overallFailedRunCount = latestRunIsTerminal
    ? lastNativeRun!.items.filter(item => item.status === "failed").length
    : 0;
  const nativeAppliedStateUsable = !native || (nativeAppliedStateReady && !nativeAppliedStateError);
  const latestRunSkippedIds = new Set(
    lastNativeRun?.items.filter(item => item.status === "skipped" && safeIds.includes(item.id)).map(item => item.id) ?? [],
  );
  const missingSafeIds = getMissingRecommendationIds([...safeIds, ...getProValidationActionIds(native, isPro)], {
    native,
    stateReady: nativeAppliedStateUsable,
    appliedState: confirmedAppliedState,
    selectedState: tweaks,
    runStatus: lastNativeRun?.status,
    runItems: lastNativeRun?.items,
    forcePendingIds: pendingNvidiaIds,
  });
  const countedConfirmedIds = getCountedConfirmedIds(
    getConfirmedRecommendationIds({
      detected: confirmedAppliedState,
      runItems: lastNativeRun?.items,
      nvidiaPresetEligible: presetEligible,
      nvidiaPresetVerified: isCurrentNvidiaPresetVerified(),
    }),
    safeIds,
    isPro,
  );
  const alreadyOnCount = native
    ? safeIds.filter(id => countedConfirmedIds.has(id)).length
    : safeIds.filter(id => tweaks[id]).length;
  const actionIds = Array.from(new Set([
    ...missingSafeIds,
    ...failedRunIds,
  ]));

  useEffect(() => {
    if (!native) return;
    let mounted = true;
    const refreshAppliedState = () => {
      void getAppliedTweakState()
        .then(state => {
          if (!mounted) return;
          setConfirmedAppliedState(state);
          setNativeAppliedStateError(false);
          setNativeAppliedStateReady(true);
        })
        .catch(() => {
          if (!mounted) return;
          setNativeAppliedStateError(true);
          setNativeAppliedStateReady(true);
        });
    };
    const syncRun = (state: NativeTweakRunState | null) => {
      if (!mounted) return;
      setLastNativeRun(state);
      if (state && ["completed", "failed", "stopped"].includes(state.status)) refreshAppliedState();
    };
    refreshAppliedState();
    const unsubscribe = subscribeNativeTweakRun(syncRun);
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [native]);

  function handleApplyAndRetry() {
    try {
      if (!isNative()) throw new Error("Open Opti Gods for Windows to apply or retry tweaks in the app.");
      if (!nativeAppliedStateReady || nativeAppliedStateError) {
        throw new Error("Windows applied tweaks could not be verified. Refresh the scan before applying recommendations.");
      }
      if (actionIds.length === 0) return;
      if (isPro) playOptimizationActionSound();
      queueTweakBatch(actionIds, { forceReapplyIds: failedRunIds });
      setApplied(true);
      window.location.assign("/applied-tweaks?run=1");
    } catch (error) {
      toast({ title: "Could not apply or retry recommendations", description: error instanceof Error ? error.message : "The action failed.", variant: "destructive" });
    }
  }

  if (!recs.ready || total === 0) return null;

  return (
    <>
      <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-2">
      {/* Header row */}
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <Zap className="w-4 h-4 text-red-400" />
          <span className="text-sm font-bold text-white">Smart Recommendations</span>
          <span className={cn("text-xs font-semibold px-2 py-0.5 rounded border", recs.profileColor.replace("text-", "text-").replace("400", "300"),
            "bg-zinc-900 border-white/10")}>{recs.profile}</span>
        </div>
        <span className="text-[10px] font-bold text-zinc-500">{total} tweaks selected for your rig</span>
      </div>

      {/* Status + action buttons */}
      <div className="flex flex-col gap-2">
        {/* Apply / applied button */}
        <button
          data-testid="button-apply-smart-recs"
          onClick={handleApplyAndRetry}
          disabled={actionIds.length === 0 || applied || (native && (!nativeAppliedStateReady || nativeAppliedStateError))}
          className={cn(
          "w-full flex items-center justify-center gap-2 py-2 rounded-lg border font-bold text-sm transition-all",
            actionIds.length === 0
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400 cursor-default"
              : "bg-red-500/10 border-red-500/30 text-red-300 hover:bg-red-500/20 hover:border-red-500/50 hover:text-red-200 active:scale-[0.98]"
          )}
        >
          {native && !nativeAppliedStateReady
            ? <><Loader2 className="w-4 h-4 animate-spin" /> Checking applied state…</>
            : native && nativeAppliedStateError
              ? <><AlertTriangle className="w-4 h-4" /> Applied state unavailable</>
              : actionIds.length === 0
                ? <><CheckCircle2 className="w-4 h-4" /> {alreadyOnCount} {native ? "tweaks confirmed applied" : "selected"}{native && latestRunSkippedIds.size > 0 ? ` · ${latestRunSkippedIds.size} skipped` : ""}</>
            : applied
              ? <><CheckCircle2 className="w-4 h-4" /> Applied!</>
              : <>
                  <Zap className="w-4 h-4" />
                  <span>
                    {missingSafeIds.length > 0
                      ? `Apply ${missingSafeIds.length} missing tweaks`
                      : `Retry ${failedRunIds.length} failed tweaks`}
                    {missingSafeIds.length > 0 && failedRunIds.length > 0
                      ? ` · Retry ${failedRunIds.length} failed`
                      : ""}
                  </span>
                </>}
        </button>
        {overallFailedRunCount > failedRunIds.length && (
          <p className="text-center text-[10px] text-zinc-500">
            {failedRunIds.length} of {overallFailedRunCount} failed items belong to this AI recommendation set. Review Applied Tweaks for the complete run.
          </p>
        )}

      </div>
      {latestRunIsTerminal && (
        <div className={cn(
          "rounded-lg border px-2.5 py-1.5 text-[11px]",
          native && (!nativeAppliedStateReady || nativeAppliedStateError) || missingSafeIds.length > 0 || latestRunSkippedIds.size > 0
            ? "border-amber-500/20 bg-amber-500/[0.04] text-amber-200"
            : "border-emerald-500/20 bg-emerald-500/[0.04] text-emerald-200",
        )}>
          {native && !nativeAppliedStateReady
            ? "Checking applied tweaks on this PC."
            : native && nativeAppliedStateError && failedRunIds.length === 0
              ? "Could not verify applied tweaks, so the missing count is unavailable."
              : missingSafeIds.length > 0
                ? `${missingSafeIds.length} recommendations remain unapplied.${failedRunIds.length > 0 ? ` ${failedRunIds.length} failed in the last run and can be retried above.` : ""}${latestRunSkippedIds.size > 0 ? ` ${latestRunSkippedIds.size} incompatible tweaks were skipped without changes.` : ""}`
                : `${alreadyOnCount} recommended tweaks are confirmed applied.${latestRunSkippedIds.size > 0 ? ` ${latestRunSkippedIds.size} incompatible tweaks were skipped without changes.` : ""}`}
        </div>
      )}

      {/* Expert tweaks callout */}
      {expertIds.length > 0 && (
        <div className="rounded-lg border border-amber-500/15 bg-amber-500/5 p-2.5 flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-[11px] font-bold text-amber-300">{expertIds.length} expert-level tweaks not auto-applied</p>
            <p className="text-[10px] text-zinc-500 mt-0.5">
              These tweaks (e.g. DisableDefender, VBS/HVCI off) carry real risk and are opt-in only. Enable them individually in their respective tabs — they are included in the total count of {total}.
            </p>
          </div>
        </div>
      )}

      {/* Why these tweaks */}
      <div className="rounded-lg border border-white/5 bg-zinc-950/40 p-2.5">
        <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-2">Why these tweaks were selected</p>
        <div className="flex flex-wrap gap-1.5">
          {recs.reasons.map((r, i) => (
            <span key={i} className="flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-zinc-800/60 border border-white/5 text-zinc-400">
              <CheckCircle2 className="w-2.5 h-2.5 text-emerald-500 shrink-0" />
              {r}
            </span>
          ))}
        </div>
      </div>
      <div className="rounded-lg border border-white/5 bg-zinc-950/40 p-2.5">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-400">AI-selected tweaks and what each changes</p>
          <span className="text-[10px] font-bold text-zinc-500">{recs.ids.size} tweaks · {recs.profile}</span>
        </div>
        <p className="mt-1 text-[10px] text-zinc-600">Each description explains the specific Windows change for this recommendation.</p>
        <div className="mt-2 flex items-center gap-2 rounded-lg border border-white/10 bg-black/40 px-3 focus-within:border-red-500/50">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-red-400" />
          <input
            type="search"
            value={tweakSearch}
            onChange={event => setTweakSearch(event.target.value)}
            placeholder="Search tweak"
            aria-label="Search AI-selected tweaks"
            data-testid="input-ai-tweak-search"
            className="min-w-0 flex-1 bg-transparent py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
          />
          {tweakSearch && <button type="button" onClick={() => setTweakSearch("")} aria-label="Clear search" className="rounded p-1 text-zinc-500 hover:text-white"><X aria-hidden="true" className="h-4 w-4" /></button>}
        </div>
        {(() => {
          const query = tweakSearch.trim().toLowerCase();
          const rows = Array.from(recs.ids)
            .filter(id => {
              if (!query) return true;
              const meta = TWEAK_REGISTRY.find(tweak => tweak.id === id);
              return [id, meta?.title, meta?.plainEnglish, meta?.description, meta?.category].some(text => text?.toLowerCase().includes(query));
            });
          return (
            <>
              {query && <p role="status" className="mt-1.5 text-[10px] text-zinc-500" data-testid="text-ai-tweak-search-count">{rows.length} of {recs.ids.size} tweaks match</p>}
              {query && rows.length === 0 && <p className="mt-1.5 rounded-md border border-dashed border-white/10 px-3 py-4 text-center text-[11px] text-zinc-500">No AI-selected tweaks match this search.</p>}
        <div className="mt-1.5 max-h-96 space-y-1 overflow-y-auto pr-1">
          {rows
            .sort((a, b) => (TWEAK_REGISTRY.find(t => t.id === a)?.title || a).localeCompare(TWEAK_REGISTRY.find(t => t.id === b)?.title || b))
            .map(id => {
              const meta = TWEAK_REGISTRY.find(tweak => tweak.id === id);
              return (
                <div key={id} className="flex flex-wrap items-start gap-x-2 gap-y-0.5 rounded-md border border-white/[.04] bg-white/[.015] px-2 py-1.5">
                  <p className="min-w-[10rem] flex-1 text-[10px] font-bold text-zinc-200">{meta?.title || id}</p>
                  <p className="min-w-[12rem] flex-[2] text-[10px] leading-snug text-zinc-500">{meta?.plainEnglish || meta?.description || "Included in the detected hardware recommendation profile."}</p>
                  {meta?.safety === "expert" && <span className="text-[8px] font-black uppercase tracking-wider text-amber-400">Manual only</span>}
                </div>
              );
            })}
        </div>
            </>
          );
        })()}
      </div>
    </motion.div>
    </>
  );
}

// ── HW Monitor Panel ─────────────────────────────────────────────────────────
/**
 * Saves a monitor .bat. Inside the Windows app, WebView downloads do not reach
 * disk, so the native side writes it to Downloads and returns the path.
 * Returns "" for a browser download, or null after a failure toast.
 */
async function saveMonitorScript(
  filename: "OptiGods-Live-Monitor.bat" | "OptiGods-HW-Monitor.bat",
  content: string,
  onError: (message: string) => void,
): Promise<string | null> {
  if (isNative()) {
    try {
      return await savePerformanceRecording(filename, content);
    } catch (error) {
      onError(String(error));
      return null;
    }
  }
  const blob = new Blob([content], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return "";
}

export function HwMonitorPanel({ onData }: { onData?: (d: HwMonitorData) => void }) {
  const [hw, setHw] = useState<HwMonitorData | null>(() => loadHwMonitor());
  const [dragging, setDragging] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  // Seed parent on first render if we already have cached data
  useEffect(() => {
    const cached = loadHwMonitor();
    if (cached) onData?.(cached);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const parseJson = (text: string) => {
    setParseError(null);
    try {
      const data = JSON.parse(text.replace(/^\uFEFF/, "")) as HwMonitorData;
      if (!data.timestamp && !data.cpu_name && !data.gpu_name) throw new Error("Not a valid HW Monitor file");
      try { localStorage.setItem(HW_MONITOR_KEY, JSON.stringify(data)); } catch {}
      setHw(data);
      onData?.(data);
    } catch {
      setParseError("Invalid file — drop the OptiGods-HW-Monitor.json produced by the BAT script.");
    }
  };

  const parseFile = (file: File) => {
    setParseError(null);
    const reader = new FileReader();
    reader.onload = (e) => parseJson(e.target?.result as string);
    reader.readAsText(file);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDragging(false);
    // In Tauri v2 the OS file-drop is intercepted before DOM events fire.
    // The useEffect below handles native drops; this branch covers web mode.
    const file = e.dataTransfer.files[0];
    if (file && file.name.endsWith(".json")) parseFile(file);
    else setParseError("Drop a .json file (OptiGods-HW-Monitor.json).");
  };

  // In Tauri v2, OS-level drag-drop doesn't fire DOM events — Tauri delivers
  // a `tauri://drag-drop` event with the file path(s) instead.
  useEffect(() => {
    if (!isNative()) return;
    let unlisten: (() => Promise<void>) | null = null;
    onFileDrop(async (paths) => {
      setDragging(false);
      const jsonPath = paths.find(p => p.toLowerCase().endsWith(".json"));
      if (!jsonPath) {
        setParseError("Drop a .json file (OptiGods-HW-Monitor.json).");
        return;
      }
      try {
        const text = await readTauriTextFile(jsonPath);
        parseJson(text);
      } catch (e: unknown) {
        setParseError(`Could not read file: ${e instanceof Error ? e.message : String(e)}`);
      }
    }).then(fn => { unlisten = fn; });
    return () => { unlisten?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Generated entirely client-side — no server fetch, works in the .exe
  // (apiUrl resolves to optigods.com in Tauri which would return HTML).
  const downloadBat = async () => {
    // PS1 embedded in the BAT via self-extraction. No admin rights needed.
    // NOTE: avoid ${...} in the PS1 string — JS template literal would eat it.
    // PS1 uses ($var + '...') concatenation wherever ${} would normally appear.
    const ps1Lines = [
      `$ErrorActionPreference = 'SilentlyContinue'`,
      ``,
      `Write-Host ""`,
      `Write-Host "  ================================================" -ForegroundColor Red`,
      `Write-Host "    OPTI GODS by leaq  --  Hardware Monitor" -ForegroundColor White`,
      `Write-Host "  ================================================" -ForegroundColor Red`,
      `Write-Host ""`,
      `Write-Host "  Collecting sensor data..." -ForegroundColor DarkGray`,
      `Write-Host ""`,
      ``,
      `$result = [ordered]@{}`,
      ``,
      `# GPU via nvidia-smi`,
      `$smiExe = $null`,
      `$smiCmd = Get-Command "nvidia-smi.exe" -EA SilentlyContinue`,
      `if ($smiCmd) { $smiExe = $smiCmd.Source }`,
      `else {`,
      `    @("$env:SystemRoot\\System32\\nvidia-smi.exe",`,
      `      "C:\\Windows\\System32\\nvidia-smi.exe",`,
      `      "$env:ProgramFiles\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe") | ForEach-Object {`,
      `        if (!$smiExe -and (Test-Path $_)) { $smiExe = $_ }`,
      `    }`,
      `}`,
      `if ($smiExe) {`,
      `    $raw = (& $smiExe --query-gpu=temperature.gpu --format=csv,noheader 2>$null).Trim()`,
      `    if ($raw -match '^\\d+$') { $result.gpu_temp_c = [int]$raw }`,
      `    $raw = (& $smiExe --query-gpu=utilization.gpu --format=csv,noheader,nounits 2>$null).Trim()`,
      `    if ($raw -match '^\\d+$') { $result.gpu_load_pct = [int]$raw }`,
      `    $raw = (& $smiExe --query-gpu=name --format=csv,noheader 2>$null).Trim()`,
      `    if ($raw) { $result.gpu_name = $raw }`,
      `    $mu = (& $smiExe --query-gpu=memory.used  --format=csv,noheader,nounits 2>$null).Trim()`,
      `    $mt = (& $smiExe --query-gpu=memory.total --format=csv,noheader,nounits 2>$null).Trim()`,
      `    if ($mu -match '^\\d+$' -and $mt -match '^\\d+$') {`,
      `        $result.gpu_vram_used_mb  = [int]$mu`,
      `        $result.gpu_vram_total_mb = [int]$mt`,
      `    }`,
      `    $raw = (& $smiExe --query-gpu=fan.speed --format=csv,noheader,nounits 2>$null).Trim()`,
      `    if ($raw -match '^\\d+$') { $result.gpu_fan_pct = [int]$raw }`,
      `} else {`,
      `    $result.gpu_name = "NVIDIA GPU (nvidia-smi.exe not found)"`,
      `}`,
      ``,
      `# CPU Temperature (3 fallbacks)`,
      `$cpuTemp = $null`,
      `try {`,
      `    $zones = Get-WmiObject -Namespace "root\\wmi" -Class MSAcpi_ThermalZoneTemperature -EA SilentlyContinue`,
      `    if ($zones) {`,
      `        $temps = $zones | ForEach-Object { [math]::Round($_.CurrentTemperature/10.0-273.15,1) } | Where-Object { $_ -gt 5 -and $_ -lt 120 }`,
      `        if ($temps) { $cpuTemp = ($temps | Measure-Object -Maximum).Maximum }`,
      `    }`,
      `} catch {}`,
      `if (-not $cpuTemp) {`,
      `    try {`,
      `        $s = (Get-Counter '\\Thermal Zone Information(*)\\High Precision Temperature' -SampleInterval 1 -MaxSamples 1 -EA SilentlyContinue).CounterSamples | Where-Object { $_.CookedValue -gt 2731 }`,
      `        if ($s) { $k=($s|Measure-Object -Property CookedValue -Maximum).Maximum; $c=[math]::Round($k/10.0-273.15,1); if($c-gt 5 -and $c-lt 120){$cpuTemp=$c} }`,
      `    } catch {}`,
      `}`,
      `if (-not $cpuTemp) {`,
      `    try {`,
      `        $ohm = Get-WmiObject -Namespace "root\\OpenHardwareMonitor" -Class Sensor -EA SilentlyContinue | Where-Object { $_.SensorType -eq "Temperature" -and $_.Name -match "CPU Package|CPU Core|Tdie|CPU CCD" }`,
      `        if ($ohm) { $v=($ohm|Measure-Object -Property Value -Maximum).Maximum; if($v-gt 5 -and $v-lt 120){$cpuTemp=[math]::Round($v,1)} }`,
      `    } catch {}`,
      `}`,
      `$result.cpu_temp_c = $cpuTemp`,
      `$result.cpu_temp_note = if ($cpuTemp) { "OK" } else { "AMD Ryzen desktop — use HWiNFO64 for accurate readings." }`,
      ``,
      `# CPU Info & Load`,
      `try {`,
      `    $cpu = Get-CimInstance Win32_Processor -EA SilentlyContinue | Select-Object -First 1`,
      `    if ($cpu) { $result.cpu_name=$cpu.Name.Trim(); $result.cpu_cores=$cpu.NumberOfCores; $result.cpu_threads=$cpu.NumberOfLogicalProcessors; $result.cpu_mhz=$cpu.MaxClockSpeed }`,
      `} catch {}`,
      `try {`,
      `    $ld = (Get-Counter '\\Processor(_Total)\\% Processor Time' -SampleInterval 1 -MaxSamples 1 -EA SilentlyContinue).CounterSamples[0].CookedValue`,
      `    if ($null -ne $ld) { $result.cpu_load_pct = [math]::Round($ld,1) }`,
      `} catch {}`,
      ``,
      `# RAM`,
      `try {`,
      `    $os2 = Get-CimInstance Win32_OperatingSystem -EA SilentlyContinue`,
      `    if ($os2) {`,
      `        $result.ram_total_gb = [math]::Round($os2.TotalVisibleMemorySize/1MB,1)`,
      `        $result.ram_free_gb  = [math]::Round($os2.FreePhysicalMemory/1MB,1)`,
      `        $result.ram_used_pct = [math]::Round(100*(1-$os2.FreePhysicalMemory/$os2.TotalVisibleMemorySize),1)`,
      `    }`,
      `} catch {}`,
      `try {`,
      `    $ramSpd = (((Get-WmiObject Win32_PhysicalMemory -EA SilentlyContinue) | ForEach-Object { [Math]::Max([int]$_.ConfiguredClockSpeed,[int]$_.Speed) }) | Measure-Object -Maximum).Maximum`,
      `    if ($ramSpd -gt 0) { $result.ram_mhz = [int]$ramSpd }`,
      `} catch {}`,
      ``,
      `# System model`,
      `try {`,
      `    $cs2 = Get-CimInstance Win32_ComputerSystem -EA SilentlyContinue`,
      `    if ($cs2) { $mfr2=$cs2.Manufacturer.Trim(); $mdl2=$cs2.Model.Trim(); $result.system_model = if($mdl2 -like "$mfr2 *" -or $mdl2 -eq $mfr2){$mdl2}else{"$mfr2 $mdl2".Trim()} }`,
      `} catch {}`,
      ``,
      `# Disks`,
      `try {`,
      `    $result.disks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" -EA SilentlyContinue | Select-Object -First 4 | ForEach-Object {`,
      `        [ordered]@{ drive=$_.DeviceID; free_gb=[math]::Round($_.FreeSpace/1GB,1); size_gb=[math]::Round($_.Size/1GB,1); used_pct=[math]::Round(100*(1-$_.FreeSpace/$_.Size),1) }`,
      `    })`,
      `} catch {}`,
      ``,
      `# Fans`,
      `$fanList = [System.Collections.Generic.List[object]]::new()`,
      `if ($null -ne $result.gpu_fan_pct) { $fanList.Add([ordered]@{ name="GPU Fan"; speed_pct=$result.gpu_fan_pct; speed_rpm=$null }) }`,
      `$ohmDone = $false`,
      `try {`,
      `    $ohmF = Get-WmiObject -Namespace "root\\OpenHardwareMonitor" -Class Sensor -EA SilentlyContinue | Where-Object { $_.SensorType -eq "Fan" }`,
      `    if ($ohmF) { foreach($s in @($ohmF)){$fanList.Add([ordered]@{name=$s.Name;speed_pct=$null;speed_rpm=[math]::Round($s.Value)})}; $ohmDone=$true }`,
      `} catch {}`,
      `if (-not $ohmDone) {`,
      `    try {`,
      `        $wf=@(Get-WmiObject Win32_Fan -EA SilentlyContinue); $pf=@(Get-WmiObject Win32_PnPEntity -Filter "PNPClass='Fan'" -EA SilentlyContinue)`,
      `        $seen=[System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)`,
      `        foreach($f in ($wf+$pf)){$n=if($f.Name){$f.Name}else{"Fan"}; if($seen.Add($n)){$rpm=if($f.PSObject.Properties['DesiredSpeed']-and $f.DesiredSpeed-gt 0){[int]$f.DesiredSpeed}else{$null}; $fanList.Add([ordered]@{name=$n;speed_pct=$null;speed_rpm=$rpm})}}`,
      `    } catch {}`,
      `}`,
      `# Fan fallback 2 — LibreHardwareMonitor WMI namespace (broader driver support than OHM)`,
      `if (-not $ohmDone) {`,
      `    try {`,
      `        $lhm = Get-WmiObject -Namespace "root\\LibreHardwareMonitor" -Class Sensor -EA SilentlyContinue | Where-Object { $_.SensorType -eq "Fan" }`,
      `        if ($lhm) {`,
      `            $lhmSeen=[System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)`,
      `            foreach($s in @($lhm)){ if($lhmSeen.Add($s.Name)){ $fanList.Add([ordered]@{name=$s.Name;speed_pct=$null;speed_rpm=[math]::Round($s.Value)}) } }`,
      `            $ohmDone=$true`,
      `        }`,
      `    } catch {}`,
      `}`,
      `# Fan fallback 3 — ACPI FAN* registry nodes (correct count even without RPM, works on most BIOS)`,
      `# ALWAYS run: GPU fan (nvidia-smi) and board fans (CPU_FAN/CHA_FAN headers) are separate devices.`,
      `# Only skip ACPI fans that are already covered by OHM/Win32_Fan (compare non-GPU fan count).`,
      `$gpuFanInList = @($fanList | Where-Object { $_.name -eq 'GPU Fan' }).Count`,
      `$nonGpuInList = $fanList.Count - $gpuFanInList`,
      `try {`,
      `    $acpiFans = @(Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\ACPI' -EA SilentlyContinue | Where-Object { $_.PSChildName -match '^FAN' })`,
      `    if ($acpiFans.Count -gt $nonGpuInList) {`,
      `        $fi = $nonGpuInList + 1`,
      `        $toAdd = $acpiFans.Count - $nonGpuInList`,
      `        for ($ai = 0; $ai -lt $toAdd; $ai++) { $fanList.Add([ordered]@{name=("Fan "+[string]$fi);speed_pct=$null;speed_rpm=$null}); $fi++ }`,
      `    }`,
      `} catch {}`,
      `if ($fanList.Count -gt 0) { $result.fans = $fanList.ToArray() }`,
      `$result.fan_count = $fanList.Count`,
      `$result.timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"`,
      ``,
      `# Desktop path — robust chain (works with OneDrive redirect, works non-elevated)`,
      `$desktop = $null`,
      `try {`,
      `    $rv = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -EA SilentlyContinue).Desktop`,
      `    if ($rv) { $desktop = [Environment]::ExpandEnvironmentVariables($rv) }`,
      `} catch {}`,
      `if (-not $desktop -or -not (Test-Path $desktop -PathType Container)) {`,
      `    try { $desktop = [Environment]::GetFolderPath('Desktop') } catch {}`,
      `}`,
      `if (-not $desktop -or -not (Test-Path $desktop -PathType Container)) {`,
      `    $desktop = Join-Path $env:USERPROFILE 'Desktop'`,
      `}`,
      ``,
      `# Collision-safe filename`,
      `$baseName = 'OptiGods-HW-Monitor'`,
      `$outPath  = Join-Path $desktop ($baseName + '.json')`,
      `$n = 2`,
      `while (Test-Path $outPath) { $outPath = Join-Path $desktop ($baseName + '_' + $n + '.json'); $n++ }`,
      ``,
      `# Write JSON`,
      `$json = $result | ConvertTo-Json -Depth 5`,
      `[IO.File]::WriteAllText($outPath, $json, [Text.Encoding]::UTF8)`,
      `$fname = Split-Path $outPath -Leaf`,
      ``,
      `# Results`,
      `Write-Host "  GPU       : $(if ($result.gpu_name) { $result.gpu_name } else { 'N/A' })" -ForegroundColor White`,
      `Write-Host "  GPU Temp  : $(if ($null -ne $result.gpu_temp_c) { [string]$result.gpu_temp_c + ' C' } else { 'N/A' })" -ForegroundColor Cyan`,
      `Write-Host "  GPU Fan   : $(if ($null -ne $result.gpu_fan_pct) { [string]$result.gpu_fan_pct + '%' } else { 'N/A' })" -ForegroundColor Cyan`,
      `Write-Host "  CPU Temp  : $(if ($cpuTemp) { [string]$cpuTemp + ' C' } else { 'N/A  (AMD Ryzen desktop)' })" -ForegroundColor Cyan`,
      `Write-Host "  CPU Load  : $(if ($null -ne $result.cpu_load_pct) { [string]$result.cpu_load_pct + '%' } else { 'N/A' })" -ForegroundColor Cyan`,
      `Write-Host "  RAM Used  : $(if ($null -ne $result.ram_used_pct) { [string]$result.ram_used_pct + '%' } else { 'N/A' })" -ForegroundColor Cyan`,
      `Write-Host "  Fans      : $(if ($result.fan_count -gt 0) { [string]$result.fan_count + ' detected' } else { 'N/A' })" -ForegroundColor Cyan`,
      `Write-Host ""`,
      `Write-Host "  ================================================" -ForegroundColor DarkGray`,
      `Write-Host "  $fname has been placed on your Desktop." -ForegroundColor Green`,
      `Write-Host "  Drag it onto the Opti Gods System Scan tab to import." -ForegroundColor Yellow`,
      `Write-Host "  ================================================" -ForegroundColor DarkGray`,
      `Write-Host ""`,
    ];

    const ps1 = ps1Lines.join('\r\n');
    const marker = '##HW_MONITOR_PS1_START##';
    // Marker is split in the PS command so the BAT doesn't match itself during extraction
    const markerSearchPs = `'##HW_MONITOR_P'+'S1_START##'`;

    const batLines = [
      `@echo off`,
      `setlocal`,
      `set "SELF=%~f0"`,
      `set "TMPPS1=%TEMP%\\OptiGods-HW-Monitor.ps1"`,
      ``,
      `title Opti Gods by leaq  --  Hardware Monitor`,
      ``,
      `:: Self-copy to Desktop on first run so user can re-run anytime`,
      `PowerShell -NoProfile -ExecutionPolicy Bypass -Command ^`,
      `  "$d=$null;try{$r=(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -EA SilentlyContinue).Desktop;if($r){$d=[Environment]::ExpandEnvironmentVariables($r)}}catch{};if(-not $d -or -not(Test-Path $d)){try{$d=[Environment]::GetFolderPath('Desktop')}catch{}};if(-not $d -or -not(Test-Path $d)){$d=Join-Path $env:USERPROFILE 'Desktop'};$dst=Join-Path $d 'OptiGods-HW-Monitor.bat';if(-not(Test-Path $dst)){Copy-Item $env:SELF $dst -Force -EA SilentlyContinue}"`,
      ``,
      `:: Opti Gods website shortcut (.url) on Desktop`,
      `PowerShell -NoProfile -ExecutionPolicy Bypass -Command ^`,
      `  "$d=$null;try{$r=(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -EA SilentlyContinue).Desktop;if($r){$d=[Environment]::ExpandEnvironmentVariables($r)}}catch{};if(-not $d -or -not(Test-Path $d)){try{$d=[Environment]::GetFolderPath('Desktop')}catch{}};if(-not $d -or -not(Test-Path $d)){$d=Join-Path $env:USERPROFILE 'Desktop'};$dst=Join-Path $d 'Opti Gods.url';if(-not(Test-Path $dst)){[IO.File]::WriteAllText($dst,[char]91+'InternetShortcut'+[char]93+[char]13+[char]10+'URL=https://optigods.com'+[char]13+[char]10,[Text.Encoding]::ASCII)}"`,
      ``,
      `:: Extract embedded PS1`,
      `PowerShell -NoProfile -ExecutionPolicy Bypass -Command "$c=[IO.File]::ReadAllText($env:SELF,[Text.Encoding]::UTF8);$m=${markerSearchPs};$i=$c.IndexOf($m);if($i -ge 0){[IO.File]::WriteAllText($env:TMPPS1,$c.Substring($i+$m.Length),[Text.Encoding]::UTF8)}"`,
      ``,
      `if not exist "%TMPPS1%" (`,
      `  echo  [ERROR] Extraction failed. Re-download the BAT from the app.`,
      `  pause`,
      `  exit /b 1`,
      `)`,
      ``,
      `PowerShell -NoProfile -ExecutionPolicy Bypass -File "%TMPPS1%"`,
      `del "%TMPPS1%" 2>nul`,
      `echo.`,
      `pause`,
      `exit /b 0`,
      marker,
      ps1,
    ];

    const content = batLines.join('\r\n');
    const savedPath = await saveMonitorScript("OptiGods-HW-Monitor.bat", content, message => toast({ title: "Script could not be saved", description: message, variant: "destructive" }));
    if (savedPath === null) return;
    toast({
      title: "Hardware scan script saved",
      description: `${savedPath ? `Saved to ${savedPath}. ` : ""}Run OptiGods-HW-Monitor.bat, then drag the JSON it drops on your Desktop back here.`,
    });
  };

  const tempColor = (c: number) => c < 60 ? "text-emerald-400" : c < 80 ? "text-amber-400" : "text-red-400";
  const usedColor = (pct: number) => pct < 60 ? "text-emerald-400" : pct < 80 ? "text-amber-400" : "text-red-400";

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}
      className="rounded-lg border border-white/5 bg-zinc-900/60 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/5">
        <div className="flex items-center gap-2">
          <Thermometer className="w-4 h-4 text-red-400" />
          <span className="text-sm font-bold text-white">Live Hardware Monitor</span>
          {hw
            ? <span className="text-[10px] text-emerald-500/80">Data saved — drag again to refresh</span>
            : <span className="text-[10px] text-zinc-500">Download BAT → run it → drag the JSON here</span>
          }
        </div>
        <div className="flex items-center gap-2">
          {hw && (
            <button onClick={() => { try { localStorage.removeItem(HW_MONITOR_KEY); } catch {} setHw(null); onData?.(null as unknown as HwMonitorData); }} className="p-1 rounded text-zinc-600 hover:text-zinc-400 transition-colors" title="Clear saved data">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            data-testid="button-download-hw-monitor"
            onClick={downloadBat}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 border border-red-500/60 text-white text-xs font-bold uppercase tracking-wider transition-colors">
            <Download className="w-3.5 h-3.5" /> Download BAT
          </button>
        </div>
      </div>

      {!hw ? (
        <div
          onDragOver={e => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => fileRef.current?.click()}
          className={cn(
            "m-2 rounded-lg border-2 border-dashed flex flex-col items-center justify-center gap-1.5 py-4 cursor-pointer transition-all",
            dragging ? "border-red-500/60 bg-red-500/5" : "border-white/10 hover:border-white/20 hover:bg-white/[0.02]"
          )}>
          <input ref={fileRef} type="file" accept=".json" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) parseFile(f); }} />
          <Upload className="w-5 h-5 text-zinc-600" />
          <p className="text-[11px] text-zinc-500 text-center px-6">
            Drag <span className="font-mono text-zinc-400">OptiGods-HW-Monitor.json</span> here — saved to localStorage permanently
          </p>
          <p className="text-[10px] text-zinc-600 text-center px-6">Download the BAT above, run it once, drag the JSON — done forever</p>
          {parseError && <p className="text-[10px] text-red-400">{parseError}</p>}
        </div>
      ) : (
        <div className="p-2.5 space-y-2">
          {hw.timestamp && (
            <p className="text-[10px] text-zinc-600">Snapshot: {hw.timestamp}</p>
          )}
          {hw.system_model && (
            <div className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 rounded-lg border border-white/5 bg-zinc-900/60">
              <MonitorCheck className="w-3.5 h-3.5 text-red-400 shrink-0" />
              <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 shrink-0">My PC</span>
              <span className="min-w-0 text-white text-xs font-semibold [overflow-wrap:anywhere]">{normalizeSystemModel(hw.system_model)}</span>
            </div>
          )}
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-px auto-rows-fr">
            {hw.gpu_name && (
              <div className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
                <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1"><MonitorPlay className="w-3 h-3" /> GPU</p>
                <p className="text-white font-mono text-xs font-semibold leading-tight [overflow-wrap:anywhere]">{hw.gpu_name}</p>
                {hw.gpu_vram_total_mb && <p className="text-zinc-500 text-[10px]">{Math.round(hw.gpu_vram_total_mb / 1024)} GB VRAM</p>}
              </div>
            )}
            {hw.gpu_temp_c != null && (
              <div className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
                <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1"><Thermometer className="w-3 h-3" /> GPU Temp</p>
                <p className={cn("font-mono text-base font-black", tempColor(hw.gpu_temp_c))}>
                  <AnimatedNum value={hw.gpu_temp_c} suffix="°C" />
                </p>
                {hw.gpu_load_pct != null && (
                  <p className="text-zinc-500 text-[10px]"><AnimatedNum value={hw.gpu_load_pct} suffix="%" /> load</p>
                )}
              </div>
            )}
            {hw.gpu_fan_pct != null && (
              <div className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
                <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1"><Wind className="w-3 h-3" /> GPU Fan</p>
                <p className="font-mono text-base font-black text-white">
                  <AnimatedNum value={hw.gpu_fan_pct} suffix="%" />
                </p>
              </div>
            )}
            {hw.cpu_temp_c != null ? (
              <div className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
                <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1"><Cpu className="w-3 h-3" /> CPU Temp</p>
                <p className={cn("font-mono text-base font-black", tempColor(hw.cpu_temp_c))}>
                  <AnimatedNum value={hw.cpu_temp_c} suffix="°C" />
                </p>
                {hw.cpu_load_pct != null && (
                  <p className="text-zinc-500 text-[10px]"><AnimatedNum value={hw.cpu_load_pct} suffix="%" /> load</p>
                )}
              </div>
            ) : (
              <div className="min-w-0 p-2.5 rounded-lg border border-amber-500/10 bg-amber-500/[0.03]">
                <p className="text-[10px] uppercase tracking-wider text-amber-500/70 mb-1 flex items-center gap-1"><Cpu className="w-3 h-3" /> CPU Temp</p>
                <p className="text-amber-400 font-mono text-xs font-bold">N/A</p>
                <p className="text-[9px] text-zinc-600 mt-0.5">AMD Ryzen desktop — ACPI not exposed. Use HWiNFO64.</p>
              </div>
            )}
            {hw.ram_used_pct != null && (
              <div className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
                <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1"><MemoryStick className="w-3 h-3" /> RAM</p>
                <p className={cn("font-mono text-base font-black", usedColor(hw.ram_used_pct))}>
                  <AnimatedNum value={hw.ram_used_pct} suffix="%" />
                </p>
                {hw.ram_total_gb && hw.ram_free_gb != null && (
                  <p className="text-zinc-500 text-[10px]">{hw.ram_free_gb} GB free / {hw.ram_total_gb} GB
                    {hw.ram_mhz && hw.ram_mhz > 0 ? ` · ${hw.ram_mhz} MHz` : ""}
                  </p>
                )}
              </div>
            )}
          </div>
          {hw.fans && hw.fans.length > 0 && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-1.5">
                Fans detected: {hw.fan_count ?? hw.fans.length}
              </p>
              <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-px auto-rows-fr">
                {hw.fans.map((f, i) => (
                  <div key={i} className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1">
                      <Wind className="w-3 h-3" /> Fan {i + 1}
                    </p>
                    <p className="text-white font-mono text-xs font-semibold leading-tight [overflow-wrap:anywhere]">{f.name}</p>
                    {f.speed_rpm != null && f.speed_rpm > 0 ? (
                      <p className="text-zinc-500 text-[10px]">
                        <AnimatedNum value={f.speed_rpm} /> RPM
                      </p>
                    ) : f.speed_pct != null ? (
                      <p className="text-zinc-500 text-[10px]">
                        <AnimatedNum value={f.speed_pct} suffix="%" />
                      </p>
                    ) : (
                      <p className="text-zinc-600 text-[10px]">Speed not exposed via WMI</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
          {hw.disks && hw.disks.length > 0 && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-px auto-rows-fr">
              {hw.disks.map(d => (
                <div key={d.drive} className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
                  <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1"><HardDrive className="w-3 h-3" /> {d.drive}</p>
                  <p className={cn("font-mono text-base font-black", usedColor(d.used_pct))}>{d.used_pct}%</p>
                  <p className="text-zinc-500 text-[10px]">{d.free_gb} GB free / {d.size_gb} GB</p>
                </div>
              ))}
            </div>
          )}
          {hw.cpu_temp_note && hw.cpu_temp_c == null && (
            <p className="text-[10px] text-zinc-600 flex items-start gap-1.5">
              <AlertTriangle className="w-3 h-3 text-amber-500/60 shrink-0 mt-0.5" />
              {hw.cpu_temp_note}
            </p>
          )}
        </div>
      )}
    </motion.div>
  );
}

// ── Live Monitor Panel ────────────────────────────────────────────────────────
export function LiveMonitorPanel() {
  const hw = useHardwareInfo();
  const stats = useLiveStats(hw.ramGB);
  const { toast } = useToast();
  const [sensorSetupBusy, setSensorSetupBusy] = useState(false);
  const enableCpuSensors = async () => {
    if (sensorSetupBusy || !isNative()) return;
    setSensorSetupBusy(true);
    try {
      const message = await prepareCpuMonitoring();
      toast({ title: "CPU sensor setup", description: message });
    } catch (error) {
      toast({ title: "CPU sensor setup did not complete", description: error instanceof Error ? error.message : String(error), variant: "destructive" });
    } finally { setSensorSetupBusy(false); }
  };

  const downloadLiveBat = async () => {
    const postUrl = apiUrl('/api/hw-live');
    const markerKey = '##LIVE_MONITOR_PS1##';
    const markerSearchPs = `'##LIVE_MON'+'ITOR_PS1##'`;

    const ps1Lines = [
      `$ErrorActionPreference = 'SilentlyContinue'`,
      `$postUrl = '${postUrl}'`,
      `$startedAt = Get-Date`,
      `$samples = New-Object 'System.Collections.Generic.List[object]'`,
      `$stopRequested = $false`,
      ``,
      `Write-Host ""`,
      `Write-Host "  Opti Gods -- Live Hardware Monitor" -ForegroundColor Red`,
      `Write-Host "  Posts real-time CPU/GPU/RAM stats to: $postUrl" -ForegroundColor DarkGray`,
      `Write-Host "  Press Q or Esc to stop and save a JSON log to your Desktop." -ForegroundColor Yellow`,
      `Write-Host "  Ctrl+C also runs the save cleanup." -ForegroundColor DarkGray`,
      `Write-Host ""`,
      ``,
      `# Locate nvidia-smi`,
      `$smiExe = $null`,
      `$smiCmd = Get-Command "nvidia-smi.exe" -EA SilentlyContinue`,
      `if ($smiCmd) { $smiExe = $smiCmd.Source }`,
      `else { @("$env:SystemRoot\\System32\\nvidia-smi.exe","C:\\Windows\\System32\\nvidia-smi.exe","$env:ProgramFiles\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe") | ForEach-Object { if (!$smiExe -and (Test-Path $_)) { $smiExe = $_ } } }`,
      `if ($smiExe) { Write-Host "  [NVIDIA] nvidia-smi found: $smiExe" -ForegroundColor Green }`,
      `else { Write-Host "  [INFO] nvidia-smi not found — GPU load/temp will be omitted (NVIDIA driver not installed or GTX card)" -ForegroundColor DarkGray }`,
      `Write-Host ""`,
      ``,
      `try {`,
      `while (-not $stopRequested) {`,
      `  $d = @{}`,
      `  # GPU`,
      `  if ($smiExe) {`,
      `    $raw = (& $smiExe --query-gpu=temperature.gpu --format=csv,noheader 2>$null).Trim()`,
      `    if ($raw -match '^\\d+$') { $d.gpu_temp_c = [int]$raw }`,
      `    $raw = (& $smiExe --query-gpu=utilization.gpu --format=csv,noheader,nounits 2>$null).Trim()`,
      `    if ($raw -match '^\\d+$') { $d.gpu_load_pct = [int]$raw }`,
      `  }`,
      `  # CPU load`,
      `  try {`,
      `    $ld = (Get-Counter '\\Processor(_Total)\\% Processor Time' -SampleInterval 1 -MaxSamples 1 -EA SilentlyContinue).CounterSamples[0].CookedValue`,
      `    if ($null -ne $ld) { $d.cpu_load_pct = [math]::Round($ld,1) }`,
      `  } catch {}`,
      `  # CPU temp (ACPI / OHM / LHM)`,
      `  $cpuT = $null`,
      `  try { $z = Get-WmiObject -Namespace "root\\wmi" -Class MSAcpi_ThermalZoneTemperature -EA SilentlyContinue; if ($z) { $temps = $z | ForEach-Object { [math]::Round($_.CurrentTemperature/10-273.15,1) } | Where-Object { $_ -gt 5 -and $_ -lt 120 }; if ($temps) { $cpuT = ($temps | Measure-Object -Maximum).Maximum } } } catch {}`,
      `  if (-not $cpuT) { try { $ohm = Get-WmiObject -Namespace "root\\OpenHardwareMonitor" -Class Sensor -EA SilentlyContinue | Where-Object { $_.SensorType -eq "Temperature" -and $_.Name -match "CPU Package|CPU Core|Tdie|CPU CCD" }; if ($ohm) { $v=($ohm|Measure-Object -Property Value -Maximum).Maximum; if($v-gt 5 -and $v-lt 120){$cpuT=[math]::Round($v,1)} } } catch {} }`,
      `  if (-not $cpuT) { try { $lhm = Get-WmiObject -Namespace "root\\LibreHardwareMonitor" -Class Sensor -EA SilentlyContinue | Where-Object { $_.SensorType -eq "Temperature" -and $_.Name -match "CPU Package|Core|Tdie" }; if ($lhm) { $v=($lhm|Measure-Object -Property Value -Maximum).Maximum; if($v-gt 5 -and $v-lt 120){$cpuT=[math]::Round($v,1)} } } catch {} }`,
      `  if ($null -ne $cpuT) { $d.cpu_temp_c = $cpuT }`,
      `  # RAM`,
      `  try { $os2 = Get-CimInstance Win32_OperatingSystem -EA SilentlyContinue; if ($os2) { $d.ram_total_gb=[math]::Round($os2.TotalVisibleMemorySize/1MB,1); $d.ram_free_gb=[math]::Round($os2.FreePhysicalMemory/1MB,1); $d.ram_used_pct=[math]::Round(100*(1-$os2.FreePhysicalMemory/$os2.TotalVisibleMemorySize),1) } } catch {}`,
      `  $d.timestamp = (Get-Date).ToString('o')`,
      `  $samples.Add($d)`,
      `  # POST to Opti Gods`,
      `  $json = $d | ConvertTo-Json -Compress`,
      `  try { Invoke-WebRequest -Uri $postUrl -Method POST -Body $json -ContentType 'application/json' -UseBasicParsing -TimeoutSec 3 | Out-Null } catch {}`,
      `  for ($wait = 0; $wait -lt 20; $wait++) {`,
      `    try {`,
      `      if ([Console]::KeyAvailable) {`,
      `        $key = [Console]::ReadKey($true)`,
      `        if ($key.KeyChar -eq 'q' -or $key.Key -eq 'Escape') { $stopRequested = $true; break }`,
      `      }`,
      `    } catch {}`,
      `    Start-Sleep -Milliseconds 100`,
      `  }`,
      `}`,
      `} finally {`,
      `  try {`,
      `    $desktop = [Environment]::GetFolderPath('Desktop')`,
      `    $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')`,
      `    $outPath = Join-Path $desktop ("OptiGods-Live-Monitor-" + $stamp + ".json")`,
      `    $log = [ordered]@{`,
      `      schema_version = 1`,
      `      recorder = "Opti Gods Live Hardware Monitor"`,
      `      started_at = $startedAt.ToString('o')`,
      `      stopped_at = (Get-Date).ToString('o')`,
      `      interval_seconds = 2`,
      `      sample_count = $samples.Count`,
      `      samples = @($samples.ToArray())`,
      `    }`,
      `    [IO.File]::WriteAllText($outPath, ($log | ConvertTo-Json -Depth 6))`,
      `    Write-Host ""`,
      `    Write-Host "  [OK] JSON recording saved: $outPath" -ForegroundColor Green`,
      `    Write-Host "  Samples: $($samples.Count)" -ForegroundColor DarkGray`,
      `  } catch { Write-Host "  [ERROR] Could not save the JSON log: $_" -ForegroundColor Red }`,
      `}`,
    ].join('\r\n');

    const batLines = [
      `@echo off`,
      `setlocal`,
      `set "SELF=%~f0"`,
      `set "TMPPS1=%TEMP%\\OptiGods-Live-Monitor.ps1"`,
      `set "DESKTOP=%USERPROFILE%\\Desktop"`,
      `title Opti Gods -- Live Hardware Monitor`,
      `:: Copy to Desktop for easy re-use (only if not already there)`,
      `if not exist "%DESKTOP%\\OptiGods-Live-Monitor.bat" (`,
      `  copy "%SELF%" "%DESKTOP%\\OptiGods-Live-Monitor.bat" >nul 2>&1`,
      `  if not errorlevel 1 echo [OK] Saved to Desktop for quick re-use.`,
      `)`,
      `PowerShell -NoProfile -ExecutionPolicy Bypass -Command "$c=[IO.File]::ReadAllText($env:SELF,[Text.Encoding]::UTF8);$m=${markerSearchPs};$i=$c.IndexOf($m);if($i -ge 0){[IO.File]::WriteAllText($env:TMPPS1,$c.Substring($i+$m.Length),[Text.Encoding]::UTF8)}"`,
      `if not exist "%TMPPS1%" (echo [ERROR] Extraction failed & pause & exit /b 1)`,
      `PowerShell -NoProfile -ExecutionPolicy Bypass -File "%TMPPS1%"`,
      `del "%TMPPS1%" 2>nul`,
      `exit /b 0`,
      markerKey,
      ps1Lines,
    ].join('\r\n');

    const savedPath = await saveMonitorScript("OptiGods-Live-Monitor.bat", batLines, message => toast({ title: "Live Monitor script could not be saved", description: message, variant: "destructive" }));
    if (savedPath === null) return;
    toast({
      title: "Live Monitor script saved",
      description: `${savedPath ? `Saved to ${savedPath}. ` : ""}Nothing is recorded yet: run OptiGods-Live-Monitor.bat, then press Q or Esc to stop. That writes OptiGods-Live-Monitor-<time>.json to your Desktop.`,
    });
  };

  const tempColor = (c: number) => c < 60 ? "text-emerald-400" : c < 80 ? "text-amber-400" : "text-red-400";

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 }}
      className="rounded-lg border border-white/5 bg-zinc-900/60 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/5">
        <div className="flex items-center gap-2">
          <Radio className={cn("w-4 h-4", stats.isLive && !stats.isStale ? "text-emerald-400" : stats.isStale ? "text-amber-400" : "text-zinc-600")} />
          <span className="text-sm font-bold text-white">Live Monitor</span>
          {stats.isLive && !stats.isStale ? (
            <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              Live
            </span>
          ) : stats.isStale ? (
            <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-400">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              Paused
            </span>
          ) : (
            <span className="text-[10px] text-zinc-600">BAT not running</span>
          )}
        </div>
        <button
          data-testid="button-download-live-monitor"
          onClick={downloadLiveBat}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800/80 hover:bg-zinc-700/80 border border-white/8 hover:border-white/15 text-zinc-300 text-[10px] font-bold uppercase tracking-wider transition-colors">
          <Download className="w-3 h-3" /> Download BAT
        </button>
      </div>

      {isNative() && stats.cpuTemp == null && (
        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-white/5 px-2.5 py-1.5 text-[10px] text-zinc-400">
          <span>{stats.cpuSensorStatus === "driver_required"
            ? "Read CPU enables the official signed sensor driver in the app."
            : stats.cpuSensorStatus === "sensor_unavailable"
              ? "CPU sensor unavailable. Security settings or hardware may limit access."
              : "CPU sensors starting or unavailable."}</span>
          <button onClick={() => void enableCpuSensors()} disabled={sensorSetupBusy}
            className="rounded border border-red-500/30 px-2 py-1 font-bold text-red-300 disabled:opacity-50">
            {sensorSetupBusy ? "Reading CPU…" : "Read CPU"}
          </button>
        </div>
      )}
      {stats.isLive ? (
        <div className="p-2 grid grid-cols-2 lg:grid-cols-4 gap-px auto-rows-fr">
          <div className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1"><Cpu className="w-3 h-3" /> CPU</p>
            <p className={cn("font-mono text-base font-black", stats.cpuKnown === false ? "text-zinc-600" : "text-white")} data-testid="live-monitor-cpu">{stats.cpuKnown === false ? "—" : `${stats.cpuUsage}%`}</p>
            {stats.cpuTemp != null && (
              <p title={stats.cpuSensorName || "CPU temperature sensor"} className={cn("text-[10px]", tempColor(stats.cpuTemp))}>{stats.cpuTemp}°C · CPU sensor</p>
            )}
            {stats.cpuTemp == null && <p className="text-[10px] text-zinc-500">Temperature unavailable</p>}
          </div>
          <div className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1"><MonitorPlay className="w-3 h-3" /> GPU</p>
            <p className={cn("font-mono text-base font-black", stats.gpuKnown === false ? "text-zinc-600" : "text-white")} data-testid="live-monitor-gpu">{stats.gpuKnown === false ? "—" : `${stats.gpuUsage}%`}</p>
            {stats.gpuTemp != null && (
              <p className={cn("text-[10px]", tempColor(stats.gpuTemp))}>{stats.gpuTemp}°C</p>
            )}
            {stats.gpuTemp == null && <p className="text-[10px] text-zinc-500">Temperature unavailable</p>}
          </div>
          <div className="min-w-0 p-2.5 rounded-lg border border-white/5 bg-zinc-950/40">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1 flex items-center gap-1"><MemoryStick className="w-3 h-3" /> RAM</p>
            <p className={cn("font-mono text-base font-black", stats.ramKnown === false ? "text-zinc-600" : "text-white")} data-testid="live-monitor-ram">{stats.ramKnown === false ? "—" : `${stats.ramPct}%`}</p>
            <p className="text-zinc-500 text-[10px]">{stats.ramKnown === false ? "Not read" : `${stats.ramUsedGB} / ${stats.ramTotalGB} GB`}</p>
          </div>
          <div className={cn("min-w-0 p-2.5 rounded-lg border", stats.isStale ? "border-amber-500/10 bg-amber-500/[0.03]" : "border-emerald-500/10 bg-emerald-500/[0.03]")}>
            <p className={cn("text-[10px] uppercase tracking-wider mb-1 flex items-center gap-1", stats.isStale ? "text-amber-500/70" : "text-emerald-500/70")}><Activity className="w-3 h-3" /> Status</p>
            {stats.isStale ? (
              <>
                <p className="text-amber-400 font-mono text-xs font-bold">Paused</p>
                <p className="text-zinc-600 text-[10px]">Last values shown</p>
              </>
            ) : (
              <>
                <p className="text-emerald-400 font-mono text-xs font-bold">Streaming</p>
                <p className="text-zinc-600 text-[10px]">
                  {stats.sampledAt ? `Read ${Math.max(0, Math.round((Date.now() - stats.sampledAt) / 1000))}s ago · every 2s` : "Every 2s"}
                </p>
              </>
            )}
          </div>
        </div>
      ) : null}
      {stats.isLive && stats.telemetryError && (
        <p className="border-t border-white/5 px-3 py-1.5 text-[10px] text-amber-400" data-testid="live-monitor-telemetry-error">
          Some readings were unavailable: {stats.telemetryError}
        </p>
      )}
      {!stats.isLive && (
        <div className="p-3 flex items-start gap-2">
          <div className="p-1.5 rounded-lg bg-zinc-800/60 border border-white/5 shrink-0">
            <Download className="w-4 h-4 text-zinc-500" />
          </div>
          <div>
            <p className="text-xs text-zinc-300 font-medium mb-0.5">Real-time CPU / GPU / RAM stats</p>
            <p className="text-[10px] text-zinc-500 leading-snug">
              Download the BAT above and run it while gaming. Press Q or Esc to stop and save the captured samples as a JSON log on your Desktop.
            </p>
            <p className="text-[9px] text-zinc-600 mt-1">
              Uses <span className="font-mono text-zinc-500">nvidia-smi</span> for GPU · WMI for CPU/RAM · ACPI/OHM for CPU temp
            </p>
          </div>
        </div>
      )}
    </motion.div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function SystemScanPage() {
  const hw = useHardwareInfo();
  const os = useOsDetection();
  const { toast } = useToast();
  const [nativeScan, setNativeScan] = useState<NativeHardwareScan | null>(() => loadNativeScan());
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  // HW Monitor JSON data — seeded from localStorage so temps/fans persist across sessions
  const [hwMonitorData, setHwMonitorData] = useState<HwMonitorData | null>(() => loadHwMonitor());
  const native = isNative();

  const runScan = useCallback(() => {
    setScanning(true);
    setScanError(null);
    scanHardware()
      .then(async data => {
        setNativeScan(data);
        setScanError(null);
        if (data) {
          await uploadValidatedHardwareScan(data);
          saveNativeScan(data);
          // Bridge native scan into optigods-sysinfo so smart-recs on every page use WMI data
           saveScannedInfo({
            GPU:         data.gpu  || undefined,
            CPU:         data.cpu  || undefined,
            Cores:       data.cpu_cores ?? undefined,
            Threads:     data.cpu_threads ?? undefined,
            PerformanceCores: data.cpu_performance_cores ?? undefined,
            PerformanceThreads: data.cpu_performance_threads ?? undefined,
            EfficiencyCores: data.cpu_efficiency_cores ?? undefined,
            EfficiencyThreads: data.cpu_efficiency_threads ?? undefined,
            RAM_GB:      data.ram_gb    ?? undefined,
            RAM_MHz:     data.ram_mhz   ?? undefined,
            VRAM_MB:     data.vram_mb ?? undefined,
            Motherboard: data.motherboard ?? undefined,
            Chassis:     data.chassis ?? undefined,
            CoolingType: data.cooling_type ?? undefined,
            RefreshHz:   data.refresh_hz ?? undefined,
            NicVendor:   data.nic_vendor ?? undefined,
            Anticheats:  data.anticheats,
            OsName:      data.os_name ?? undefined,
            OsBuild:     data.os_build ?? undefined,
            SystemModel: data.system_model ?? undefined,
            IsLaptop:    data.is_laptop ?? undefined,
          });
           // A native scan is a completed user action. Mark it as an audible
           // success so the desktop app gives feedback even when the results
           // panel is below the fold.
           toast({ title: "Instant Scan complete", description: "Hardware validated and ready for your PC-specific recommendations.", variant: "success" });
        }
      })
      .catch(err => {
        const message = err instanceof Error ? err.message : String(err);
        setScanError(message);
        toast({
          title: "Instant Scan failed",
          description: message || "The hardware scan could not be validated.",
          variant: "destructive",
        });
        playFeedbackSound(true);
      })
      .finally(() => setScanning(false));
  }, []);

  useEffect(() => {
    if (native) runScan();
  }, [native, runScan]);

  const loading = native ? (scanning && !nativeScan) : hw.loading;

  // Is the system "not detected"? True when web mode with no scanned localStorage data
  const notDetected = !native && !hw.scanned && !hw.gpuName.includes(" ");

  return (
    <AppLayout>
      <div className="w-full min-w-0 space-y-2">
        {/* Header */}
        <header>
          <div className="flex items-center gap-2 mb-1">
            <div className="p-1.5 rounded-lg bg-red-500/10 border border-red-500/20">
              <Activity className="w-4 h-4 text-red-400" />
            </div>
            <h1 className="text-xl font-display font-bold text-white">System Scan</h1>
            {native && (
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-red-500/10 border border-red-500/20 text-red-400">
                Native — Deep Scan
              </span>
            )}
            {native && (
              <button
                data-testid="button-instant-scan-header"
                onClick={runScan}
                disabled={scanning}
                className="ml-auto flex items-center gap-2 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white text-xs font-bold uppercase tracking-wider transition-colors"
              >
                {scanning
                  ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Scanning…</>
                  : <><Zap className="w-3.5 h-3.5" /> Instant Scan</>}
              </button>
            )}
          </div>
          <p className="text-xs text-zinc-500">
            {native
              ? "Hardware scan and live monitoring — real sensor temperatures when available."
              : "Browser-level hardware detection. Run a native scan for full accuracy including temps and fan count."}
          </p>
        </header>

        {/* My PC — system model banner (shown when scan data includes model) */}
        {(() => {
          const model = normalizeSystemModel(nativeScan?.system_model || hw.systemModel);
          if (!model) return null;
          return (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              data-testid="banner-my-pc"
              className="flex items-center gap-2.5 px-3 py-2 rounded-xl border border-white/8 bg-zinc-900/70"
            >
              <div className="p-1.5 rounded-lg bg-zinc-800/80 border border-white/8 shrink-0">
                <MonitorCheck className="w-4 h-4 text-red-400" />
              </div>
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-0.5">My PC</p>
                <p className="text-white font-semibold text-xs [overflow-wrap:anywhere]" data-testid="text-system-model">{model}</p>
              </div>
            </motion.div>
          );
        })()}

        {/* Loading */}
        {loading && (
          <div className="flex items-center justify-center py-8 text-zinc-500">
            <Loader2 className="w-5 h-5 animate-spin mr-2" />
            {native ? "Running deep hardware scan…" : "Scanning hardware…"}
          </div>
        )}

        {/* Native success */}
        {!loading && native && nativeScan && (
          <NativeScanResults
            scan={nativeScan}
            onRescan={runScan}
            rescanning={scanning}
            hwMonitor={hwMonitorData}
          />
        )}

        {/* Smart Recs Breakdown — shown for both native and web after hardware is known */}
        {!loading && <SmartRecsBreakdown />}

        {/* Native error */}
        {!loading && native && scanError && (
          <div className="space-y-2">
            <div className="rounded-lg border border-red-500/20 bg-red-500/[0.04] p-2.5 text-xs text-red-400 flex items-center justify-between gap-3">
              <span>Scan failed: {scanError}</span>
              <button
                onClick={runScan}
                disabled={scanning}
                className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-xs font-bold hover:bg-red-500/20 transition-colors"
              >
                <RefreshCw className={cn("w-3.5 h-3.5", scanning && "animate-spin")} />
                Retry
              </button>
            </div>
            {/* Fallback browser stats */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-px auto-rows-fr">
              <Stat icon={MonitorPlay} label="GPU" value={hw.gpuName || "Unknown"} />
              <Stat icon={Cpu} label="CPU" value={hw.cpuLabel || "Unknown"} />
              <Stat icon={MemoryStick} label="RAM" value={hw.ramGB ? `${hw.ramGB} GB` : "Browser-limited"} />
              <Stat icon={HardDrive} label="OS" value={os.os || "Detecting…"} sub={os.build ? `Build ${os.build}` : undefined} />
              <Stat icon={Sparkles} label="Form Factor" value={hw.isLaptop ? "Laptop" : "Desktop"} />
            </div>
          </div>
        )}

        {/* Web — not detected, show CTA */}
        {!loading && !native && notDetected && (
          <NotDetectedPanel onScan={runScan} scanning={scanning} />
        )}

        {/* Web — partial/full browser detection */}
        {!loading && !native && !notDetected && (
          <div className="space-y-2">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-px auto-rows-fr">
              <Stat icon={MonitorPlay} label="GPU" value={hw.gpuName || "Unknown"}
                sub={[hw.isNvidia && "NVIDIA", hw.isAmd && "AMD", hw.isIntel && "Intel"].filter(Boolean).join(" · ") || undefined} />
              <Stat icon={Cpu} label="CPU" value={hw.cpuLabel || "Unknown"}
                sub={hw.cpuCores ? `${hw.cpuCores} threads` : undefined} />
              <Stat icon={MemoryStick} label="RAM"
                value={hw.ramGB ? `${hw.ramGB} GB` : "Browser-limited"}
                sub={hwMonitorData?.ram_mhz ? `${hwMonitorData.ram_mhz} MHz` : undefined} />
              <Stat icon={HardDrive} label="OS" value={os.os || "Detecting…"}
                sub={os.build ? `Build ${os.build}` : undefined} />
              <Stat icon={Sparkles} label="Form Factor" value={hw.isLaptop ? "Laptop" : "Desktop"} />
              {/* Cooling — populated from HW Monitor BAT JSON once the user imports it */}
              {hwMonitorData && (hwMonitorData.fan_count ?? 0) > 0 && (
                <Stat icon={Wind} label="Cooling"
                  value={`${hwMonitorData.fan_count} Fan${hwMonitorData.fan_count === 1 ? "" : "s"}`}
                  sub="From HW Monitor scan" />
              )}
            </div>

            {/* Unlock deeper scan hint — hide once HW Monitor data is loaded */}
            {!hwMonitorData && (
              <div className="rounded-lg border border-white/5 bg-zinc-950/30 px-3 py-2 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Wind className="w-4 h-4 text-zinc-600 shrink-0" />
                  <p className="text-[11px] text-zinc-500">
                    Fan count and CPU temperature require the native app — or run the HW Monitor BAT below.
                  </p>
                </div>
                <a
                  href="https://github.com"
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 flex items-center gap-1 text-[10px] font-bold text-red-400 hover:text-red-300 transition-colors"
                >
                  Get the app <ChevronRight className="w-3 h-3" />
                </a>
              </div>
            )}
          </div>
        )}

      </div>
    </AppLayout>
  );
}
