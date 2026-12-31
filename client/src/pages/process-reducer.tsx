import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  AlertTriangle,
  Check,
  Cpu,
  ExternalLink,
  Lock,
  Loader2,
  Power,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
  Zap,
} from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import {
  isNative,
  getWindowsProcessCount,
  requestProcessClose,
  getProcessReducerModeStatus,
  scanProcessReducer,
  setProcessReducerMode,
  type ProcessReducerItem,
  type ProcessReducerModeStatus,
  type ProcessReducerSnapshot,
} from "@/lib/tauri-bridge";
import {
  notifyProcessReducerModeChanged,
  readProcessReducerEvents,
  subscribeProcessReducerEvents,
  type BackgroundProcessEvent,
} from "@/components/process-reducer-background-monitor";
import { cn } from "@/lib/utils";
import { ProcessReductionReport, SummaryCard } from "@/components/process-reduction-report";
import { readSnapshotAfterCleanup, summarizeProcessReduction, type ProcessReductionSummary } from "@/lib/process-reducer-counts";

type ProcessFilter = "all" | "recommended" | "review" | "protected";
type PendingReducerAction =
  | { kind: "close"; processes: ProcessReducerItem[] }
  | { kind: "mode"; enable: boolean; retryRestore: boolean; processes: ProcessReducerItem[]; services: string[] };

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit >= 2 ? 2 : 0)} ${units[unit]}`;
}

function FilterButton({
  active,
  children,
  onClick,
}: {
  active: boolean;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors",
        active
          ? "border-red-500/40 bg-red-500/10 text-red-300"
          : "border-white/10 bg-zinc-950/50 text-zinc-400 hover:border-white/20 hover:text-zinc-200",
      )}
    >
      {children}
    </button>
  );
}

export default function ProcessReducerPage() {
  const native = isNative();
  const { toast } = useToast();
  const [snapshot, setSnapshot] = useState<ProcessReducerSnapshot | null>(null);
  const [taskManagerProcessCount, setTaskManagerProcessCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [closing, setClosing] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ProcessFilter>("all");
  const [selectedPids, setSelectedPids] = useState<Set<number>>(new Set());
  const [lastReductionSummary, setLastReductionSummary] = useState<ProcessReductionSummary | null>(null);
  const [modeStatus, setModeStatus] = useState<ProcessReducerModeStatus | null>(null);
  const [modeBusy, setModeBusy] = useState(false);
  const [backgroundEvents, setBackgroundEvents] = useState<BackgroundProcessEvent[]>([]);
  const [pendingAction, setPendingAction] = useState<PendingReducerAction | null>(null);

  const refresh = useCallback(async () => {
    if (!native) return;
    setLoading(true);
    try {
      const [result, processCount] = await Promise.all([
        scanProcessReducer(),
        getWindowsProcessCount().catch(() => null),
      ]);
      setSnapshot(result);
      setTaskManagerProcessCount(processCount);
      setSelectedPids((current) => new Set(
        Array.from(current).filter((pid) => result.processes.some((process) => process.pid === pid && process.can_close)),
      ));
    } catch (error) {
      toast({
        title: "Process scan failed",
        description: error instanceof Error ? error.message : "Windows did not return a process list.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [native, toast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!native) return;
    void getProcessReducerModeStatus().then(setModeStatus).catch((error) => {
      toast({
        title: "Background mode status unavailable",
        description: error instanceof Error ? error.message : "The saved service state could not be read.",
        variant: "destructive",
      });
    });
    setBackgroundEvents(readProcessReducerEvents());
    return subscribeProcessReducerEvents(setBackgroundEvents);
  }, [native, toast]);

  useEffect(() => {
    if (!native || !modeStatus?.enabled) return;
    let active = true;
    const updateSnapshot = async () => {
      try {
        const [result, processCount] = await Promise.all([
          scanProcessReducer(),
          getWindowsProcessCount().catch(() => null),
        ]);
        if (!active) return;
        setSnapshot(result);
        setTaskManagerProcessCount(processCount);
        setSelectedPids((current) => new Set(
          Array.from(current).filter((pid) => result.processes.some((process) => process.pid === pid && process.can_close)),
        ));
      } catch {
        // The background log records actual close failures; do not toast each polling error.
      }
    };
    const timer = window.setInterval(() => { void updateSnapshot(); }, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [native, modeStatus?.enabled]);

  const processes = snapshot?.processes ?? [];
  const recommendedCount = processes.filter((process) => process.can_close && process.recommended).length;
  const reviewCount = processes.filter((process) => process.can_close && !process.recommended).length;
  const protectedCount = processes.filter((process) => !process.can_close).length;
  const selectedProcesses = processes.filter((process) => selectedPids.has(process.pid) && process.can_close);
  const selectedMemory = selectedProcesses.reduce((total, process) => total + process.working_set_bytes, 0);

  const visibleProcesses = useMemo(() => {
    const query = search.trim().toLowerCase();
    return processes.filter((process) => {
      if (filter === "recommended" && !(process.can_close && process.recommended)) return false;
      if (filter === "review" && !(process.can_close && !process.recommended)) return false;
      if (filter === "protected" && process.can_close) return false;
      if (!query) return true;
      return process.name.toLowerCase().includes(query)
        || (process.image_path ?? "").toLowerCase().includes(query)
        || String(process.pid).includes(query);
    });
  }, [filter, processes, search]);

  const toggleProcess = (process: ProcessReducerItem) => {
    if (!process.can_close) return;
    setSelectedPids((current) => {
      const next = new Set(current);
      if (next.has(process.pid)) next.delete(process.pid);
      else next.add(process.pid);
      return next;
    });
  };

  const selectRecommended = () => {
    setSelectedPids(new Set(
      processes.filter((process) => process.can_close && process.recommended).map((process) => process.pid),
    ));
  };

  const closeSelected = () => {
    if (!selectedProcesses.length || closing) return;
    setPendingAction({ kind: "close", processes: [...selectedProcesses] });
  };

  const closeProcesses = async (processesToClose: ProcessReducerItem[]) => {
    setClosing(true);
    setLastReductionSummary(null);
    setPendingAction(null);
    // Before: the detailed list (which process IDs exist now), then the Windows total right before closing.
    const beforeScan = await scanProcessReducer().catch(() => null);
    const beforeCount = await getWindowsProcessCount().catch(() => null);
    const results = await Promise.all(processesToClose.map(async (process) => {
      try {
        const result = await requestProcessClose(process);
        return { pid: process.pid, name: process.name, ...result };
      } catch (error) {
        return {
          pid: process.pid,
          name: process.name,
          ok: false,
          message: error instanceof Error ? error.message : "Windows could not process this close request.",
        };
      }
    }));
    // After: look every selected process ID up again (once more after a short wait when one is
    // still shutting down), then read the Windows total again.
    const { snapshot: afterScan } = await readSnapshotAfterCleanup({
      targets: processesToClose,
      scan: () => scanProcessReducer().catch(() => null),
      wait: (milliseconds) => new Promise<void>((resolve) => { window.setTimeout(resolve, milliseconds); }),
    });
    const afterCount = await getWindowsProcessCount().catch(() => null);
    const summary = summarizeProcessReduction({
      targets: processesToClose,
      results,
      beforeCount,
      afterCount,
      beforeProcesses: beforeScan?.processes ?? null,
      afterProcesses: afterScan?.processes ?? null,
    });
    setLastReductionSummary(summary);
    setSelectedPids(new Set());
    setClosing(false);
    const totals = beforeCount !== null && afterCount !== null ? ` Windows process total: ${beforeCount} → ${afterCount}.` : "";
    const stayedOpen = summary.stillRunning > 0 ? " Check each result for the reason an app stayed open." : "";
    toast({
      title: summary.confirmedClosed ? "Close results verified" : "No processes closed",
      description: `${summary.confirmedClosed} of ${summary.requested} selected processes exited.${totals}${stayedOpen}`,
      variant: summary.confirmedClosed ? "default" : "destructive",
    });
    if (afterScan) {
      // The list and total just read are the page's current state; a second scan is not needed.
      setSnapshot(afterScan);
      setTaskManagerProcessCount(afterCount);
    } else {
      await refresh();
    }
  };

  const toggleBackgroundMode = async () => {
    if (!native || modeBusy) return;
    setModeBusy(true);
    try {
      const retryingRestore = modeStatus?.restore_pending === true;
      const enable = !modeStatus?.enabled && !retryingRestore;
      let preview = processes;
      if (enable) {
        const fresh = await scanProcessReducer();
        preview = fresh.processes;
        setSnapshot(fresh);
      }
      const autoTargets = preview.filter((process) => process.can_close && process.background_mode_auto);
      setPendingAction({
        kind: "mode",
        enable,
        retryRestore: retryingRestore,
        processes: autoTargets,
        services: modeStatus?.services ?? [],
      });
    } catch (error) {
      toast({
        title: "Could not prepare the background-mode review",
        description: error instanceof Error ? error.message : "The process list could not be refreshed safely.",
        variant: "destructive",
      });
    } finally {
      setModeBusy(false);
    }
  };

  const applyBackgroundMode = async (action: Extract<PendingReducerAction, { kind: "mode" }>) => {
    setPendingAction(null);
    setModeBusy(true);
    try {
      const next = await setProcessReducerMode(action.enable);
      setModeStatus(next);
      notifyProcessReducerModeChanged();
      if (next.restore_pending) {
        toast({
          title: "Some services still need restoration",
          description: next.events.filter((event) => event.startsWith("RESTORE FAILED")).join(" · ") || "The saved backup remains. Turn the mode off again to retry.",
          variant: "destructive",
        });
      } else {
        toast({
          title: next.enabled ? "Background app control is ON" : "Background app control is OFF",
          description: next.enabled
            ? "The allowlisted app monitor is active while Opti Gods is open. Saved updater services will remain disabled until you turn this off."
            : "Saved service settings were restored. Closed apps may reopen only if Windows or their own startup settings launch them.",
        });
      }
      await refresh();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Windows did not complete the background-mode change.";
      toast({ title: "Background mode change failed", description: message, variant: "destructive" });
      try { setModeStatus(await getProcessReducerModeStatus()); } catch { /* preserve the last readable state */ }
    } finally {
      setModeBusy(false);
    }
  };

  const confirmPendingAction = () => {
    if (!pendingAction) return;
    if (pendingAction.kind === "close") {
      void closeProcesses(pendingAction.processes);
      return;
    }
    void applyBackgroundMode(pendingAction);
  };

  return (
    <AppLayout>
      <main className="min-h-screen space-y-5 bg-[#07090b] p-4 text-zinc-100 md:p-7" data-testid="page-process-reducer">
        <header className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
          <div>
            <div className="mb-2 flex items-center gap-2 text-red-400">
              <Cpu className="h-5 w-5" />
              <span className="text-[10px] font-bold uppercase tracking-[0.2em]">Live Windows process control</span>
            </div>
            <h1 className="text-2xl font-display font-black text-white md:text-3xl">Process Reducer</h1>
            <p className="mt-1 max-w-3xl text-sm text-zinc-400">
              See every process and its RAM use. Select reviewed apps you do not need open; Opti Gods tries a normal close first and force-closes only verified headless helpers after five seconds.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/task-manager">
              <Button variant="outline" className="border-white/10 bg-zinc-900 text-zinc-300 hover:bg-zinc-800">
                <ExternalLink className="mr-2 h-4 w-4" /> Startup &amp; App Manager
              </Button>
            </Link>
            <Button
              onClick={() => void refresh()}
              disabled={!native || loading || closing}
              className="bg-red-600 text-white hover:bg-red-500"
              data-testid="button-process-reducer-rescan"
            >
              {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
              Re-scan
            </Button>
          </div>
        </header>

        {!native ? (
          <section className="rounded-2xl border border-amber-500/25 bg-amber-500/5 p-5">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
              <div>
                <h2 className="font-bold text-amber-200">Open this in the Opti Gods Windows app</h2>
                <p className="mt-1 text-sm text-zinc-400">Live process access is local to the Windows desktop app. This page does not scan or change PCs from the website.</p>
              </div>
            </div>
          </section>
        ) : (
          <>
            <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Process and memory summary">
              <SummaryCard
                label="Processes in Task Manager"
                value={taskManagerProcessCount !== null ? String(taskManagerProcessCount) : loading ? "Reading…" : "Unavailable"}
                detail="Windows system-wide total; apps may start or exit while you play"
              />
              <SummaryCard label="Available physical RAM" value={snapshot ? formatBytes(snapshot.available_physical_bytes) : "—"} detail={snapshot?.total_physical_bytes ? `of ${formatBytes(snapshot.total_physical_bytes)} installed` : "Windows-reported free RAM"} />
              <SummaryCard label="Known optional app processes" value={String(recommendedCount)} detail="Only selected after you click Select known apps" />
              <SummaryCard label="Selected RAM estimate" value={formatBytes(selectedMemory)} detail={`${selectedProcesses.length} selected · working-set estimate`} />
            </section>

            <section className="rounded-2xl border border-amber-500/25 bg-amber-500/[0.04] p-4">
              <div className="flex items-start gap-3">
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
                <div className="space-y-1 text-sm">
                  <p className="font-semibold text-amber-100">Safe by review, not by a target count</p>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    Windows, update, security, driver, active browser/Opti Gods WebView, NVIDIA/AMD capture, device, known game and foreground processes are locked. Only a parentless Microsoft-signed WebView helper with its expected runtime path can enter cleanup. Parsec can be selected only through the confirmed one-time close list; it is never automatically closed. Unknown third-party processes require manual review. Process RAM totals are estimates, not a promised target.
                  </p>
                </div>
              </div>
            </section>

            <section className="rounded-2xl border border-red-500/25 bg-gradient-to-r from-red-950/35 to-zinc-950/80 p-4 md:p-5">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="max-w-3xl">
                  <div className="flex items-center gap-2">
                    <Power className={cn("h-4 w-4", modeStatus?.enabled ? "text-red-300" : "text-zinc-500")} />
                    <h2 className="font-bold text-white">Disable background apps</h2>
                    <span className={cn(
                      "rounded-full border px-2 py-0.5 text-[9px] font-black uppercase tracking-widest",
                      modeStatus?.enabled
                        ? "border-red-400/40 bg-red-500/15 text-red-200"
                        : modeStatus?.restore_pending
                          ? "border-amber-400/40 bg-amber-500/10 text-amber-200"
                          : "border-white/10 bg-black/30 text-zinc-500",
                    )}>
                      {modeStatus?.restore_pending ? "Restore pending" : modeStatus?.enabled ? "ON" : "OFF"}
                    </span>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-zinc-400">
                    {modeStatus?.enabled
                      ? "The signed bloat allowlist is rechecked every 15 seconds across the app. Verified updater services stay disabled across restarts until you turn this OFF."
                      : modeStatus?.restore_pending
                        ? "At least one service did not restore. The saved backup is still available; use the button to retry."
                        : "When ON, Opti Gods monitors the reviewed bloat list across tabs and restores the exact saved service state when you turn it OFF."}
                  </p>
                  <p className="mt-2 text-[10px] leading-relaxed text-zinc-500">
                    Service targets are fixed to Intel DSA/SUR/Collector and Logitech updater services. Each must match its approved file path and publisher. Intel PresentMon and device services stay protected. Windows asks for administrator approval only when this button changes service state.
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={() => void toggleBackgroundMode()}
                  disabled={!native || !modeStatus || modeBusy || closing}
                  aria-pressed={modeStatus?.enabled ?? false}
                  className={cn(
                    "min-w-48 font-black",
                    modeStatus?.enabled
                      ? "bg-red-600 text-white hover:bg-red-500"
                      : modeStatus?.restore_pending
                        ? "bg-amber-600 text-black hover:bg-amber-500"
                        : "border border-white/15 bg-zinc-900 text-zinc-100 hover:bg-zinc-800",
                  )}
                  data-testid="button-toggle-background-apps"
                >
                  {modeBusy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Power className="mr-2 h-4 w-4" />}
                  {modeBusy
                    ? "Applying…"
                    : modeStatus?.restore_pending
                      ? "Retry service restore"
                      : modeStatus?.enabled
                        ? "Turn OFF and restore"
                        : "Turn ON background control"}
                </Button>
              </div>
              {modeStatus?.services.length ? (
                <p className="mt-3 border-t border-white/[0.07] pt-3 text-[10px] text-zinc-500">
                  Saved service baseline: {modeStatus.services.join(", ")}
                </p>
              ) : null}
              {modeStatus?.events.length ? (
                <div className="mt-3 space-y-1 border-t border-white/[0.07] pt-3" aria-live="polite">
                  {modeStatus.events.slice(-5).map((event, index) => (
                    <p key={`${index}-${event}`} className={cn("text-[10px]", event.startsWith("RESTORE FAILED") || event.startsWith("ERROR:") ? "text-amber-300" : "text-zinc-500")}>
                      {event}
                    </p>
                  ))}
                </div>
              ) : null}
            </section>

            <section className="overflow-hidden rounded-2xl border border-white/[0.08] bg-zinc-950/70">
              <div className="flex flex-col gap-3 border-b border-white/[0.07] p-4 xl:flex-row xl:items-center xl:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <FilterButton active={filter === "all"} onClick={() => setFilter("all")}>All ({processes.length})</FilterButton>
                  <FilterButton active={filter === "recommended"} onClick={() => setFilter("recommended")}>Known optional ({recommendedCount})</FilterButton>
                  <FilterButton active={filter === "review"} onClick={() => setFilter("review")}>Review ({reviewCount})</FilterButton>
                  <FilterButton active={filter === "protected"} onClick={() => setFilter("protected")}>Protected ({protectedCount})</FilterButton>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative min-w-0 sm:w-64">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                    <Input
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Search app, path, or PID"
                      className="border-white/10 bg-black/40 pl-9 text-white placeholder:text-zinc-600"
                      aria-label="Search processes"
                    />
                  </div>
                  <Button
                    variant="outline"
                    onClick={selectRecommended}
                    disabled={!recommendedCount || closing}
                    className="border-white/10 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
                    data-testid="button-select-known-processes"
                  >
                    <Check className="mr-2 h-4 w-4" /> Select known apps
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-3 border-b border-white/[0.07] bg-black/20 px-4 py-3 md:flex-row md:items-center md:justify-between">
                <p className="text-xs text-zinc-500">
                  Sorted by working set, highest first · {visibleProcesses.length} shown · {reviewCount} third-party items need review
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedPids(new Set())}
                    disabled={selectedPids.size === 0 || closing}
                    className="text-zinc-400 hover:text-white"
                  >
                    Clear selection
                  </Button>
                  <Button
                    onClick={() => void closeSelected()}
                    disabled={!selectedProcesses.length || closing}
                    className="bg-red-600 text-white hover:bg-red-500 disabled:bg-zinc-800 disabled:text-zinc-600"
                    data-testid="button-close-selected-processes"
                  >
                    {closing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Zap className="mr-2 h-4 w-4" />}
                    {closing ? "Requesting close…" : `Close selected (${selectedProcesses.length})`}
                  </Button>
                </div>
              </div>

              <div className="max-h-[62vh] overflow-auto">
                <table className="w-full min-w-[760px] border-collapse text-left">
                  <thead className="sticky top-0 z-10 bg-[#111519] text-[10px] uppercase tracking-wider text-zinc-500">
                    <tr>
                      <th className="w-12 px-4 py-3">Select</th>
                      <th className="px-3 py-3">Process / file location</th>
                      <th className="w-24 px-3 py-3 text-right">RAM</th>
                      <th className="w-40 px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {visibleProcesses.map((process) => (
                      <tr key={`${process.pid}-${process.name}`} className="hover:bg-white/[0.025]">
                        <td className="px-4 py-3 align-top">
                          <input
                            type="checkbox"
                            aria-label={`Select ${process.name}, PID ${process.pid}`}
                            checked={selectedPids.has(process.pid)}
                            disabled={!process.can_close || closing}
                            onChange={() => toggleProcess(process)}
                            className="mt-1 h-4 w-4 accent-red-500 disabled:cursor-not-allowed disabled:opacity-30"
                          />
                        </td>
                        <td className="max-w-0 px-3 py-3">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold text-zinc-200" title={process.name}>{process.name}</span>
                            <span className="shrink-0 rounded border border-white/10 bg-black/30 px-1.5 py-0.5 font-mono text-[9px] text-zinc-500">PID {process.pid}</span>
                          </div>
                          <p className="mt-1 truncate font-mono text-[10px] text-zinc-600" title={process.image_path ?? "Executable path unavailable"}>
                            {process.image_path ?? "Executable path unavailable"}
                          </p>
                          <p className="mt-1 text-[10px] leading-relaxed text-zinc-500">{process.reason}</p>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-xs text-zinc-300">
                          {formatBytes(process.working_set_bytes)}
                        </td>
                        <td className="px-4 py-3">
                          <span className={cn(
                            "inline-flex items-center gap-1 rounded border px-2 py-1 text-[9px] font-bold uppercase tracking-wider",
                            !process.can_close
                              ? "border-red-500/25 bg-red-500/[0.06] text-red-300"
                              : process.recommended
                                ? "border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-300"
                                : "border-amber-500/25 bg-amber-500/[0.06] text-amber-300",
                          )}>
                            {!process.can_close ? <Lock className="h-3 w-3" /> : process.recommended ? <Check className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
                            {process.classification}
                          </span>
                        </td>
                      </tr>
                    ))}
                    {!visibleProcesses.length && (
                      <tr>
                        <td colSpan={4} className="px-4 py-12 text-center text-sm text-zinc-500">
                          {loading ? "Reading the process list…" : "No matching processes."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-col gap-2 border-t border-white/[0.07] bg-black/20 p-4 text-[11px] text-zinc-500 sm:flex-row sm:items-center sm:justify-between">
                <p>Closing is temporary. Use Startup &amp; App Manager to review what launches again after reboot.</p>
                <Link href="/task-manager" className="inline-flex items-center gap-1 font-semibold text-red-300 hover:text-red-200">
                  Open startup controls <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
            </section>

            {lastReductionSummary && <ProcessReductionReport summary={lastReductionSummary} />}
            {backgroundEvents.length > 0 && (
              <section className="rounded-xl border border-white/[0.08] bg-zinc-950/60 p-4" aria-live="polite">
                <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Background cleanup log</h2>
                <div className="space-y-2">
                  {backgroundEvents.slice(-8).reverse().map((event, index) => (
                    <div key={`${event.timestamp}-${event.pid}-${index}`} className="border-l border-white/10 pl-3">
                      <p className={cn("text-xs", event.ok ? "text-emerald-300" : "text-amber-300")}>
                        {event.ok ? <Check className="mr-1 inline h-3 w-3" /> : <X className="mr-1 inline h-3 w-3" />}
                        {event.name}{event.pid ? ` (PID ${event.pid})` : ""}: {event.message}
                      </p>
                      {event.path ? <p className="mt-1 break-all font-mono text-[9px] text-zinc-600">{event.path}</p> : null}
                      <p className="mt-1 text-[9px] text-zinc-600">{new Date(event.timestamp).toLocaleString()}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
        <Dialog
          open={Boolean(pendingAction)}
          onOpenChange={(open) => {
            if (!open && !closing && !modeBusy) setPendingAction(null);
          }}
        >
          <DialogContent className="max-h-[92vh] max-w-3xl overflow-hidden border-white/10 bg-[#090b0e] p-0 text-zinc-100">
            <DialogHeader className="border-b border-white/[0.08] p-5">
              <DialogTitle className="text-lg font-black text-white">
                {pendingAction?.kind === "close"
                  ? `Review ${pendingAction.processes.length} close target${pendingAction.processes.length === 1 ? "" : "s"}`
                  : pendingAction?.retryRestore
                    ? "Review service restore"
                    : pendingAction?.enable
                      ? "Review background app control"
                      : "Review background mode shutdown"}
              </DialogTitle>
              <DialogDescription className="text-xs leading-relaxed text-zinc-400">
                {pendingAction?.kind === "close"
                  ? "Check every process, file location, and reason below. Opti Gods rechecks the PID and path before sending a close request."
                  : pendingAction?.retryRestore
                    ? "Opti Gods will retry restoring the exact saved service settings. Windows may request administrator approval."
                    : pendingAction?.enable
                      ? "Only these currently running allowlisted processes can be closed in this scan. The fixed verified services below may also be stopped and disabled."
                      : "Opti Gods will restore the saved service startup, delayed-start, and running state. Closed applications cannot be reopened automatically."}
              </DialogDescription>
            </DialogHeader>

            <div className="max-h-[58vh] space-y-4 overflow-y-auto px-5 py-4">
              {pendingAction?.kind === "close" && pendingAction.processes.some((process) =>
                process.name.toLowerCase().startsWith("parsec"),
              ) && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.08] p-3 text-xs leading-relaxed text-amber-100">
                  Closing Parsec ends the remote-control session. Continue only if you are ready to disconnect.
                </div>
              )}
              {pendingAction?.kind === "close" && pendingAction.processes.some((process) =>
                ["discord.exe", "obs64.exe", "obs32.exe", "streamlabs.exe", "streamlabs obs.exe"].includes(process.name.toLowerCase()),
              ) && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.08] p-3 text-xs leading-relaxed text-amber-100">
                  One or more selected apps may interrupt a call, live stream, or recording.
                </div>
              )}
              {pendingAction?.kind === "mode" && pendingAction.enable && (
                <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] p-3 text-xs leading-relaxed text-zinc-300">
                  Automatic cleanup runs every 15 seconds while Opti Gods is open. Parsec, browsers, active Opti Gods WebView, Discord, OBS, Streamlabs, unknown processes, Windows/security/drivers, GPU capture, and peripheral software are excluded. Only an orphaned Microsoft-signed WebView helper with no parent process and the expected runtime path can be added. The listed updater services stay disabled across restarts until you turn the mode OFF.
                </div>
              )}

              {pendingAction?.kind === "mode" && pendingAction.enable && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">Fixed service candidates</h3>
                  <p className="rounded-lg border border-white/[0.08] bg-black/30 p-3 font-mono text-[10px] leading-relaxed text-zinc-300">
                    Intel: DSAService, DSAUpdateService, SurSvc, IntelCollectorService<br />
                    Logitech: LGHUBUpdaterService, LogiOptionsPlusUpdaterService<br />
                    Only installed services with an approved executable path and valid expected publisher are changed. Missing, unsigned, path-mismatched, or currently installing services are skipped and logged.
                  </p>
                </div>
              )}
              {pendingAction?.kind === "mode" && !pendingAction.enable && (
                <div>
                  <h3 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">Saved service baseline</h3>
                  <p className="rounded-lg border border-white/[0.08] bg-black/30 p-3 font-mono text-[10px] leading-relaxed text-zinc-300">
                    {pendingAction.services.length
                      ? pendingAction.services.join(", ")
                      : "No saved service names are available; the operation will still check for a pending restore."}
                  </p>
                </div>
              )}

              <div>
                <h3 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                  {pendingAction?.kind === "close"
                    ? "Selected processes"
                    : pendingAction?.kind === "mode" && pendingAction.enable
                      ? `Processes eligible in this scan (${pendingAction.processes.length})`
                      : "Process targets"}
                </h3>
                {pendingAction?.kind === "mode" && !pendingAction.enable ? (
                  <p className="rounded-lg border border-white/[0.08] bg-black/30 p-3 text-xs text-zinc-500">
                    Turning the mode off restores services. It does not launch or reopen applications that were closed.
                  </p>
                ) : pendingAction?.processes.length ? (
                  <div className="divide-y divide-white/[0.07] rounded-lg border border-white/[0.08] bg-black/30">
                    {pendingAction.processes.map((process) => (
                      <div key={`${process.pid}-${process.name}`} className="p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-zinc-200">{process.name} <span className="font-mono text-zinc-500">PID {process.pid}</span></p>
                          <span className="font-mono text-[10px] text-zinc-400">{formatBytes(process.working_set_bytes)}</span>
                        </div>
                        <p className="mt-1 break-all font-mono text-[9px] text-zinc-500">{process.image_path ?? "Executable path unavailable"}</p>
                        <p className="mt-1 text-[10px] leading-relaxed text-zinc-400">{process.reason}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="rounded-lg border border-white/[0.08] bg-black/30 p-3 text-xs text-zinc-500">No currently running process matches the automatic allowlist.</p>
                )}
              </div>
            </div>

            <DialogFooter className="border-t border-white/[0.08] p-4">
              <Button
                type="button"
                variant="outline"
                disabled={closing || modeBusy}
                onClick={() => setPendingAction(null)}
                className="border-white/10 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={closing || modeBusy}
                onClick={confirmPendingAction}
                className={cn(
                  "font-bold",
                  pendingAction?.kind === "mode" && pendingAction.enable
                    ? "bg-red-600 text-white hover:bg-red-500"
                    : "bg-zinc-700 text-white hover:bg-zinc-600",
                )}
              >
                {closing || modeBusy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {pendingAction?.kind === "close"
                  ? `Close ${pendingAction.processes.length} selected`
                  : pendingAction?.retryRestore
                    ? "Retry restore"
                    : pendingAction?.enable
                      ? "Turn ON"
                      : "Turn OFF and restore"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </AppLayout>
  );
}
