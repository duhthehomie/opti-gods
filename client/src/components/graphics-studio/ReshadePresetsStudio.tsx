import { Check, Download, FolderArchive, LoaderCircle, MonitorCog, Palette, RotateCw, ShieldCheck } from "lucide-react";

export type ReshadeInstallState = "idle" | "installing" | "success" | "error";

export interface ReshadePresetsStudioProps {
  native: boolean;
  installState: ReshadeInstallState;
  installProgress: number;
  installStage: string;
  installError: string | null;
  installSuccess: string | null;
  onInstall: () => void;
  importBusy: boolean;
  importStatus: string;
  importError: string | null;
  onImportFile: (file: File | null) => void;
  logoColor: string;
  textColor: string;
  spin: boolean;
  onLogoColorChange: (color: string) => void;
  onTextColorChange: (color: string) => void;
  onSpinChange: (spin: boolean) => void;
}

export default function ReshadePresetsStudio({
  native,
  installState,
  installProgress,
  installStage,
  installError,
  installSuccess,
  onInstall,
  importBusy,
  importStatus,
  importError,
  onImportFile,
  logoColor,
  textColor,
  spin,
  onLogoColorChange,
  onTextColorChange,
  onSpinChange,
}: ReshadePresetsStudioProps) {
  const installing = installState === "installing";

  return (
    <section aria-labelledby="reshade-install-title" className="space-y-4 text-zinc-100">
      <header className="rounded-2xl border border-white/[0.09] bg-zinc-900/80 p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="max-w-2xl">
            <span className="mb-2 inline-flex items-center gap-2 rounded-full border border-red-400/20 bg-red-500/[0.08] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.15em] text-red-300">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Official latest ReShade
            </span>
            <h2 id="reshade-install-title" className="text-2xl font-black tracking-tight">
              Install ReShade and the Opti Gods overlay
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-zinc-400">
              The installer downloads setup directly from reshade.me, stages it away from FiveM, and stops if it finds existing plug-in files.
            </p>
          </div>
          <button
            type="button"
            onClick={onInstall}
            disabled={!native || installing}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-red-600 px-4 text-xs font-extrabold text-white transition-colors hover:bg-red-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {installing ? (
              <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : installState === "success" ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Download className="h-4 w-4" aria-hidden="true" />
            )}
            {installing ? "Installing…" : installState === "success" ? "Installed" : "Install ReShade"}
          </button>
        </div>
        {!native && (
          <p className="mt-4 rounded-lg border border-amber-300/15 bg-amber-300/[0.06] px-3 py-2 text-xs text-amber-100/80">
            One-click installation is available in the Opti Gods Windows app.
          </p>
        )}
        {installing && (
          <div className="mt-4" role="status" aria-live="polite">
            <div className="mb-1.5 flex justify-between gap-3 text-[10px] text-zinc-400">
              <span>{installStage || "Preparing installation"}</span>
              <span>{Math.round(installProgress)}%</span>
            </div>
            <div
              className="h-1.5 overflow-hidden rounded-full bg-white/[0.08]"
              role="progressbar"
              aria-label="ReShade installation progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={installProgress}
            >
              <div className="h-full rounded-full bg-red-400 transition-[width] duration-200" style={{ width: `${installProgress}%` }} />
            </div>
          </div>
        )}
        {installError && (
          <p role="alert" className="mt-4 rounded-lg border border-red-400/20 bg-red-500/[0.08] px-3 py-2 text-xs leading-relaxed text-red-200">
            {installError}
          </p>
        )}
        {installSuccess && !installing && (
          <p role="status" aria-live="polite" className="mt-4 rounded-lg border border-emerald-400/20 bg-emerald-500/[0.07] px-3 py-2 text-xs leading-relaxed text-emerald-200">
            {installSuccess}
          </p>
        )}
      </header>

      <section className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-zinc-900/55 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-xs font-bold text-zinc-200">Import a ReShade preset or asset pack</h3>
          <p className="mt-1 max-w-2xl text-[10px] leading-relaxed text-zinc-500">
            ZIPs and individual files are routed into Presets, Shaders, and Textures. Existing files are never overwritten. Only import shader code from a source you trust.
          </p>
          {importStatus && <p role="status" className="mt-2 text-[11px] text-emerald-300">{importStatus}</p>}
          {importError && <p role="alert" className="mt-2 text-[11px] text-red-300">{importError}</p>}
        </div>
        <label className="inline-flex min-h-10 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border border-white/10 px-3 text-xs font-bold text-zinc-200 hover:bg-white/[0.06] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
          {importBusy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FolderArchive className="h-4 w-4" aria-hidden="true" />}
          {importBusy ? "Importing…" : "Choose ZIP or file"}
          <input
            type="file"
            accept=".zip,.ini,.fx,.fxh,.png,.dds,.jpg,.jpeg,.bmp"
            disabled={!native || importBusy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0] ?? null;
              onImportFile(file);
              event.currentTarget.value = "";
            }}
            className="sr-only"
            aria-label="Choose a ReShade preset ZIP or asset file"
          />
        </label>
      </section>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(280px,0.8fr)]">
        <section aria-labelledby="overlay-preview-title" className="rounded-xl border border-white/[0.09] bg-zinc-900/75 p-4 sm:p-5">
          <div className="mb-4 flex items-center gap-2">
            <Palette className="h-4 w-4 text-red-300" aria-hidden="true" />
            <div>
              <p className="text-[9px] font-bold uppercase tracking-[0.16em] text-zinc-500">Overlay preview</p>
              <h3 id="overlay-preview-title" className="text-sm font-bold">Logo, text, and spin</h3>
            </div>
          </div>
          <div className="relative flex min-h-[122px] items-center justify-center overflow-hidden rounded-lg border border-white/[0.08] bg-[#131313]">
            <div className="absolute inset-0 opacity-50" aria-hidden="true" style={{ backgroundImage: "linear-gradient(rgba(255,255,255,.025) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.025) 1px, transparent 1px)", backgroundSize: "18px 18px" }} />
            <div className="relative flex flex-col items-center gap-1.5">
              <div
                role="img"
                aria-label="Opti Gods 3D logo"
                className={`h-14 w-[min(70vw,280px)] drop-shadow-[0_5px_4px_rgba(0,0,0,0.8)] ${spin ? "og-overlay-spin" : ""}`}
                style={{
                  backgroundColor: logoColor,
                  maskImage: "url('/reshade-presets/OptiGodsLogo3D.png')",
                  WebkitMaskImage: "url('/reshade-presets/OptiGodsLogo3D.png')",
                  maskRepeat: "no-repeat",
                  WebkitMaskRepeat: "no-repeat",
                  maskPosition: "center",
                  WebkitMaskPosition: "center",
                  maskSize: "contain",
                  WebkitMaskSize: "contain",
                }}
              />
              <span className="font-mono text-[9px] tracking-[0.2em]" style={{ color: textColor }}>
                GRAPHICS STUDIO
              </span>
            </div>
            <span className="absolute right-2 top-2 font-mono text-[8px] uppercase tracking-[0.15em] text-zinc-600">Preview</span>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-black/20 px-3 py-2">
              <span className="text-xs font-semibold text-zinc-200">Logo color</span>
              <input type="color" aria-label="Choose logo color" value={logoColor} onChange={(event) => onLogoColorChange(event.currentTarget.value)} className="h-7 w-9 cursor-pointer rounded border-0 bg-transparent p-0" />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-black/20 px-3 py-2">
              <span className="text-xs font-semibold text-zinc-200">Text color</span>
              <input type="color" aria-label="Choose overlay text color" value={textColor} onChange={(event) => onTextColorChange(event.currentTarget.value)} className="h-7 w-9 cursor-pointer rounded border-0 bg-transparent p-0" />
            </label>
            <label className="flex min-h-10 cursor-pointer items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-black/20 px-3 py-2">
              <span className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                <RotateCw className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" /> Spin logo
              </span>
              <input type="checkbox" aria-label="Enable logo spin" checked={spin} onChange={(event) => onSpinChange(event.currentTarget.checked)} className="h-4 w-4 accent-red-500" />
            </label>
          </div>
          <p className="mt-3 text-[10px] leading-relaxed text-zinc-500">
            These choices are saved when you install. Afterward, open ReShade with Home to change them in-game. The website banner stays independent from the logo.
          </p>
        </section>

        <aside className="space-y-3">
          <div className="rounded-xl border border-white/[0.08] bg-zinc-900/55 p-4">
            <div className="flex items-start gap-3">
              <MonitorCog className="mt-0.5 h-4 w-4 shrink-0 text-red-300" aria-hidden="true" />
              <div>
                <h3 className="text-xs font-bold text-zinc-200">FiveM still decides plug-in access</h3>
                <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                  Restart FiveM and follow its own ReShade permission prompt if one appears. Some servers block client plug-ins; this installer does not bypass that rule.
                </p>
              </div>
            </div>
          </div>
          <div className="rounded-xl border border-white/[0.08] bg-zinc-900/55 p-4">
            <p className="text-xs font-bold text-zinc-200">No FPS claim</p>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
              ReShade adds post-processing work. The overlay is visual branding, not an optimization or an AI/DLSS feature.
            </p>
          </div>
        </aside>
      </div>
      <style>{`
        @keyframes og-overlay-turn { to { transform: rotate(360deg); } }
        .og-overlay-spin { animation: og-overlay-turn 12s linear infinite; }
        @media (prefers-reduced-motion: reduce) { .og-overlay-spin { animation: none; } }
      `}</style>
    </section>
  );
}
