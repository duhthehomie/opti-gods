import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  AlertTriangle,
  Check,
  Cpu,
  ExternalLink,
  Lock,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
  Zap,
} from "lucide-react";
import { AppLayout } from "@/components/layout/app-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import {
  isNative,
  requestProcessClose,
  scanProcessReducer,
  type ProcessReducerItem,
  type ProcessReducerSnapshot,
} from "@/lib/tauri-bridge";
import { cn } from "@/lib/utils";

type ProcessFilter = "all" | "recommended" | "review" | "protected";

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
  const [loading, setLoading] = useState(false);
  const [closing, setClosing] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ProcessFilter>("all");
  const [selectedPids, setSelectedPids] = useState<Set<number>>(new Set());
  const [lastResults, setLastResults] = useState<Array<{
    pid: number;
    name: string;
    ok: boolean;
    message: string;
  }>>([]);

  const refresh = useCallback(async () => {
    if (!native) return;
    setLoading(true);
    try {
      const result = await scanProcessReducer();
      setSnapshot(result);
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

  const closeSelected = async () => {
    if (!selectedProcesses.length || closing) return;
    const names = selectedProcesses
      .slice(0, 12)
      .map((process) => `• ${process.name} (PID ${process.pid}, ${formatBytes(process.working_set_bytes)})`)
      .join("\n");
    const remaining = selectedProcesses.length > 12 ? `\n• and ${selectedProcesses.length - 12} more` : "";
    const confirmed = window.confirm(
      `Ask Windows to close ${selectedProcesses.length} selected process${selectedProcesses.length === 1 ? "" : "es"}?\n\n` +
      `Save work first. Opti Gods will not force-kill them. Protected Windows, security, driver, game, and remote-support processes cannot be selected.\n\n` +
      `${names}${remaining}`,
    );
    if (!confirmed) return;

    setClosing(true);
    setLastResults([]);
    const results: Array<{ pid: number; name: string; ok: boolean; message: string }> = [];
    for (const process of selectedProcesses) {
      try {
        const result = await requestProcessClose(process);
        results.push({ pid: process.pid, name: process.name, ...result });
      } catch (error) {
        results.push({
          pid: process.pid,
          name: process.name,
          ok: false,
          message: error instanceof Error ? error.message : "Windows could not process this close request.",
        });
      }
      setLastResults([...results]);
    }
    setSelectedPids(new Set());
    setClosing(false);
    const accepted = results.filter((result) => result.ok).length;
    toast({
      title: accepted ? "Close requests sent" : "No processes closed",
      description: `${accepted} of ${results.length} requests were accepted. Rescan to confirm which apps exited.`,
      variant: accepted ? "default" : "destructive",
    });
    await refresh();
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
              See every process and its RAM use. Select apps you recognize and do not need open; Opti Gods asks Windows to close each selected PID without force-killing it.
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
              <SummaryCard label="Processes in Task Manager" value={snapshot ? String(processes.length) : loading ? "Reading…" : "—"} detail="Individual PIDs, not grouped names" />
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
                    Windows, update, security, driver, known game, foreground and remote-support processes are locked. Known optional apps can be selected as a starting point; unknown third-party processes require manual review and are never preselected. Closing an app may lose unsaved work. Process RAM totals are estimates, and a 100-process target is not guaranteed or used as the safety rule.
                  </p>
                </div>
              </div>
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

            {lastResults.length > 0 && (
              <section className="rounded-xl border border-white/[0.08] bg-zinc-950/60 p-4" aria-live="polite">
                <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Close request results</h2>
                <div className="space-y-1.5">
                  {lastResults.map((result) => (
                    <p key={`${result.pid}-${result.name}`} className={cn("text-xs", result.ok ? "text-emerald-300" : "text-amber-300")}>
                      {result.ok ? <Check className="mr-1 inline h-3 w-3" /> : <X className="mr-1 inline h-3 w-3" />}
                      {result.name} (PID {result.pid}): {result.message}
                    </p>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </AppLayout>
  );
}

function SummaryCard({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-zinc-950/70 p-4">
      <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">{label}</p>
      <p className="mt-2 font-display text-2xl font-black text-white">{value}</p>
      <p className="mt-1 text-[10px] text-zinc-600">{detail}</p>
    </div>
  );
}
