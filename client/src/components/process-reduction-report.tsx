import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  describeProcessReduction,
  describeTargetCheck,
  formatSignedCount,
  type ProcessReductionSummary,
} from "@/lib/process-reducer-counts";

export function SummaryCard({ label, value, detail, testId }: { label: string; value: string; detail: string; testId?: string }) {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-zinc-950/70 p-4">
      <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">{label}</p>
      <p className="mt-2 font-display text-2xl font-black text-white" data-testid={testId}>{value}</p>
      <p className="mt-1 text-[10px] text-zinc-600">{detail}</p>
    </div>
  );
}

/**
 * What the last cleanup measurably did. The Windows total, the selected apps and everything
 * else are separate numbers, so a change in the total is never credited to the selection.
 */
export function ProcessReductionReport({ summary }: { summary: ProcessReductionSummary }) {
  const notes = describeProcessReduction(summary);
  const totalText = summary.beforeCount === null && summary.afterCount === null
    ? "Unavailable"
    : `${summary.beforeCount ?? "?"} → ${summary.afterCount ?? "?"}`;
  return (
    <>
      <section className="rounded-xl border border-red-500/25 bg-red-500/[0.04] p-4" aria-live="polite" data-testid="process-reduction-count-summary">
        <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-red-300">Process count before and after cleanup</h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <SummaryCard
            testId="text-process-total-before-after"
            label="Windows process total"
            value={totalText}
            detail="System-wide count, the same number Task Manager shows"
          />
          <SummaryCard
            testId="text-process-net-change"
            label="Net total change"
            value={formatSignedCount(summary.netChange)}
            detail="Everything that started or exited during cleanup"
          />
          <SummaryCard
            testId="text-process-confirmed-closed"
            label="Selected apps confirmed closed"
            value={`${summary.confirmedClosed} / ${summary.requested}`}
            detail={summary.verified
              ? "Each selected process ID was looked up again after cleanup"
              : "From each close request's own check"}
          />
          <SummaryCard
            testId="text-process-other-change"
            label="Change not from your selection"
            value={formatSignedCount(summary.otherChange)}
            detail="Other apps or Windows processes that started or exited"
          />
        </div>
        {notes.length > 0 && (
          <ul className="mt-3 space-y-1" data-testid="list-process-reduction-notes">
            {notes.map((note, index) => (
              <li key={note} data-testid={`text-process-reduction-note-${index}`} className="text-xs leading-relaxed text-zinc-300">
                {note}
              </li>
            ))}
          </ul>
        )}
      </section>
      {summary.outcomes.length > 0 && (
        <section className="rounded-xl border border-white/[0.08] bg-zinc-950/60 p-4" aria-live="polite">
          <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-400">Close request results</h2>
          <div className="space-y-1.5">
            {summary.outcomes.map((outcome) => {
              const check = describeTargetCheck(outcome);
              return (
                <p
                  key={`${outcome.pid}-${outcome.name}`}
                  data-testid={`text-close-result-${outcome.pid}`}
                  className={cn("text-xs", outcome.exited ? "text-emerald-300" : "text-amber-300")}
                >
                  {outcome.exited ? <Check className="mr-1 inline h-3 w-3" /> : <X className="mr-1 inline h-3 w-3" />}
                  {outcome.name} (PID {outcome.pid}): {outcome.message}{check ? ` ${check}` : ""}
                </p>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
