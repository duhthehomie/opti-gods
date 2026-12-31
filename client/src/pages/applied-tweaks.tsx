import { useEffect, useRef, useState } from "react";
import { AppLayout } from "@/components/layout/app-layout";
import { isNative, saveDiagnosticLog, scanHardware, undoTweak, type NativeHardwareScan } from "@/lib/tauri-bridge";
import { getAppliedTweakSources, withLiveRunSuccesses } from "@/lib/applied-tweak-state";
import { filterAppliedTweakIds, getAppliedTweakTimestamp, sortAppliedTweakIds } from "@/lib/applied-tweak-list";
import { isCurrentNvidiaPresetVerified } from "@/lib/nvidia-preset-eligibility";
import { apiUrl } from "@/lib/api-base";
import { countTweakRunItemsWithStatus, getCompatibleScriptRetryIds, getVerifiedNvidiaVibranceMessage, type TweakRunTab } from "@/lib/tweak-run-outcome";
import { getNativeErrorMessage } from "@/lib/native-error";
import { getNativeAuthHeaders } from "@/lib/queryClient";
import {
  isNativeTweakRunStuck,
  isScriptOnlyTweakId,
  recordScriptTweakProgress,
  recordScriptTweakResult,
  recoverStuckNativeTweakRun,
  runScriptOnlyTweak,
} from "@/lib/native-tweak-runner";
import { FREE_NATIVE_TWEAK_LIMIT, FREE_INSTANT_TWEAK_ID_SET, SERVER_UNDO_TWEAK_ID_SET } from "@shared/native-tweak-ids";
import { useOptimizationStore } from "@/store/use-optimization-store";
import { getTweakMeta } from "@/lib/tweak-registry";
import { getHardwareAwareTweakTitle, getTweakCompatibility } from "@/lib/tweak-compatibility";
import { getScannedInfo } from "@/hooks/use-hardware-info";
import { APP_VERSION } from "@/generated/version";
import { useToast } from "@/hooks/use-toast";
import { playOptimizationActionSound, RESTART_TO_SEE_CHANGES } from "@/lib/action-sound";
import {
  applyTweakBatch,
  isNvidiaAction,
  clearQueuedTweakBatch,
  hasNativeTweakRunInFlight,
  readNativeTweakRun,
  readQueuedTweakBatch,
  readQueuedTweakBatchOptions,
  readQueuedTweakBatchSkippedIds,
  stopNativeTweakRun,
  subscribeNativeTweakRun,
  type NativeTweakRunState,
  type BulkTweakResult,
  type TweakRunProgress,
} from "@/lib/native-tweak-runner";
import { AlertCircle, CheckCircle2, Download, Loader2, Play, RefreshCw, Undo2, ShieldCheck, Radio, RotateCcw, Square, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";

const TOKEN_KEY = "optigods-native-undo-tokens";
type LedgerView = "selected" | "applied" | "failed";

function initialLedgerView(): LedgerView {
  const requested = new URLSearchParams(window.location.search).get("view");
  return requested === "selected" || requested === "failed" ? requested : "applied";
}

function tokenFor(id: string) { try { return (JSON.parse(localStorage.getItem(TOKEN_KEY) || "{}") as Record<string,string>)[id] || null; } catch { return null; } }
function summarizeFailures(failures: { id: string; message: string }[], appliedCount: number): string {
  if (!failures.length) return "Every selected tweak succeeded or was already recorded as applied. Restart your PC for the full boost.";
  const messages = Array.from(new Set(failures.map(failure => failure.message))).slice(0, 2);
  const detail = messages.join(" ");
  const remaining = failures.length - messages.length;
  return `${appliedCount} applied. ${failures.length} failed. ${detail}${remaining > 0 ? ` ${remaining} other result${remaining === 1 ? "" : "s"} are listed below.` : ""}`;
}

function getRunCompatibility(item: Pick<TweakRunProgress, "id" | "status" | "message">): { ok: boolean; reason?: string } {
  const savedScanResult = getTweakCompatibility(item.id);
  if (isNvidiaAction(item.id) && savedScanResult.ok
      && /Control Panel.*(control|navigation|accessible|verification)|automation/i.test(item.message || "")) {
    return savedScanResult;
  }
  const runtimeLooksIncompatible = (item.status === "skipped" && !isScriptOnlyTweakId(item.id))
    || (item.status === "failed"
      && /not for this system|not compatible|not supported|not detected|requires exactly|hybrid|multi[- ]gpu|ambiguous display|did not expose|unavailable/i.test(item.message || ""));
  return runtimeLooksIncompatible
    ? { ok: false, reason: item.message || "Windows rejected this hardware configuration." }
    : savedScanResult;
}

async function downloadUndoScript(id: string): Promise<boolean> {
  const sessionToken = localStorage.getItem("optigods_session_v2");
  const res = await fetch(apiUrl("/api/script/undo"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, sessionToken }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.message || `Undo failed (${res.status})`);
  }
  const granular = res.headers.get("X-Undo-Available") === "true";
  const text = await res.text();
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `OptiGods-Undo-${id}.bat`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return granular;
}

async function downloadRunDiagnosticLog(
  runState: NativeTweakRunState | null,
  items: TweakRunProgress[],
  nativeState: Record<string, boolean>,
): Promise<string> {
  let hardware: NativeHardwareScan | null = null;
  let hardwareSource = "not available";
  if (isNative()) {
    try {
      hardware = await scanHardware();
      if (hardware) hardwareSource = "live native WMI scan";
    } catch {
      // Fall through to the last saved scan so the log still identifies the PC.
    }
  }
  if (!hardware) {
    const saved = getScannedInfo();
    if (saved) {
      hardware = {
        cpu: saved.CPU || "unknown",
        gpu: saved.GPU || "unknown",
        vram_mb: saved.VRAM_MB ?? null,
        ram_gb: saved.RAM_GB ?? null,
        ram_mhz: saved.RAM_MHz ?? null,
        motherboard: saved.Motherboard ?? null,
        chassis: saved.Chassis ?? null,
        cooling_type: saved.CoolingType ?? null,
        fan_count: null,
        cpu_temp_c: null,
        refresh_hz: saved.RefreshHz ?? null,
        nic_vendor: saved.NicVendor ?? null,
        network_ssid: null,
        network_band: null,
        anticheats: saved.Anticheats ?? [],
        system_model: saved.SystemModel ?? null,
        os_name: saved.OsName ?? null,
        os_build: saved.OsBuild ?? null,
        cpu_cores: saved.Cores ?? null,
        cpu_threads: saved.Threads ?? null,
        is_laptop: saved.IsLaptop ?? null,
      };
      hardwareSource = "last saved hardware scan";
    }
  }
  const generatedAt = new Date().toISOString();
  const applied = items.filter(item => item.status === "applied");
  const skipped = items.filter(item => item.status === "skipped");
  const failed = items.filter(item => item.status === "failed");
  const stopped = items.filter(item => item.status === "stopped");
  const pending = items.filter(item => item.status === "queued" || item.status === "running");
  const lines = [
    "Opti Gods V5 — Tweak Run Diagnostic Log",
    "========================================",
    `Generated: ${generatedAt}`,
    `App version: ${APP_VERSION}`,
    `Page: ${window.location.href}`,
    `Native Windows app: ${isNative() ? "yes" : "no"}`,
    `User agent: ${navigator.userAgent}`,
    `Platform: ${navigator.platform || "unknown"}`,
        "",
        "Exact hardware snapshot",
        "------------------------",
        `Hardware source: ${hardwareSource}`,
        `CPU: ${hardware?.cpu || "unknown"}`,
        `CPU cores / threads: ${hardware?.cpu_cores ?? "unknown"} / ${hardware?.cpu_threads ?? "unknown"}`,
        `GPU(s): ${hardware?.gpu || "unknown"}`,
        `VRAM: ${hardware?.vram_mb != null ? `${hardware.vram_mb} MB` : "unknown"}`,
        `RAM: ${hardware?.ram_gb != null ? `${hardware.ram_gb} GB` : "unknown"}${hardware?.ram_mhz ? ` @ ${hardware.ram_mhz} MHz` : ""}`,
        `Motherboard: ${hardware?.motherboard || "unknown"}`,
        `System model: ${hardware?.system_model || "unknown"}`,
        `Chassis / laptop: ${hardware?.chassis || "unknown"} / ${hardware?.is_laptop == null ? "unknown" : hardware.is_laptop ? "yes" : "no"}`,
        `Cooling: ${hardware?.cooling_type || "unknown"}; fans: ${hardware?.fan_count ?? "unknown"}`,
        `OS: ${hardware?.os_name || "unknown"}${hardware?.os_build ? ` (build ${hardware.os_build})` : ""}`,
        `Display refresh: ${hardware?.refresh_hz != null ? `${hardware.refresh_hz} Hz` : "unknown"}`,
        `Network adapter vendor: ${hardware?.nic_vendor || "unknown"}`,
        `Anti-cheat services: ${hardware?.anticheats?.length ? hardware.anticheats.join(", ") : "none detected"}`,
    "",
    "Run context",
    "-----------",
    `Run ID: ${runState?.runId || "not persisted"}`,
    `Run status: ${runState?.status || "unknown"}`,
    `Started: ${runState?.startedAt ? new Date(runState.startedAt).toISOString() : "unknown"}`,
    `Finished: ${runState?.finishedAt ? new Date(runState.finishedAt).toISOString() : "not finished"}`,
    `Stop requested: ${runState?.stopRequested ? "yes" : "no"}`,
    `Total selected: ${items.length}`,
    `Applied: ${applied.length}`,
    `Skipped as incompatible: ${skipped.length}`,
    `Failed: ${failed.length}`,
    `Stopped: ${stopped.length}`,
    `Still queued/running: ${pending.length}`,
    `Tweaks with a Windows readback check that currently pass (script tweaks without readback are not counted here): ${Object.keys(nativeState).filter(id => nativeState[id]).length}`,
    "",
    "Complete tweak results",
    "----------------------",
    ...items.map(item => {
      const meta = getTweakMeta(item.id);
      const compatibility = getRunCompatibility(item);
      const compatibilityLine = compatibility.ok
        ? "compatible according to the saved hardware scan"
        : `INCOMPATIBLE / hardware-specific: ${compatibility.reason || item.message || "Windows rejected this hardware configuration"}`;
      return [
        `[${item.status.toUpperCase()}] ${item.id}`,
        `  Title: ${meta?.title ? getHardwareAwareTweakTitle(item.id, meta.title) : "Unknown tweak"}`,
        `  Category: ${meta?.category || "unknown"}`,
        `  Hardware compatibility: ${compatibilityLine}`,
        `  Position: ${item.index + 1}/${item.total}`,
        `  Message: ${item.message || "(no message returned)"}`,
      ].join("\n");
    }),
    "",
    "Troubleshooting note",
    "--------------------",
    "Attach this complete file when reporting a Windows tweak result. It does not include session tokens or API credentials.",
    "",
    "Machine/app context JSON",
    "------------------------",
    JSON.stringify({
      appVersion: APP_VERSION,
      native: isNative(),
      hardwareSource,
      hardware,
      runState,
      items,
      nativeConfirmedIds: Object.keys(nativeState).filter(id => nativeState[id]),
    }, null, 2),
    "",
  ];
  const stamp = generatedAt.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const filename = `OptiGods-V5-Tweak-Run-Error-Log-${stamp}.txt`;
  const content = lines.join("\n");
  if (isNative()) {
    await saveDiagnosticLog(filename, content);
    return filename;
  }
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
  return filename;
}

type UndoOutcome = "native" | "script" | "restore-script" | "unavailable" | "failed";

export default function AppliedTweaksPage() {
  const { tweaks, appliedAt, setTweak, clearApplied } = useOptimizationStore();
  const { toast } = useToast();
  const [snapshotNativeState, setNativeState] = useState<Record<string, boolean>>({});
  const [snapshotRecordedAt, setRecordedAt] = useState<Record<string, number>>({});
  const [snapshotReadAt, setSnapshotReadAt] = useState(0);
  // Successes confirmed during the current run count immediately; the
  // Windows snapshot itself is only re-read after the run.
  const { currentWindows: nativeState, recordedAt } = withLiveRunSuccesses(
    { currentWindows: snapshotNativeState, recordedAt: snapshotRecordedAt, readAt: snapshotReadAt },
    appliedAt,
  );
  const [nvidiaPresetSubmittedAt, setNvidiaPresetSubmittedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [ledgerView, setLedgerView] = useState<LedgerView>(initialLedgerView);
  const [batchUndoing, setBatchUndoing] = useState(false);
  const [runItems, setRunItems] = useState<TweakRunProgress[]>([]);
  const [scriptRunningId, setScriptRunningId] = useState<string | null>(null);
  const scriptRunningRef = useRef<string | null>(null);
  const [scriptBatchRunning, setScriptBatchRunning] = useState(false);
  const [scriptBatchProgress, setScriptBatchProgress] = useState(0);
  const [scriptBatchTotal, setScriptBatchTotal] = useState(0);
  const [recoveringStuckRun, setRecoveringStuckRun] = useState(false);
  const [runClock, setRunClock] = useState(Date.now());
  const [running, setRunning] = useState(false);
  const [runFinished, setRunFinished] = useState(false);
  const [runHadFailures, setRunHadFailures] = useState(false);
  const [runTab, setRunTab] = useState<TweakRunTab>("all");
  const [runState, setRunState] = useState<NativeTweakRunState | null>(() => readNativeTweakRun());
  const [reapplying, setReapplying] = useState<string | null>(null);
  const [allowance, setAllowance] = useState<{ pro: boolean; used: number; remaining: number | null; limit: number | null } | null>(null);
  const startedRef = useRef(false);
  const runResultsRef = useRef<HTMLDivElement>(null);
  const notifiedRunRef = useRef<string | null>(
    typeof window !== "undefined" ? (() => {
      try { return sessionStorage.getItem("optigods-native-run-notified"); } catch { return null; }
    })() : null,
  );
  const refreshAppliedState = async () => {
    const sources = await getAppliedTweakSources();
    setNativeState(sources.currentWindows);
    setRecordedAt(sources.recordedAt);
    setSnapshotReadAt(sources.readAt);
    setNvidiaPresetSubmittedAt(sources.nvidiaPresetSubmittedAt);
  };
  const refreshState = async () => {
    setLoading(true);
    try {
      const recovery = await recoverStuckNativeTweakRun();
      if (recovery.recovered) {
        toast({
          title: "Stuck run recovered",
          description: "The saved run is ready to retry. Check the results, then use Retry Stuck.",
        });
      } else if (readNativeTweakRun()?.status === "running" || readNativeTweakRun()?.status === "stopping") {
        toast({ title: "Windows run is still active", description: recovery.reason });
      }
      await refreshAppliedState();
    } catch (error) {
      toast({
        title: "Could not refresh applied state",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };
  // Success/failure feedback for a finished run: green toast, chime and the
  // restart reminder. Called from the run-state signal AND directly when a run
  // started on this page resolves, so a missed signal can't swallow it.
  const announceRun = (state: NativeTweakRunState) => {
       if (state.items.length > 0 && notifiedRunRef.current !== state.runId) {
         notifiedRunRef.current = state.runId;
         try { sessionStorage.setItem("optigods-native-run-notified", state.runId); } catch {}
         const appliedCount = state.items.filter(item => item.status === "applied").length;
          const skippedCount = state.items.filter(item => item.status === "skipped").length;
         const failedCount = state.items.filter(item => item.status === "failed").length;
          const userStoppedRun = state.status === "stopped";
          if (state.status === "completed" && failedCount === 0 && appliedCount > 0) {
            playOptimizationActionSound();
          }
         toast({
            title: failedCount > 0
              ? `${appliedCount} applied · ${failedCount} need attention`
               : userStoppedRun
                 ? `${appliedCount} applied · run stopped`
                 : skippedCount > 0
                ? `${appliedCount} applied · ${skippedCount} skipped`
                 : `${appliedCount} applied · restart required`,
           description: failedCount > 0
             ? "The Windows run finished. Open the Failed tab to review or retry only those items."
               : userStoppedRun
                 ? `The run was stopped. ${RESTART_TO_SEE_CHANGES}`
                 : skippedCount > 0
                 ? `Unsupported settings were skipped without changing Windows. Open the Skipped tab to see which ones.${appliedCount > 0 ? ` ${RESTART_TO_SEE_CHANGES}` : ""}`
                : `${getVerifiedNvidiaVibranceMessage(state.items) ? `${getVerifiedNvidiaVibranceMessage(state.items)}. ` : ""}Every selected tweak succeeded or was already recorded as applied. ${RESTART_TO_SEE_CHANGES}`,
             variant: failedCount > 0 ? "destructive" : userStoppedRun ? "default" : "success",
         });
       }
  };
  const announceFinishedRun = (result?: BulkTweakResult) => {
    const state = readNativeTweakRun();
    const terminal = state && (state.status === "completed" || state.status === "stopped" || state.status === "failed");
    if (state && terminal && state.finishedAt && Date.now() - state.finishedAt < 60_000) {
      announceRun(state);
      return;
    }
    if (!result) return;
    const failed = new Map<string, string>(result.failures.map(item => [item.id, item.message] as [string, string]));
    const ids = Array.from(new Set([...result.appliedIds, ...result.skippedIds, ...result.failures.map(item => item.id)]));
    const now = Date.now();
    announceRun({
      runId: `local-${now}`,
      ids,
      startedAt: now,
      finishedAt: now,
      status: failed.size ? "failed" : "completed",
      items: ids.map((id, index) => ({
        id, index, total: ids.length,
        status: failed.has(id) ? "failed" : result.appliedIds.includes(id) ? "applied" : "skipped",
        message: failed.get(id),
      })),
    });
  };
  useEffect(() => { void refreshAppliedState().finally(() => setLoading(false)); }, []);
  useEffect(() => {
     const syncRun = (state: NativeTweakRunState | null) => {
      // Keep every native result visible, including stale or ineligible IDs.
      // Filtering failures here made an OG-HTTP-400 result disappear instead
      // of showing the exact tweak and server error in the run ledger.
      const safeState = state;
       setRunState(safeState);
      if (!state) return;
       setRunItems(safeState?.items ?? []);
      setRunning(state.status === "running" || state.status === "stopping");
      setRunFinished(state.status === "completed" || state.status === "stopped" || state.status === "failed");
       setRunHadFailures((safeState?.items ?? []).some(item => item.status === "failed"));
       const terminal = state.status === "completed" || state.status === "stopped" || state.status === "failed";
       if (terminal) announceRun(state);
    };
    syncRun(readNativeTweakRun());
    return subscribeNativeTweakRun(syncRun);
  }, []);
  useEffect(() => {
    if (runState?.status !== "running" && runState?.status !== "stopping") return;
    const timer = window.setInterval(() => setRunClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [runState?.status, runState?.lastProgressAt]);
  const refreshAllowance = () => {
    if (!isNative()) return;
    void fetch(apiUrl("/api/performance-allowance"), { cache: "no-store", headers: getNativeAuthHeaders() })
      .then(async response => response.ok ? setAllowance(await response.json()) : undefined)
      .catch(() => {});
  };
  useEffect(() => {
    refreshAllowance();
    const handler = () => refreshAllowance();
    window.addEventListener("optigods:allowance-changed", handler);
    return () => window.removeEventListener("optigods:allowance-changed", handler);
  }, []);
  useEffect(() => {
    if (startedRef.current || !isNative()) return;
    const persisted = readNativeTweakRun();
    const queued = readQueuedTweakBatch();
    const queuedOptions = readQueuedTweakBatchOptions();
    const queuedSkippedIds = readQueuedTweakBatchSkippedIds();
    const persistedRunActive = persisted && (persisted.status === "running" || persisted.status === "stopping");
    // Never replay a saved queue over a run that may still be executing in
    // Rust. Refresh State / Retry Stuck now handles orphaned persisted runs.
    if (persistedRunActive) return;
    const recoverable = queued;
    if (!recoverable.length && !queuedSkippedIds.length) return;
    startedRef.current = true;
    let clearQueueAfterRun = false;
    const startRun = async () => {
      const hardwareSkippedIds = recoverable.filter(id => !isNvidiaAction(id) && !getTweakCompatibility(id).ok);
      const nativeUnsupportedIds = recoverable.filter(id =>
        (!getTweakMeta(id) && !isNvidiaAction(id))
        || (!FREE_INSTANT_TWEAK_ID_SET.has(id) && !isNvidiaAction(id) && !isScriptOnlyTweakId(id)),
      );
      let initialSkippedIds = Array.from(new Set([...queuedSkippedIds, ...hardwareSkippedIds, ...nativeUnsupportedIds]));
      const initialSkippedMessages: Record<string, string> = { ...(queuedOptions.initialSkippedMessages ?? {}) };
      for (const id of hardwareSkippedIds) {
        if (!initialSkippedMessages[id]) {
          initialSkippedMessages[id] = getTweakCompatibility(id).reason
            || "This tweak does not match the detected hardware; no change was made.";
        }
      }
      for (const id of nativeUnsupportedIds) {
        if (!initialSkippedMessages[id]) {
          initialSkippedMessages[id] = "No recognized trusted batch action is available for this tweak; no Windows change was made.";
        }
      }
      let skippedSet = new Set(initialSkippedIds);
      let executable = recoverable
        .filter(id => !skippedSet.has(id) && (isNvidiaAction(id) || getTweakCompatibility(id).ok));
      const updatePlannedRun = () => {
        const runTotal = executable.length + initialSkippedIds.length;
        const skipProgress = initialSkippedIds.map((id, index) => ({
          id,
          index: executable.length + index,
          total: runTotal,
          status: "skipped" as const,
          message: initialSkippedMessages[id]
            || getTweakCompatibility(id).reason
            || "This tweak was excluded by the hardware compatibility check.",
        }));
        setRunning(true);
        setRunFinished(false);
        setRunHadFailures(false);
        setRunItems([
          ...executable.map((id, index) => ({ id, index, total: runTotal, status: "queued" as const })),
          ...skipProgress,
        ]);
      };
      if (!executable.length && initialSkippedIds.length) {
        updatePlannedRun();
        const result = await applyTweakBatch([], progress => {
          setRunItems(items => items.map(item => item.id === progress.id ? progress : item));
        }, { initialSkippedIds, initialSkippedMessages });
        clearQueueAfterRun = true;
        return result;
      }
      try {
        const response = await fetch(apiUrl("/api/performance-allowance"), { headers: getNativeAuthHeaders() });
         if (!response.ok) throw new Error("Could not verify Pro access. No partial run was started; your full queue is retained.");
         const entitlement = await response.json() as { pro?: boolean };
         if (typeof entitlement.pro !== "boolean") throw new Error("The entitlement response was incomplete. Your full queue is retained.");
         if (entitlement.pro === false) {
          const allowanceCandidates = executable;
          executable = allowanceCandidates
            .filter(id => FREE_INSTANT_TWEAK_ID_SET.has(id))
            .slice(0, FREE_NATIVE_TWEAK_LIMIT);
          const allowed = new Set(executable);
          const limitedIds = allowanceCandidates.filter(id => !allowed.has(id));
          initialSkippedIds = Array.from(new Set([...initialSkippedIds, ...limitedIds]));
          for (const id of limitedIds) {
            initialSkippedMessages[id] = FREE_INSTANT_TWEAK_ID_SET.has(id)
              ? `The free instant-apply limit is ${FREE_NATIVE_TWEAK_LIMIT}; this tweak was not run.`
              : isNvidiaAction(id)
                ? "The NVIDIA profile preset requires Pro and was not imported."
                : "This is a script-only tweak and cannot be instant-applied on the free plan.";
          }
          skippedSet = new Set(initialSkippedIds);
        } else if (response.ok) {
          executable = recoverable.filter(id => !skippedSet.has(id) && (isNvidiaAction(id) || getTweakCompatibility(id).ok));
        }
       } catch (error) {
         throw error instanceof Error ? error : new Error("Could not verify access. Your full queue is retained; try again.");
      }
      updatePlannedRun();
      if (!executable.length) {
        if (!initialSkippedIds.length) {
          clearQueuedTweakBatch();
          clearQueueAfterRun = true;
          return;
        }
        const result = await applyTweakBatch([], progress => {
          setRunItems(items => items.map(item => item.id === progress.id ? progress : item));
        }, { initialSkippedIds, initialSkippedMessages });
        clearQueueAfterRun = true;
        return result;
      }
      const result = await applyTweakBatch(executable, progress => {
        setRunItems(items => items.map(item => item.id === progress.id ? progress : item));
      }, {
        forceReapplyIds: executable.filter(id => queuedOptions.forceReapplyIds?.includes(id)),
        initialSkippedIds,
        initialSkippedMessages,
      });
      clearQueueAfterRun = true;
      return result;
    };
    void startRun().then(result => {
      if (!result) return;
      setRunFinished(true);
      setRunHadFailures(result.failures.length > 0);
      announceFinishedRun(result);
    }).catch(error => {
       const message = error instanceof Error ? error.message : "Windows could not start this tweak run.";
       setRunItems(items => items.map(item =>
          item.status === "applied" || item.status === "skipped" || item.status === "failed"
           ? item
           : { ...item, status: "failed", message },
       ));
      setRunFinished(true);
    }).finally(() => {
      setRunning(false);
       if (clearQueueAfterRun) clearQueuedTweakBatch();
      void refreshAppliedState();
      refreshAllowance();
    });
  }, [toast]);
   const runActive = Boolean(scriptRunningId)
     || ((running || runState?.status === "stopping") && hasNativeTweakRunInFlight());
   const runIsStuck = isNativeTweakRunStuck(runState, runClock);
  const queuedIds = Array.from(new Set(
     runItems
       .filter(item => item.status === "queued")
       .map(item => item.id)
       .filter(id => isNvidiaAction(id) || getTweakCompatibility(id).ok),
   ));
   const retryStuckIds = Array.from(new Set(
     runItems
       .filter(item => item.status === "queued" || item.status === "running" || item.status === "stopped")
       .map(item => item.id)
       .filter(id => (FREE_INSTANT_TWEAK_ID_SET.has(id) || isNvidiaAction(id) || isScriptOnlyTweakId(id)) && (isNvidiaAction(id) || getTweakCompatibility(id).ok)),
   ));
   const retryStuckAvailable = runIsStuck || runItems.some(item => item.status === "stopped");
  const failedIds = Array.from(new Set(
    runItems
      .filter(item => item.status === "failed")
      .map(item => item.id)
  ));
  const selectLedgerView = (view: LedgerView) => {
    setLedgerView(view);
    setRunTab(view === "failed" ? "failed" : "all");
    if (view === "failed") {
      window.setTimeout(() => runResultsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 0);
    }
  };
  const compatibleScriptRetryIds = getCompatibleScriptRetryIds(
    runItems,
    id => Boolean(getTweakMeta(id)) && isScriptOnlyTweakId(id),
    id => getTweakCompatibility(id).ok,
  );
  const retryableFailedIds = Array.from(new Set(
    failedIds.filter(id => {
      const item = runItems.find(candidate => candidate.id === id);
      return item ? getRunCompatibility(item).ok : false;
    }),
  ));
  const stopRun = () => {
    if (stopNativeTweakRun()) {
      toast({
        title: "Stopping tweak run",
        description: "The current Windows action will stop safely. Already-applied tweaks remain in place until you choose Undo.",
      });
    }
  };
  const rerunIds = async (idsToRun: string[], title: string, forceReapply = false) => {
    if (runActive || scriptBatchRunning || scriptRunningId || !idsToRun.length) return;
    setRunTab("all");
    setRunFinished(false);
    setRunHadFailures(false);
    setRunning(true);
    setRunItems(idsToRun.map((id, index) => ({ id, index, total: idsToRun.length, status: "queued" })));
    try {
       const result = await applyTweakBatch(idsToRun, progress => {
        setRunItems(items => items.map(item => item.id === progress.id ? progress : item));
       }, { forceReapplyIds: forceReapply ? idsToRun : [] });
      setRunFinished(true);
      setRunHadFailures(result.failures.length > 0);
      announceFinishedRun(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Windows could not restart these tweaks.";
      setRunItems(items => items.map(item =>
        item.status === "applied" || item.status === "skipped" || item.status === "failed" ? item : { ...item, status: "failed", message },
      ));
      setRunFinished(true);
      setRunHadFailures(true);
    } finally {
      setRunning(false);
      void refreshAppliedState();
      refreshAllowance();
    }
  };
  const rerunQueued = () => rerunIds(queuedIds, "Queued tweaks reapplied");
  const rerunFailed = () => rerunIds(retryableFailedIds, "Failed tweaks reapplied", true);
  const retryStuck = async () => {
    if (recoveringStuckRun || scriptBatchRunning || scriptRunningId) return;
    setRecoveringStuckRun(true);
    try {
      const current = readNativeTweakRun();
      if (current?.status === "running" || current?.status === "stopping") {
        const recovered = await recoverStuckNativeTweakRun(true);
        if (!recovered.recovered) {
          toast({ title: "Could not retry yet", description: recovered.reason, variant: "destructive" });
          return;
        }
      }
      const latest = readNativeTweakRun();
      const ids = Array.from(new Set(
        (latest?.items ?? [])
          .filter(item => item.status === "stopped" || item.status === "queued" || item.status === "running")
          .map(item => item.id)
          .filter(id => (FREE_INSTANT_TWEAK_ID_SET.has(id) || isNvidiaAction(id) || isScriptOnlyTweakId(id)) && (isNvidiaAction(id) || getTweakCompatibility(id).ok)),
      ));
      if (!ids.length) {
        toast({ title: "No compatible stuck tweaks to retry", description: "Review the Skipped tab for items that need a different fix." });
        return;
      }
      await rerunIds(ids, "Stuck tweaks retried", true);
    } finally {
      setRecoveringStuckRun(false);
    }
  };
  const runScript = async (id: string, options: { fromBulk?: boolean; silent?: boolean } = {}): Promise<boolean> => {
    if (scriptRunningRef.current || (!options.fromBulk && (scriptRunningId || scriptBatchRunning)) || runActive || batchUndoing) return false;
    if (!isNative()) {
      if (!options.silent) toast({ title: "Windows app required", description: "Open Opti Gods for Windows to run trusted scripts in the app." });
      return false;
    }
    if (!allowance?.pro) {
      if (!options.silent) toast({ title: "Pro required", description: "Running a PowerShell tweak in the app requires Pro. This does not use the free instant-apply allowance." });
      return false;
    }
    const compatibility = getTweakCompatibility(id);
    if (!getTweakMeta(id) || !isScriptOnlyTweakId(id) || !compatibility.ok) {
      recordScriptTweakResult(id, "skipped", `Skipped: ${compatibility.reason || "No compatible trusted script is available."}`);
      return false;
    }
    scriptRunningRef.current = id;
    setScriptRunningId(id);
    setRunTab("all");
    recordScriptTweakProgress(id, "Preparing the trusted PowerShell script…");
    try {
      const message = await runScriptOnlyTweak(id, progress => {
        recordScriptTweakProgress(id, progress);
      });
      recordScriptTweakResult(id, "applied", message);
      await refreshAppliedState();
      if (!options.silent) {
        playOptimizationActionSound();
        toast({ title: "Tweak applied · restart required", description: `${message} ${RESTART_TO_SEE_CHANGES}`, variant: "success" });
      }
      return true;
    } catch (error) {
      const message = getNativeErrorMessage(error, "PowerShell did not return a result. Export this log for diagnosis.");
      const skipped = message.startsWith("Skipped:");
      recordScriptTweakResult(id, skipped ? "skipped" : "failed", message);
      if (!options.silent) toast({
        title: skipped ? "Script skipped" : "Script did not complete",
        description: message,
        variant: skipped ? "default" : "destructive",
      });
      return false;
    } finally {
      scriptRunningRef.current = null;
      setScriptRunningId(null);
      await refreshAppliedState().catch(() => {});
    }
  };
  const runCompatibleScripts = async () => {
    const ids = [...compatibleScriptRetryIds];
    if (!isNative() || !allowance?.pro) {
      toast({
        title: !isNative() ? "Windows app required" : "Pro required",
        description: !isNative()
          ? "Open Opti Gods for Windows to run trusted scripts in the app."
          : "Running trusted PowerShell scripts requires Pro and does not use free instant-apply credits.",
        variant: "destructive",
      });
      return;
    }
    if (scriptBatchRunning || scriptRunningId || runActive || batchUndoing || ids.length === 0) return;
    if (!window.confirm(`Run ${ids.length} hardware-compatible script-backed tweaks that were skipped or failed?`)) return;
    setScriptBatchRunning(true);
    setScriptBatchTotal(ids.length);
    setScriptBatchProgress(0);
    let confirmed = 0;
    let notConfirmed = 0;
    try {
      for (let index = 0; index < ids.length; index++) {
        if (await runScript(ids[index], { fromBulk: true, silent: true })) confirmed++;
        else notConfirmed++;
        setScriptBatchProgress(index + 1);
      }
      if (confirmed > 0 && !notConfirmed) playOptimizationActionSound();
      toast({
        title: "Compatible script run complete",
        description: `${confirmed} confirmed by Windows${notConfirmed ? `; ${notConfirmed} were not confirmed and remain in the results.` : "."}${confirmed > 0 ? ` ${RESTART_TO_SEE_CHANGES}` : ""}`,
        variant: notConfirmed ? "destructive" : "success",
      });
    } finally {
      setScriptBatchRunning(false);
      setScriptBatchProgress(0);
    }
  };
  const reapply = async (id: string) => {
    if (runActive || reapplying || scriptBatchRunning || scriptRunningId || !isNative()) return;
    setReapplying(id);
    setRunTab("all");
    setRunFinished(false);
    setRunHadFailures(false);
    setRunItems([{ id, index: 0, total: 1, status: "queued", message: "Ready to reapply." }]);
    try {
      const result = await applyTweakBatch(
        [id],
        progress => setRunItems(items => items.map(item => item.id === progress.id ? progress : item)),
        { forceReapplyIds: [id] },
      );
      setRunFinished(true);
      setRunHadFailures(result.failures.length > 0);
      announceFinishedRun(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Windows could not reapply this tweak.";
      setRunItems(items => items.map(item => ({ ...item, status: "failed", message })));
      setRunFinished(true);
      setRunHadFailures(true);
    } finally {
      setReapplying(null);
      setRunning(false);
      void refreshAppliedState();
    }
  };
  const orderedRunItems = [...runItems].sort((a, b) => {
    const rank = (item: TweakRunProgress) => item.status === "applied" ? 0 : item.status === "skipped" ? 1 : 2;
    return rank(a) - rank(b) || a.index - b.index;
  });
  const skippedRunCount = countTweakRunItemsWithStatus(runItems, "skipped");
  // Keep provenance separate: a local timestamp is a session record, not proof
  // that Windows currently has the value. Native detection is the only source
  // that can produce a "confirmed" label.
  const nativeIds = Object.keys(nativeState).filter(id => nativeState[id]);
  const recordedIds = Object.keys(recordedAt).filter(id => !nativeState[id]);
   const ids = Array.from(new Set([...nativeIds, ...recordedIds])).filter(id => id !== "NvidiaControlPanelSettings");
   const searchMetaForId = (id: string) => {
     if (id === "NvidiaControlPanelSettings") {
       return {
         title: "Opti Gods NVIDIA Preset",
         category: "NVIDIA",
         plainEnglish: "Profile Inspector preset verifies preview Performance, all 15 Manage 3D settings and 85% Digital Vibrance on supported active monitors. PhysX is left unchanged.",
       };
     }
     const meta = getTweakMeta(id);
     return {
       title: meta?.title ? getHardwareAwareTweakTitle(id, meta.title) : id,
       category: meta?.category,
       plainEnglish: meta?.plainEnglish,
     };
   };
   const titleForId = (id: string) => searchMetaForId(id).title || id;
   const historyIds = [...ids, ...(nvidiaPresetSubmittedAt ? ["NvidiaControlPanelSettings"] : [])];
   const historyRecordedAt = nvidiaPresetSubmittedAt
     ? { ...recordedAt, NvidiaControlPanelSettings: nvidiaPresetSubmittedAt }
     : recordedAt;
   const orderedAppliedIds = sortAppliedTweakIds(historyIds, historyRecordedAt, appliedAt, titleForId);
    const visibleAppliedIds = filterAppliedTweakIds(orderedAppliedIds, searchQuery, searchMetaForId);
   const visibleRunItems = orderedRunItems.filter(item => {
     if (runTab !== "all" && item.status !== runTab) return false;
     const meta = searchMetaForId(item.id);
     const searchable = [item.id, meta.title, meta.category, meta.plainEnglish, item.message]
       .filter(Boolean)
       .join(" ")
       .toLocaleLowerCase();
     const terms = searchQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
     return terms.every(term => searchable.includes(term));
   });
   const runItemsInCurrentTab = runItems.filter(item => runTab === "all" || item.status === runTab);
    const appliedRecordCount = historyIds.length;
    const visibleAppliedCount = visibleAppliedIds.length;
   const selectableVisibleIds = visibleAppliedIds.filter(id => id !== "NvidiaControlPanelSettings");
   const visibleSelectedCount = selectableVisibleIds.filter(id => selected.has(id)).length;
    const appliedRows = orderedAppliedIds
      .map(id => ({
       id,
       title: titleForId(id),
       timestamp: id === "NvidiaControlPanelSettings"
         ? nvidiaPresetSubmittedAt ?? 0
         : getAppliedTweakTimestamp(id, recordedAt, appliedAt),
      }))
      .filter(row => visibleAppliedIds.includes(row.id))
     .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0) || a.title.localeCompare(b.title));
   const selectedAppliedIds = ids.filter(id => id !== "NvidiaControlPanelSettings" && selected.has(id));
  // Keep conflicting records visible for recovery, but do not count them or
  // unverified NVIDIA submissions as successfully applied.
  const appliedCount = new Set([
    ...ids.filter(id => id !== "NvidiaControlPanelSettings" && nativeState[id] !== false),
    ...(isCurrentNvidiaPresetVerified() ? ["NvidiaControlPanelSettings"] : []),
  ]).size;
  const selectedTweakIds = Object.entries(tweaks)
    .filter(([id, enabled]) => id !== "NvidiaControlPanelSettings" && enabled && Boolean(getTweakMeta(id)) && !ids.includes(id))
    .map(([id]) => id)
    .sort((a, b) => (getTweakMeta(a)?.title || a).localeCompare(getTweakMeta(b)?.title || b));
  const undo = async (id: string, quiet = false): Promise<UndoOutcome> => {
    if (scriptBatchRunning || scriptRunningId) return "unavailable";
    setUndoing(id);
    try {
      if (!isNative()) {
        if (!quiet) toast({ title: "Native undo unavailable", description: "Open the Windows app to undo applied system changes." });
        return "unavailable";
      }
      const nativeToken = tokenFor(id);
      if (nativeToken || SERVER_UNDO_TWEAK_ID_SET.has(id)) {
        const result = await undoTweak(id, nativeToken);
        if (result.ok) {
          const releaseResponse = await fetch(apiUrl("/api/performance-allowance/release"), {
            method: "POST",
            headers: { "Content-Type": "application/json", ...getNativeAuthHeaders() },
            body: JSON.stringify({ tweakId: id }),
          }).catch(() => null);
          const allowanceSynced = Boolean(releaseResponse?.ok);
          setTweak(id, false); clearApplied(id);
          if (!quiet) toast({
            title: "Tweak undone",
            description: allowanceSynced
              ? result.message
              : `${result.message} The Windows change is undone; allowance refresh is pending.`,
            variant: "success",
          });
          setNativeState(s => ({ ...s, [id]: false }));
          window.dispatchEvent(new Event("optigods:allowance-changed"));
          setSelected(s => { const next = new Set(s); next.delete(id); return next; });
          return "native";
        }
      }
      const granular = await downloadUndoScript(id);
      if (!quiet) {
        toast({
          title: "Undo script downloaded",
          description: granular
            ? "Run it as Administrator to reverse this tweak. It remains listed until Windows confirms the reversal."
            : "Run it as Administrator. This script will guide you to Restore Last Working State.",
          variant: "success",
        });
      }
      return granular ? "script" : "restore-script";
    } catch (error) {
      if (!quiet) toast({ title: "Undo failed", description: error instanceof Error ? error.message : "The safe native action could not complete.", variant: "destructive" });
      return "failed";
    }
    finally { setUndoing(null); }
  };
  const undoSelected = async (requestedIds = Array.from(selected)) => {
    if (!requestedIds.length || batchUndoing || scriptBatchRunning || scriptRunningId) return;
    setBatchUndoing(true);
    let nativeUndone = 0;
    let scripts = 0;
    let restoreScripts = 0;
    for (const id of requestedIds) {
      const outcome = await undo(id, true);
      if (outcome === "native") nativeUndone++;
      if (outcome === "script") scripts++;
      if (outcome === "restore-script") restoreScripts++;
    }
    setBatchUndoing(false);
    const requested = requestedIds.length;
    const failed = requested - nativeUndone - scripts - restoreScripts;
    toast({
      title: nativeUndone ? `${nativeUndone} tweak${nativeUndone === 1 ? "" : "s"} undone in Windows` : "No selected tweaks were undone directly",
      description: [
        scripts ? `${scripts} undo script${scripts === 1 ? "" : "s"} downloaded; run ${scripts === 1 ? "it" : "them"} as Administrator.` : "",
        restoreScripts ? `${restoreScripts} restore script${restoreScripts === 1 ? "" : "s"} downloaded; confirm Restore Last Working State.` : "",
        failed ? `${failed} could not be processed.` : "",
      ].filter(Boolean).join(" "),
      variant: nativeUndone || scripts || restoreScripts ? "success" : "destructive",
    });
  };
  const undoAll = async () => {
    if (!ids.length || batchUndoing) return;
    if (!window.confirm(
      `Undo all ${ids.length} applied tweak${ids.length === 1 ? "" : "s"}?\n\n` +
      "Reverses supported Opti Gods changes with their native undo records. Other supported changes download individual restore scripts instead. " +
      "Downloaded scripts must be run as Administrator; Windows will not change until you run them.\n\n" +
      "This does not undo ReviOS, WinUtil, O&O ShutUp10, Process Lasso, MSI Utility, or NVIDIA Control Panel changes made outside Opti Gods.",
    )) return;
    await undoSelected(ids);
  };
  return <AppLayout><div className="og-page-enter space-y-5">
       <header className="flex flex-wrap items-end justify-between gap-4">
       <div><p className="text-[10px] font-bold uppercase tracking-[.22em] text-red-400">Tweak status ledger</p><h1 className="text-3xl font-display font-bold text-white">Applied Tweaks</h1><p className="mt-1 text-sm text-zinc-500">Applied shows live Windows confirmations and recorded Opti Gods history with its verification status; Failed shows errors from the latest run.</p><p className="mt-2 max-w-2xl text-[11px] leading-relaxed text-zinc-600">Undo all reverses supported Opti Gods changes only. It does not roll back ReviOS, WinUtil, O&amp;O ShutUp10, Process Lasso, MSI Utility, or NVIDIA Control Panel settings.</p></div>
      <div className="flex items-center gap-2">
         {runItems.length > 0 && <button onClick={() => void downloadRunDiagnosticLog(runState, runItems, nativeState).then(name => toast({ title: "Error log saved", description: `${name} was saved to Downloads.`, variant: "success" })).catch(error => toast({ title: "Could not save error log", description: error instanceof Error ? error.message : "The diagnostic log could not be saved.", variant: "destructive" }))} className="inline-flex items-center gap-2 rounded-lg border border-red-500/25 bg-red-500/[.06] px-3 py-2 text-xs font-bold text-red-300 hover:bg-red-500/15"><Download className="h-3.5 w-3.5" />Download error log</button>}
        {ids.length > 0 && <button disabled={batchUndoing} onClick={() => void undoAll()} className="inline-flex items-center gap-2 rounded-lg border border-red-500/35 bg-red-600/[.10] px-3 py-2 text-xs font-bold text-red-300 hover:bg-red-600/20 disabled:opacity-40"><Undo2 className="h-3.5 w-3.5" />{batchUndoing ? "Undoing…" : "Undo all"}</button>}
         {ids.length > 0 && <button disabled={!selectedAppliedIds.length || batchUndoing} onClick={() => void undoSelected(selectedAppliedIds)} className="inline-flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/[.07] px-3 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/15 disabled:opacity-40"><Undo2 className="h-3.5 w-3.5" />{batchUndoing ? "Undoing…" : `Undo selected (${selectedAppliedIds.length})`}</button>}
        <button onClick={() => void refreshState()} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs font-bold text-zinc-300 hover:border-red-500/40 hover:text-white"><RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} /> Refresh state</button>
      </div>
    </header>
     <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
       <button type="button" data-testid="button-ledger-selected" aria-pressed={ledgerView === "selected"} onClick={() => selectLedgerView("selected")} className={cn("rounded-xl border bg-black/20 p-4 text-left transition-colors hover:border-red-500/40", ledgerView === "selected" ? "border-red-500/40" : "border-white/10")}><p className="text-[10px] uppercase tracking-widest text-zinc-500">Selected</p><p className="mt-1 text-2xl font-mono font-bold text-white">{selectedTweakIds.length}</p><p className="mt-1 text-[10px] text-zinc-600">Enabled, not yet applied · open list</p></button>
        <button type="button" data-testid="button-ledger-applied" aria-pressed={ledgerView === "applied"} onClick={() => selectLedgerView("applied")} className={cn("rounded-xl border bg-emerald-500/[.04] p-4 text-left transition-colors hover:border-emerald-500/40", ledgerView === "applied" ? "border-emerald-500/40" : "border-emerald-500/20")}><p className="text-[10px] uppercase tracking-widest text-emerald-300">Applied</p><p className="mt-1 text-2xl font-mono font-bold text-white">{appliedCount}</p><p className="mt-1 text-[10px] text-zinc-600">Confirmed and non-conflicting success records · submissions excluded</p></button>
       <button type="button" data-testid="button-ledger-failed" aria-pressed={ledgerView === "failed"} onClick={() => selectLedgerView("failed")} className={cn("rounded-xl border bg-red-500/[.04] p-4 text-left transition-colors hover:border-red-500/40", ledgerView === "failed" ? "border-red-500/40" : "border-red-500/20")}><p className="text-[10px] uppercase tracking-widest text-red-300">Failed</p><p className="mt-1 text-2xl font-mono font-bold text-white">{failedIds.length}</p><p className="mt-1 text-[10px] text-zinc-600">Latest run errors · open list</p></button>
       <div className="rounded-xl border border-white/10 bg-black/20 p-4"><p className="text-[10px] uppercase tracking-widest text-zinc-500">Safety</p><p className="mt-1 flex items-center gap-1.5 text-sm font-bold text-emerald-400"><ShieldCheck className="h-4 w-4" /> Direct undo only</p></div>
    </div>
     {allowance && !allowance.pro && <div className={cn("rounded-xl border px-4 py-3 text-xs", allowance.remaining === 0 ? "border-amber-500/25 bg-amber-500/[.06] text-amber-200" : "border-emerald-500/20 bg-emerald-500/[.04] text-emerald-200")}>
       <span className="font-bold">Free native allowance: {allowance.used} / {allowance.limit} active.</span>{" "}
       {allowance.remaining === 0 ? "The server is blocking additional instant tweaks. Undo one confirmed tweak to free a slot." : `${allowance.remaining} slot${allowance.remaining === 1 ? "" : "s"} remaining.`}
     </div>}
       {runFinished && !running && runItems.length > 0 && <div role="status" className={cn("flex items-start gap-3 rounded-xl border px-4 py-3 text-sm", runHadFailures || skippedRunCount > 0 ? "border-amber-500/30 bg-amber-500/[.07] text-amber-100" : "border-emerald-500/25 bg-emerald-500/[.06] text-emerald-100")}>
        {runHadFailures || skippedRunCount > 0 ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />}
        <div>
          <p className="font-bold">{runHadFailures ? "Run finished with items needing attention" : skippedRunCount > 0 ? "Run finished; incompatible items were skipped" : "Run finished successfully"}</p>
          {getVerifiedNvidiaVibranceMessage(runItems) && <p className="mt-1 font-semibold text-emerald-300" data-testid="nvidia-vibrance-success">{getVerifiedNvidiaVibranceMessage(runItems)}</p>}
          <p className="mt-0.5 text-xs opacity-80">
            {runItems.filter(item => item.status === "applied").length} of {runItems.length} tweaks marked applied.
            {skippedRunCount > 0 ? ` ${skippedRunCount} unsupported item${skippedRunCount === 1 ? " was" : "s were"} skipped without changing Windows.` : ""}
            {runHadFailures ? " Open the Failed tab below for the exact Windows error and retry only those items." : ""}
          </p>
        </div>
      </div>}
     {runItems.length > 0 && <section className="overflow-hidden rounded-2xl border border-red-500/25 bg-black/30">
       <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 px-5 py-4">
          <div><p className="text-[10px] font-bold uppercase tracking-[.2em] text-red-400">Windows results</p><h2 className="mt-1 text-base font-bold text-white">{scriptRunningId ? "Running trusted PowerShell script…" : runState?.status === "stopping" ? "Stopping Windows action…" : running ? "Applying selected tweaks…" : runFinished ? (runState?.status === "stopped" ? "Tweak run stopped" : "Tweak run complete") : "Ready to apply"}</h2></div>
         <div className="flex items-center gap-3 text-xs font-bold text-zinc-300">
              {(running || runState?.status === "stopping") && <button onClick={stopRun} disabled={!runActive || runState?.status === "stopping"} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-amber-200 hover:bg-amber-500/20 disabled:opacity-60"><Square className="h-3 w-3 fill-current" />{runState?.status === "stopping" ? "Stopping…" : "Stop tweaks"}</button>}
              {retryStuckAvailable && <button onClick={() => void retryStuck()} disabled={recoveringStuckRun || retryStuckIds.length === 0} className="inline-flex items-center gap-1.5 rounded-lg border border-orange-500/35 bg-orange-500/10 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-orange-200 hover:bg-orange-500/20 disabled:cursor-not-allowed disabled:opacity-50"><RotateCcw className="h-3 w-3" />{recoveringStuckRun ? "Recovering…" : `Retry stuck (${retryStuckIds.length})`}</button>}
              {(ids.length > 0 || runItems.length > 0) && <button onClick={() => void undoAll()} disabled={runActive || Boolean(scriptRunningId) || batchUndoing} className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-600/10 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-red-200 hover:bg-red-600/20 disabled:cursor-not-allowed disabled:opacity-50"><Undo2 className="h-3 w-3" />{batchUndoing ? "Undoing…" : "Undo all tweaks"}</button>}
             {queuedIds.length > 0 && <button onClick={() => void rerunQueued()} disabled={runActive || Boolean(scriptRunningId)} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-amber-200 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-50"><RotateCcw className="h-3 w-3" />Rerun queued</button>}
             {retryableFailedIds.length > 0 && <button onClick={() => void rerunFailed()} disabled={runActive || Boolean(scriptRunningId)} className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-600/10 px-3 py-2 text-[10px] font-black uppercase tracking-wider text-red-200 hover:bg-red-600/20 disabled:cursor-not-allowed disabled:opacity-50"><RotateCcw className="h-3 w-3" />Rerun compatible failed ({retryableFailedIds.length}){retryableFailedIds.length !== failedIds.length ? ` · ${failedIds.length - retryableFailedIds.length} skipped` : ""}</button>}
           {running && <Loader2 className="h-4 w-4 animate-spin text-red-400" />} {runItems.filter(item => item.status === "applied").length} / {runItems.length} confirmed
         </div>
         <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-900"><div className="h-full bg-gradient-to-r from-red-600 to-emerald-500 transition-all duration-300" style={{ width: `${Math.round((runItems.filter(item => item.status === "applied" || item.status === "skipped" || item.status === "failed" || item.status === "stopped").length / runItems.length) * 100)}%` }} /></div>
      </div>
       <div className="flex flex-wrap items-center gap-2 border-b border-white/5 px-3 py-2">
         <button onClick={() => setRunTab("all")} className={cn("rounded-md px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider", runTab === "all" ? "bg-white/10 text-white" : "text-zinc-500 hover:text-zinc-200")}>All ({runItems.length})</button>
          <button onClick={() => setRunTab("failed")} className={cn("rounded-md px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider", runTab === "failed" ? "bg-red-500/15 text-red-300" : "text-zinc-500 hover:text-zinc-200")}>Failed ({runItems.filter(item => item.status === "failed").length})</button>
          <button onClick={() => setRunTab("skipped")} className={cn("rounded-md px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider", runTab === "skipped" ? "bg-amber-500/15 text-amber-300" : "text-zinc-500 hover:text-zinc-200")}>Skipped ({skippedRunCount})</button>
          {(scriptBatchRunning || compatibleScriptRetryIds.length > 0) && <button
            data-testid="button-run-compatible-scripts"
            onClick={() => void runCompatibleScripts()}
            disabled={!isNative() || !allowance?.pro || Boolean(scriptRunningId) || scriptBatchRunning || runActive || batchUndoing}
            title={!isNative() ? "Open the Windows app to run trusted scripts." : !allowance?.pro ? "Pro is required; this does not use free instant-apply credits." : "Runs only hardware-compatible script-backed skipped or failed tweaks."}
            className="rounded-md border border-red-500/30 bg-red-600/10 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-red-200 hover:bg-red-600/20 disabled:cursor-not-allowed disabled:opacity-50"
          >{scriptBatchRunning ? `Running scripts ${scriptBatchProgress}/${scriptBatchTotal}` : `Run compatible scripts (${compatibleScriptRetryIds.length})`}</button>}
       </div>
         <div ref={runResultsRef} className="max-h-80 space-y-1 overflow-y-auto p-3">
              {visibleRunItems.map(item => { const meta = getTweakMeta(item.id); const title = meta?.title ? getHardwareAwareTweakTitle(item.id, meta.title) : item.id; const compatibility = getRunCompatibility(item); return <div key={item.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-white/5 bg-white/[.02] px-3 py-2">
            {item.status === "running" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-red-400" /> : item.status === "applied" ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" /> : item.status === "failed" ? <AlertCircle className="h-4 w-4 shrink-0 text-red-400" /> : item.status === "skipped" ? <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" /> : item.status === "stopped" ? <Square className="h-4 w-4 shrink-0 text-amber-400" /> : <Play className="h-4 w-4 shrink-0 text-zinc-600" />}
            <div className="min-w-0 flex-1"><p className="truncate text-xs font-bold text-zinc-200">{title}</p>{item.message && <p className={cn("mt-0.5 break-words text-[10px]", item.status === "failed" ? "text-red-300" : item.status === "skipped" || item.status === "stopped" ? "text-amber-300" : "text-zinc-500")}>{item.message}</p>}{(item.status === "failed" || item.status === "skipped") && <p className={cn("mt-1 text-[9px] font-black uppercase tracking-wider", compatibility.ok ? "text-amber-300" : "text-orange-300")}>{compatibility.ok ? "Hardware: compatible according to scan" : `Hardware: INCOMPATIBLE — ${compatibility.reason || "Windows rejected this configuration"}`}</p>}</div>
            <span className={cn("text-[9px] font-black uppercase tracking-wider", item.status === "applied" ? "text-emerald-400" : item.status === "failed" ? "text-red-400" : item.status === "skipped" || item.status === "stopped" ? "text-amber-300" : item.status === "running" ? "text-red-300" : "text-zinc-600")}>{item.status === "applied" && item.message?.startsWith("Already confirmed") ? "already applied" : item.status}</span>
            {isScriptOnlyTweakId(item.id) && compatibility.ok && (item.status === "skipped" || item.status === "failed") && <button
              data-testid={"button-run-script-" + item.id}
              onClick={() => void rerunIds([item.id], "Single script result", true)}
              disabled={!isNative() || !allowance?.pro || Boolean(scriptRunningId) || scriptBatchRunning || runActive || batchUndoing}
              title={!allowance?.pro ? "Pro is required; this action does not use free instant-apply credits." : "Run the trusted PowerShell script for this tweak."}
              className="rounded-md border border-red-500/30 bg-red-600/10 px-2.5 py-1.5 text-[9px] font-black uppercase tracking-wider text-red-200 hover:bg-red-600/20 disabled:cursor-not-allowed disabled:opacity-50"
            >{scriptRunningId === item.id ? "Running…" : scriptRunningId ? "Waiting for active tweak" : "Run Script"}</button>}
        </div>; })}
              {visibleRunItems.length === 0 && <p className="rounded-lg border border-dashed border-white/10 px-4 py-6 text-center text-xs text-zinc-500">{searchQuery.trim() ? "No run results match this search." : "No results in this run tab."}</p>}
      </div>
     </section>}
        <section aria-label="Search applied tweaks and run results" className="rounded-xl border border-red-500/20 bg-black/30 p-3">
          <label htmlFor="applied-tweak-search" className="mb-2 block text-[10px] font-bold uppercase tracking-[.18em] text-zinc-400">Search tweak</label>
          <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/40 px-3 focus-within:border-red-500/50">
            <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-red-400" />
            <input
              id="applied-tweak-search"
              type="search"
              value={searchQuery}
              onChange={event => setSearchQuery(event.target.value)}
              placeholder="Search tweak"
              aria-describedby="applied-tweak-search-count"
              className="min-w-0 flex-1 bg-transparent py-2.5 text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
            />
            {searchQuery && <button type="button" onClick={() => setSearchQuery("")} aria-label="Clear search" className="rounded p-1 text-zinc-500 hover:text-white"><X aria-hidden="true" className="h-4 w-4" /></button>}
          </div>
          <p id="applied-tweak-search-count" role="status" aria-live="polite" className="mt-2 text-[11px] text-zinc-500">
            {searchQuery.trim()
              ? `${visibleAppliedCount} of ${appliedRecordCount} applied records match${runItems.length ? ` · ${visibleRunItems.length} of ${runItemsInCurrentTab.length} run results in this tab match` : ""}`
              : `${appliedRecordCount} applied records · newest first${runItems.length ? ` · ${runItemsInCurrentTab.length} run results in this tab` : ""}`}
          </p>
        </section>
     {ledgerView === "selected" ? (
       selectedTweakIds.length === 0
         ? <div className="og-scanline rounded-2xl border border-dashed border-white/10 bg-black/20 p-14 text-center"><Radio className="mx-auto h-8 w-8 text-zinc-700" /><p className="mt-3 text-sm font-bold text-zinc-300">No pending tweaks are selected</p><p className="mt-1 text-xs text-zinc-600">Select tweaks on a category page or use Smart Recommendations. Applied changes stay in the Applied ledger; Unselect All clears saved toggles without removing that history.</p></div>
         : <div className="space-y-2">{selectedTweakIds.map(id => { const meta = getTweakMeta(id); const title = meta?.title ? getHardwareAwareTweakTitle(id, meta.title) : id; const applied = ids.includes(id); return <div key={id} data-testid={`selected-tweak-${id}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-white/8 bg-black/30 px-4 py-3"><div className="min-w-0 flex-1"><p className="truncate text-sm font-bold text-zinc-100">{title}</p><p className="text-[11px] text-zinc-600">{meta?.category || "System tweak"} · {meta?.plainEnglish || "Selected for optimization."}</p></div>{applied && <span className="rounded-full border border-emerald-500/20 bg-emerald-500/[.05] px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-emerald-300">Applied</span>}<button onClick={() => setTweak(id, false)} className="rounded-lg border border-white/10 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-zinc-300 hover:border-red-500/35 hover:text-red-300">Unselect</button></div>; })}</div>
     ) : ledgerView === "failed" ? (
       failedIds.length === 0
         ? <div className="og-scanline rounded-2xl border border-dashed border-white/10 bg-black/20 p-14 text-center"><CheckCircle2 className="mx-auto h-8 w-8 text-emerald-700" /><p className="mt-3 text-sm font-bold text-zinc-300">No failed tweaks in the latest run</p><p className="mt-1 text-xs text-zinc-600">When a Windows action fails, its exact error and retry option appear in the run results above.</p></div>
         : <div className="rounded-xl border border-red-500/20 bg-red-500/[.04] px-4 py-3 text-xs text-red-200">Showing {failedIds.length} failed item{failedIds.length === 1 ? "" : "s"} in the Windows results above. Review the error details there before retrying.</div>
       ) : appliedRows.length === 0 ? (
         <div className="og-scanline rounded-2xl border border-dashed border-white/10 bg-black/20 p-14 text-center">
           {searchQuery.trim()
             ? <><Search className="mx-auto h-8 w-8 text-zinc-700" /><p className="mt-3 text-sm font-bold text-zinc-300">No applied tweaks match “{searchQuery.trim()}”</p><p className="mt-1 text-xs text-zinc-600">Try a different tweak name, ID, category, or description.</p></>
             : <><Radio className="mx-auto h-8 w-8 text-zinc-700" /><p className="mt-3 text-sm font-bold text-zinc-300">No applied changes detected</p><p className="mt-1 text-xs text-zinc-600">Enable a supported tweak or run a native state scan.</p></>}
         </div>
       ) : (
        <div id="applied-tweak-list" className="space-y-2">
          {selectableVisibleIds.length > 0 && <div className="flex items-center justify-between px-1">
            <p className="text-[10px] text-zinc-600">Newest successful applies first</p>
            <button
              type="button"
              onClick={() => setSelected(current => {
                const next = new Set(current);
                if (visibleSelectedCount === selectableVisibleIds.length) selectableVisibleIds.forEach(id => next.delete(id));
                else selectableVisibleIds.forEach(id => next.add(id));
                return next;
              })}
              className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 hover:text-white"
            >{visibleSelectedCount === selectableVisibleIds.length ? "Clear visible selection" : `Select visible applied (${selectableVisibleIds.length})`}</button>
          </div>}
           {appliedRows.map(row => {
            const id = row.id;
            if (id === "NvidiaControlPanelSettings") {
              const verified = isCurrentNvidiaPresetVerified();
              return <div key={id} data-testid="applied-nvidia-preset-history" className="flex flex-wrap items-center gap-3 rounded-xl border border-white/8 bg-black/30 px-4 py-3">
                <div className={cn("flex h-9 w-9 items-center justify-center rounded-lg border", verified ? "border-emerald-500/25 bg-emerald-500/10" : "border-amber-500/25 bg-amber-500/10")}>
                  <CheckCircle2 className={cn("h-4 w-4", verified ? "text-emerald-400" : "text-amber-400")} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-zinc-100">{row.title}</p>
                  {row.timestamp > 0 && <p className="mt-0.5 text-[10px] text-zinc-500">Submitted on {new Date(row.timestamp).toLocaleString()}</p>}
                </div>
                <span className={cn("text-[10px] font-mono", verified ? "text-emerald-400" : "text-amber-300")}>{verified ? "VERIFIED" : "RECORDED · NOT VERIFIED"}</span>
                <button data-testid="button-reapply-nvidia-preset" disabled={runActive || reapplying === id || batchUndoing} onClick={() => void reapply(id)} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[.06] px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-emerald-300 hover:bg-emerald-500/15 disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" /> {reapplying === id ? "Reapplying" : "Reapply tweak"}</button>
              </div>;
            }
           const meta = getTweakMeta(id);
            const title = row.title;
           const confirmed = nativeState[id] === true;
           const differs = nativeState[id] === false && id in recordedAt;
            const timestamp = getAppliedTweakTimestamp(id, recordedAt, appliedAt);
           const provenance = confirmed
             ? "current Windows value confirmed"
             : differs
               ? "previously applied; current Windows value differs"
               : isNative()
                 ? "Opti Gods recorded success · current setting not verified"
                 : "browser record · Windows state unavailable";
           const status = confirmed ? "WINDOWS CONFIRMED" : differs ? "CURRENT VALUE DIFFERS" : "RECORDED · NOT VERIFIED";
           return <div key={id} className={cn("flex flex-wrap items-center gap-3 rounded-xl border bg-black/30 px-4 py-3 transition-colors hover:border-red-500/30", selected.has(id) ? "border-red-500/40" : differs ? "border-orange-500/25" : "border-white/8")}>
             <input type="checkbox" checked={selected.has(id)} onChange={() => setSelected(s => { const next = new Set(s); next.has(id) ? next.delete(id) : next.add(id); return next; })} aria-label={`Select ${title}`} className="h-4 w-4 accent-red-600" />
             <div className={cn("flex h-9 w-9 items-center justify-center rounded-lg border", confirmed ? "border-emerald-500/25 bg-emerald-500/10" : differs ? "border-orange-500/25 bg-orange-500/10" : "border-amber-500/25 bg-amber-500/10")}>
               <CheckCircle2 className={cn("h-4 w-4", confirmed ? "text-emerald-400" : differs ? "text-orange-300" : "text-amber-400")} />
             </div>
             <div className="min-w-0 flex-1">
               <p className="truncate text-sm font-bold text-zinc-100">{title}</p>
               <p className="text-[11px] text-zinc-600">{meta?.category || "System tweak"} · {provenance}</p>
               {timestamp && <p className="mt-0.5 text-[10px] text-zinc-500">Opti Gods recorded a successful apply on {new Date(timestamp).toLocaleString()}</p>}
             </div>
             <span className={cn("text-[10px] font-mono", confirmed ? "text-emerald-400" : differs ? "text-orange-300" : "text-amber-300")}>{status}</span>
             {(confirmed || id in recordedAt) && <button disabled={runActive || reapplying === id || batchUndoing} onClick={() => void reapply(id)} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[.06] px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-emerald-300 hover:bg-emerald-500/15 disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" /> {reapplying === id ? "Reapplying" : "Reapply tweak"}</button>}
             <button disabled={undoing === id || batchUndoing || reapplying === id} onClick={() => void undo(id)} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/[.06] px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-amber-300 hover:bg-amber-500/15 disabled:opacity-50"><Undo2 className="h-3.5 w-3.5" /> {undoing === id ? "Undoing" : "Undo"}</button>
           </div>;
          })}
       </div>)}
  </div></AppLayout>;
}