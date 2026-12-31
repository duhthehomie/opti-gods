import { useState } from "react";
import { CheckCircle2, Cloud, Moon, RotateCw, Sparkles, Sun, Wind } from "lucide-react";
import type { RealisticSkyVariant } from "@/lib/tauri-bridge";

type StudioMode = "packs" | "builder";

const PACKS: {
  id: RealisticSkyVariant;
  title: string;
  description: string;
  colors: [string, string, string];
  badge: string;
}[] = [
  {
    id: "natural-blue",
    title: "Natural Blue",
    description: "A restrained blue zenith with the original horizon and day/night curve preserved.",
    colors: ["#315b86", "#7198b8", "#d8d4cb"],
    badge: "Balanced",
  },
  {
    id: "deeper-blue",
    title: "Deep Blue",
    description: "A darker blue upper sky without crushing nighttime colors to black.",
    colors: ["#163a64", "#4c779f", "#d2d0ca"],
    badge: "Deeper tone",
  },
  {
    id: "soft-horizon",
    title: "Soft Horizon",
    description: "A cool blue overhead with a gentle, low-contrast horizon.",
    colors: ["#536f8b", "#9aaabd", "#ddd6c9"],
    badge: "Low glare",
  },
];

export interface RealisticSkyPackStudioProps {
  mode: StudioMode;
  native: boolean;
  selectedVariant: RealisticSkyVariant;
  onSelectVariant: (variant: RealisticSkyVariant) => void;
  installBusy: boolean;
  installStatus: string;
  installError: string | null;
  onInstall: (variant: RealisticSkyVariant) => void;
  onRestore: () => void;
  restoreBusy: boolean;
  aiPrompt: string;
  aiLoading: boolean;
  aiError: string;
  aiSuccess: string;
  onAiPromptChange: (value: string) => void;
  onGenerate: () => void;
}

function getPreviewColors(variant: RealisticSkyVariant, hour: number): [string, string, string] {
  const selected = PACKS.find((pack) => pack.id === variant) ?? PACKS[0];
  if (hour >= 6 && hour < 18) return selected.colors;
  if (hour >= 18 && hour < 21) return ["#3a4a62", "#917e79", "#d1ad90"];
  return ["#101b32", "#24334d", "#69798d"];
}

export default function RealisticSkyPackStudio({
  mode,
  native,
  selectedVariant,
  onSelectVariant,
  installBusy,
  installStatus,
  installError,
  onInstall,
  onRestore,
  restoreBusy,
  aiPrompt,
  aiLoading,
  aiError,
  aiSuccess,
  onAiPromptChange,
  onGenerate,
}: RealisticSkyPackStudioProps) {
  const selected = PACKS.find((pack) => pack.id === selectedVariant) ?? PACKS[0];
  const [previewHour, setPreviewHour] = useState(12);
  const [top, middle, horizon] = getPreviewColors(selectedVariant, previewHour);
  const isNight = previewHour < 6 || previewHour >= 21;

  return (
    <section className="space-y-5 text-zinc-100">
      <header className="rounded-2xl border border-white/[0.09] bg-zinc-900/75 p-5 sm:p-6">
        <p className="text-[10px] font-bold uppercase tracking-[0.17em] text-red-300">FiveM Graphics Studio</p>
        <h2 className="mt-2 text-2xl font-black tracking-tight sm:text-3xl">
          {mode === "builder" ? "Build a realistic sky pack" : "Realistic sky presets"}
        </h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-zinc-400">
          These looks adjust only color values already present in FiveM’s own cloud timecycle file. They preserve all 13 time samples, keep the existing sun and moon schedule, and save an exact rollback copy.
        </p>
      </header>

      <section className="rounded-xl border border-white/[0.08] bg-zinc-900/55 p-4 sm:p-5">
          <div className="mb-3 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-red-300" aria-hidden="true" />
            <h3 className="text-sm font-bold">Ask about a look or your detected PC</h3>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <textarea
              value={aiPrompt}
              onChange={(event) => onAiPromptChange(event.currentTarget.value)}
              maxLength={500}
              rows={2}
              placeholder="Example: make a realistic deeper blue sky, or ask what this look means for my GPU"
              aria-label="Describe a sky look or ask about your PC"
              className="min-h-12 flex-1 resize-y rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white placeholder:text-zinc-600 focus:border-red-400/50 focus:outline-none focus:ring-1 focus:ring-red-400/30"
            />
            <button
              type="button"
              onClick={onGenerate}
              disabled={aiLoading || !aiPrompt.trim()}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-red-400/25 bg-red-500/[0.10] px-4 text-xs font-bold text-red-200 transition-colors hover:bg-red-500/[0.16] disabled:cursor-wait disabled:opacity-50"
            >
              {aiLoading ? <RotateCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
              {aiLoading ? "Thinking" : "Get pack advice"}
            </button>
          </div>
          {aiError && <p role="alert" className="mt-3 text-xs text-red-300">{aiError}</p>}
          {aiSuccess && <p role="status" className="mt-3 text-xs text-emerald-300">{aiSuccess}</p>}
          <p className="mt-2 text-[10px] leading-relaxed text-zinc-500">
            Pack advice chooses among the three supported colors. PC advice uses detected specs when available. Neither can force server time/weather or promise FPS gains.
          </p>
      </section>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(290px,0.7fr)]">
        <div className="grid gap-3 sm:grid-cols-3">
          {PACKS.map((pack) => {
            const active = selectedVariant === pack.id;
            return (
              <button
                type="button"
                key={pack.id}
                aria-pressed={active}
                onClick={() => onSelectVariant(pack.id)}
                className={`overflow-hidden rounded-xl border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
                  active ? "border-red-400/50 bg-red-500/[0.06]" : "border-white/[0.08] bg-zinc-900/55 hover:border-white/20"
                }`}
              >
                <div className="relative h-24" style={{ background: `linear-gradient(180deg, ${pack.colors[0]} 0%, ${pack.colors[1]} 56%, ${pack.colors[2]} 100%)` }}>
                  <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-[#1a2027]/35 to-transparent" aria-hidden="true" />
                  <span className="absolute left-3 top-3 rounded-full border border-white/20 bg-black/25 px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-white/85">
                    {pack.badge}
                  </span>
                  {active && <CheckCircle2 className="absolute right-3 top-3 h-4 w-4 text-white" aria-hidden="true" />}
                </div>
                <div className="p-3.5">
                  <h3 className="text-sm font-extrabold">{pack.title}</h3>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-400">{pack.description}</p>
                </div>
              </button>
            );
          })}
        </div>

        <aside className="space-y-3">
          <section aria-labelledby="sky-preview-title" className="overflow-hidden rounded-xl border border-white/[0.09] bg-zinc-900/70">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-3">
              <div>
                <p className="text-[9px] font-bold uppercase tracking-[0.15em] text-zinc-500">Color-study preview</p>
                <h3 id="sky-preview-title" className="text-sm font-bold">{selected.title}</h3>
              </div>
              <label className="flex items-center gap-2 text-[10px] text-zinc-400">
                <span>Preview time</span>
                <select
                  aria-label="Preview time of day"
                  value={previewHour}
                  onChange={(event) => setPreviewHour(Number(event.currentTarget.value))}
                  className="rounded-md border border-white/10 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
                >
                  <option value="7">Dawn</option>
                  <option value="12">Day</option>
                  <option value="19">Dusk</option>
                  <option value="0">Night</option>
                </select>
              </label>
            </div>
            <div data-sky-preview className="relative h-40 overflow-hidden transition-colors duration-300" style={{ background: `linear-gradient(180deg, ${top} 0%, ${middle} 58%, ${horizon} 100%)` }}>
              <div className="absolute inset-x-0 bottom-0 h-[34%] bg-gradient-to-t from-[#1b222a]/55 to-transparent" />
              <div className="absolute bottom-[28%] left-0 right-0 h-px bg-white/20" />
              {!isNight ? (
                <>
                  <div className="absolute right-[22%] top-[23%] h-7 w-7 rounded-full bg-[#ded3c2]/15 blur-md" />
                  <div className="absolute right-[22.8%] top-[25%] h-3 w-3 rounded-full bg-[#eee4d3]/25 blur-[1px]" />
                </>
              ) : (
                <div className="absolute right-[22%] top-[23%] h-3 w-3 rounded-full border border-[#d8e0ea]/70 bg-[#d8e0ea]/15 shadow-[0_0_12px_rgba(216,224,234,0.12)]" aria-label="Moon preview" />
              )}
              <span className="absolute bottom-2 left-3 rounded border border-white/15 bg-black/35 px-2 py-1 text-[8px] font-bold uppercase tracking-wider text-white/70">
                Simulated color only · not an in-game capture
              </span>
            </div>
          </section>
          <div className="grid grid-cols-2 gap-2 text-[10px]">
            <div className="flex items-center gap-2 rounded-lg border border-white/[0.07] bg-zinc-900/55 px-3 py-2.5 text-zinc-400">
              <Cloud className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
              Cloud model count unchanged
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-white/[0.07] bg-zinc-900/55 px-3 py-2.5 text-zinc-400">
              <Wind className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
              Contrail assets not bundled
            </div>
          </div>
          <p className="text-[10px] leading-relaxed text-zinc-500">
            Thin crossing contrails require verified cloud models and textures. The current safe color pack does not fake streaks or replace your other RPF mods.
          </p>
        </aside>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-zinc-900/55 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-bold text-zinc-200">Install {selected.title}</p>
          <p className="mt-1 text-[10px] leading-relaxed text-zinc-500">
            Applies subtle color and reduced sun scatter to the existing 13 time samples. It does not change time, weather, clouds, or unrelated game files.
          </p>
          {installStatus && <p role="status" className="mt-2 text-[11px] text-emerald-300">{installStatus}</p>}
          {installError && <p role="alert" className="mt-2 text-[11px] text-red-300">{installError}</p>}
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={onRestore}
            disabled={!native || installBusy || restoreBusy}
            className="min-h-10 rounded-lg border border-white/10 px-3 text-xs font-bold text-zinc-300 hover:bg-white/[0.06] disabled:opacity-50"
          >
            {restoreBusy ? "Restoring…" : "Restore original"}
          </button>
          <button
            type="button"
            onClick={() => onInstall(selectedVariant)}
            disabled={!native || installBusy || restoreBusy}
            className="min-h-10 rounded-lg bg-red-600 px-4 text-xs font-extrabold text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {!native ? "Windows app required" : installBusy ? "Installing…" : "Install pack"}
          </button>
        </div>
      </div>
      <div className="flex flex-wrap gap-3 text-[10px] text-zinc-500">
        <span className="inline-flex items-center gap-1.5"><Sun className="h-3 w-3" aria-hidden="true" /> Sun scatter reduced</span>
        <span className="inline-flex items-center gap-1.5"><Moon className="h-3 w-3" aria-hidden="true" /> Original night curve kept</span>
      </div>
    </section>
  );
}
