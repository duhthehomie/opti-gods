import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Gta6SavedPreset } from "@/lib/gta6-presets";

type Gta6Preset = Gta6SavedPreset;

type Props = {
  presets: Gta6Preset[];
  activePresetId: string | null;
  currentMatchesActive: boolean;
  canSave?: boolean;
  onSave(name: string): void;
  onApply(id: string): void;
  /** The preset as a code (one line of text) that another user can import. */
  exportCode(id: string): string;
  /** Adds the preset in a pasted code to the list (it is not applied). message says what happened. */
  onImport(text: string): { ok: boolean; message: string };
  onRename(id: string, name: string): void;
  onDelete(id: string): void;
  onReorder(ids: string[]): void;
};

const control =
  "inline-flex min-h-8 items-center justify-center rounded-md border px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-45";
const neutral = `${control} border-white/15 bg-white/[0.035] text-white/80 hover:border-white/30 hover:bg-white/[0.08]`;
const accent = `${control} border-red-600/60 bg-red-700/20 text-red-100 hover:bg-red-700/35`;
const danger = `${control} border-red-400/30 bg-red-500/10 text-red-200 hover:bg-red-500/20`;
const inputClass =
  "min-w-0 rounded-md border border-white/15 bg-[#101114] px-2.5 py-2 text-xs text-white outline-none placeholder:text-white/35 focus:border-red-500/70 focus:ring-1 focus:ring-red-500/30";

function formatDate(timestamp: number) {
  if (!Number.isFinite(timestamp)) return "Unknown date";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

export default function Gta6PresetManager({
  presets,
  activePresetId,
  currentMatchesActive,
  canSave = true,
  onSave,
  onApply,
  exportCode,
  onImport,
  onRename,
  onDelete,
  onReorder,
}: Props) {
  const [saveName, setSaveName] = useState("");
  const [saveError, setSaveError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editError, setEditError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<Gta6Preset | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // Sending: "Copy code" puts the preset's code on the clipboard. If the clipboard is not available, the code is
  // shown so it can be selected and copied by hand.
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [shownCode, setShownCode] = useState<{ id: string; code: string } | null>(null);
  const [importText, setImportText] = useState("");
  const [importResult, setImportResult] = useState<{ ok: boolean; message: string } | null>(null);
  const copyTimer = useRef(0);

  const copyCode = async (preset: Gta6Preset) => {
    const code = exportCode(preset.id);
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setShownCode(null);
      setCopiedId(preset.id);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setCopiedId(null);
      setShownCode({ id: preset.id, code });
    }
  };

  const submitImport = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!importText.trim()) { setImportResult({ ok: false, message: "Paste a preset code first." }); return; }
    const result = onImport(importText);
    setImportResult(result);
    if (result.ok) setImportText("");
  };

  const activePreset = presets.find((preset) => preset.id === activePresetId);
  const saveValidation = (name: string, ignoreId?: string) => {
    const trimmed = name.trim();
    if (!trimmed) return "Enter a name for this preset.";
    if (trimmed.length > 40) return "Use 40 characters or fewer.";
    if (presets.some((preset) => preset.id !== ignoreId && preset.name.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase())) {
      return "A preset with that name already exists.";
    }
    return "";
  };

  const submitSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const error = saveValidation(saveName);
    setSaveError(error);
    if (error) {
      nameRef.current?.focus();
      return;
    }
    onSave(saveName.trim());
    setSaveName("");
    setSaveError("");
  };

  const beginRename = (preset: Gta6Preset) => {
    setEditingId(preset.id);
    setEditName(preset.name);
    setEditError("");
  };

  const submitRename = (event: FormEvent<HTMLFormElement>, id: string) => {
    event.preventDefault();
    const error = saveValidation(editName, id);
    setEditError(error);
    if (error) return;
    onRename(id, editName.trim());
    setEditingId(null);
    setEditName("");
    setEditError("");
  };

  const reorder = (id: string, offset: number) => {
    const index = presets.findIndex((preset) => preset.id === id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= presets.length) return;
    const ids = presets.map((preset) => preset.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    onReorder(ids);
  };

  const onReorderKey = (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    if (event.altKey && event.key === "ArrowUp") {
      event.preventDefault();
      reorder(id, -1);
    } else if (event.altKey && event.key === "ArrowDown") {
      event.preventDefault();
      reorder(id, 1);
    }
  };

  const dropOn = (targetId: string) => {
    if (!draggingId || draggingId === targetId) return;
    const ids = presets.map((preset) => preset.id);
    const from = ids.indexOf(draggingId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    onReorder(ids);
    setDraggingId(null);
    setDragOverId(null);
  };

  return (
    <section
      aria-labelledby="gta6-presets-heading"
      data-testid="gta6-preset-manager"
      className="w-full min-w-0 rounded-xl border border-white/10 bg-[#17181c] p-3 text-white shadow-[0_10px_28px_rgba(0,0,0,.24)] sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="h-4 w-1 rounded-full bg-gradient-to-b from-red-400 to-red-700" />
            <h2 id="gta6-presets-heading" className="text-sm font-bold tracking-wide text-white">
              Saved presets
            </h2>
            <span className="rounded-full border border-white/10 bg-black/20 px-2 py-0.5 font-mono text-[10px] text-white/55">
              {presets.length}
            </span>
          </div>
          <p className="mt-1 pl-3 text-[11px] leading-relaxed text-white/50">
            Keep a tuning setup on this PC and apply it any time. Copy code turns a preset into text you can send; Import adds one someone sent you.
          </p>
        </div>
        <div className="shrink-0 rounded-md border border-white/10 bg-black/20 px-2.5 py-1.5 text-[10px] font-semibold">
          {activePreset ? (
            <span className={currentMatchesActive ? "text-emerald-300" : "text-amber-200"}>
              <span aria-hidden="true" className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-current align-middle" />
              {currentMatchesActive ? "APPLIED · MATCHED" : "APPLIED · MODIFIED"}
            </span>
          ) : (
            <span className="text-white/45">NO PRESET APPLIED</span>
          )}
        </div>
      </div>

      {activePreset && (
        <div className="mt-3 flex min-w-0 items-center justify-between gap-2 rounded-lg border border-red-500/20 bg-red-500/[0.07] px-3 py-2">
          <div className="min-w-0">
            <div className="text-[9px] font-bold uppercase tracking-[.14em] text-red-200/70">Current setup</div>
            <div className="truncate text-xs font-semibold text-white">{activePreset.name}</div>
          </div>
          {!currentMatchesActive && (
            <span className="shrink-0 rounded px-1.5 py-1 text-[10px] font-semibold text-amber-200/90">
              Settings changed
            </span>
          )}
        </div>
      )}

      <form onSubmit={submitSave} className="mt-3 rounded-lg border border-white/[0.075] bg-black/15 p-2.5">
        <label htmlFor="gta6-preset-name" className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[.12em] text-white/55">
          Save current settings
        </label>
        <div className="flex min-w-0 gap-2">
          <input
            ref={nameRef}
            id="gta6-preset-name"
            value={saveName}
            onChange={(event) => {
              setSaveName(event.target.value);
              if (saveError) setSaveError(saveValidation(event.target.value));
            }}
            maxLength={40}
            placeholder="e.g. 1440p · smooth"
            className={`${inputClass} flex-1`}
            disabled={!canSave}
            aria-invalid={!!saveError}
            aria-describedby={saveError ? "gta6-save-error" : undefined}
          />
          <button type="submit" className={accent} disabled={!canSave} aria-label="Save current settings as a preset">
            Save preset
          </button>
        </div>
        {!canSave && <p className="mt-1.5 text-[11px] text-amber-200/80">You reached the 40-preset limit for this PC.</p>}
        {saveError && <p id="gta6-save-error" role="alert" className="mt-1.5 text-[11px] text-red-300">{saveError}</p>}
      </form>

      <form onSubmit={submitImport} className="mt-2 rounded-lg border border-white/[0.075] bg-black/15 p-2.5" data-testid="gta6-preset-import">
        <label htmlFor="gta6-preset-import-text" className="mb-1.5 block text-[10px] font-semibold uppercase tracking-[.12em] text-white/55">
          Import a preset code
        </label>
        <div className="flex min-w-0 items-start gap-2">
          <textarea
            id="gta6-preset-import-text"
            data-testid="input-gta6-preset-import"
            value={importText}
            onChange={(event) => { setImportText(event.target.value); if (importResult) setImportResult(null); }}
            rows={2}
            spellCheck={false}
            placeholder='Paste the code here. It starts with {"optigodsGta6Preset"'
            className={`${inputClass} flex-1 resize-y font-mono`}
            disabled={!canSave}
            aria-describedby={importResult ? "gta6-import-result" : undefined}
          />
          <button type="submit" data-testid="button-gta6-preset-import" className={accent} disabled={!canSave}>
            Import
          </button>
        </div>
        <p className="mt-1.5 text-[10px] leading-relaxed text-white/40">
          Importing only adds the preset to your list; nothing changes until you press Apply. Your output size, RTX and FPS counter settings are never part of a code.
        </p>
        {importResult && (
          <p id="gta6-import-result" role={importResult.ok ? "status" : "alert"} data-testid="text-gta6-preset-import-result" className={`mt-1.5 text-[11px] ${importResult.ok ? "text-emerald-300" : "text-red-300"}`}>
            {importResult.message}
          </p>
        )}
      </form>

      <div className="mb-1.5 mt-4 flex items-center justify-between gap-2">
        <h3 className="text-[10px] font-bold uppercase tracking-[.13em] text-white/45">Your presets</h3>
        {presets.length > 1 && <span className="text-[10px] text-white/35">Drag or use Alt + ↑ / ↓ to reorder</span>}
      </div>

      {presets.length === 0 ? (
        <div className="rounded-lg border border-dashed border-white/15 bg-black/10 px-4 py-5 text-center">
          <div className="mx-auto mb-2 flex h-8 w-8 items-center justify-center rounded-lg border border-red-500/20 bg-red-500/10">
            <span aria-hidden="true" className="font-mono text-sm font-bold text-red-200">+</span>
          </div>
          <p className="text-xs font-semibold text-white/80">No saved setups yet</p>
          <p className="mx-auto mt-1 max-w-[250px] text-[11px] leading-relaxed text-white/45">
            Name your current GTA 6 tuning above. Your presets stay available on this PC.
          </p>
        </div>
      ) : (
        <ul className="space-y-1.5" aria-label="Saved GTA 6 presets">
          {presets.map((preset, index) => {
            const isActive = preset.id === activePresetId;
            const isEditing = editingId === preset.id;
            return (
              <li
                key={preset.id}
                draggable={!isEditing}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", preset.id);
                  setDraggingId(preset.id);
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setDragOverId(preset.id);
                }}
                onDragLeave={() => setDragOverId((current) => current === preset.id ? null : current)}
                onDrop={(event) => {
                  event.preventDefault();
                  const sourceId = event.dataTransfer.getData("text/plain") || draggingId;
                  if (sourceId && sourceId !== draggingId) setDraggingId(sourceId);
                  dropOn(preset.id);
                }}
                onDragEnd={() => {
                  setDraggingId(null);
                  setDragOverId(null);
                }}
                className={`min-w-0 rounded-lg border transition-colors ${
                  dragOverId === preset.id ? "border-red-500/70 bg-red-500/10" :
                    isActive ? "border-red-500/30 bg-red-500/[.065]" : "border-white/[.075] bg-white/[.025]"
                } ${draggingId === preset.id ? "opacity-45" : ""}`}
              >
                {isEditing ? (
                  <form onSubmit={(event) => submitRename(event, preset.id)} className="p-2.5">
                    <label htmlFor={`gta6-rename-${preset.id}`} className="mb-1.5 block text-[10px] font-semibold text-white/65">
                      Rename preset
                    </label>
                    <div className="flex gap-2">
                      <input
                        id={`gta6-rename-${preset.id}`}
                        autoFocus
                        value={editName}
                        onChange={(event) => {
                          setEditName(event.target.value);
                          if (editError) setEditError(saveValidation(event.target.value, preset.id));
                        }}
                        maxLength={40}
                        className={`${inputClass} flex-1`}
                        aria-invalid={!!editError}
                        aria-describedby={editError ? `gta6-rename-error-${preset.id}` : undefined}
                      />
                      <button type="submit" className={accent}>Save</button>
                      <button type="button" className={neutral} onClick={() => { setEditingId(null); setEditError(""); }}>Cancel</button>
                    </div>
                    {editError && <p id={`gta6-rename-error-${preset.id}`} role="alert" className="mt-1.5 text-[11px] text-red-300">{editError}</p>}
                  </form>
                ) : (
                  <div className="flex min-w-0 items-center gap-2 p-2">
                    <button
                      type="button"
                      className="flex h-8 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-white/30 hover:bg-white/[.06] hover:text-white/70 active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                      aria-label={`Reorder ${preset.name}; use Alt and arrow keys to move`}
                      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                      title="Drag to reorder · Alt + ↑ / ↓"
                      onKeyDown={(event) => onReorderKey(event, preset.id)}
                      onClick={(event) => event.currentTarget.focus()}
                    >
                      <span aria-hidden="true" className="text-[15px] leading-none">⋮⋮</span>
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-white">{preset.name}</span>
                        {isActive && (
                          <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                            currentMatchesActive ? "bg-emerald-400/10 text-emerald-300" : "bg-amber-300/10 text-amber-200"
                          }`}>
                            {currentMatchesActive ? "Applied" : "Modified"}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[10px] text-white/40">
                        {isActive && !currentMatchesActive ? "Current settings differ" : `Saved ${formatDate(preset.updatedAt || preset.createdAt)}`}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        className={isActive ? neutral : accent}
                        onClick={() => onApply(preset.id)}
                        aria-label={`${isActive ? "Reapply" : "Apply"} preset ${preset.name}`}
                      >
                        {isActive ? "Reapply" : "Apply"}
                      </button>
                      <button
                        type="button"
                        data-testid={`button-gta6-preset-copy-${index}`}
                        className={neutral}
                        onClick={() => void copyCode(preset)}
                        aria-label={`Copy the code for preset ${preset.name}, to send it to someone`}
                        title="Copies this preset as text you can send. The other person pastes it into Import a preset code."
                      >
                        {copiedId === preset.id ? "Copied" : "Copy code"}
                      </button>
                      <div className="hidden items-center gap-1 sm:flex">
                        <button type="button" className={neutral} onClick={() => beginRename(preset)} aria-label={`Rename ${preset.name}`}>Rename</button>
                        <button type="button" className={danger} onClick={() => setDeleteTarget(preset)} aria-label={`Delete ${preset.name}`}>Delete</button>
                      </div>
                      <details className="relative sm:hidden">
                        <summary className={`${neutral} list-none cursor-pointer px-2`} aria-label={`More actions for ${preset.name}`}>•••</summary>
                        <div className="absolute right-0 top-full z-10 mt-1 flex min-w-28 flex-col gap-1 rounded-lg border border-white/15 bg-[#202126] p-1.5 shadow-xl">
                          <button type="button" className={`${neutral} justify-start`} onClick={() => beginRename(preset)}>Rename</button>
                          <button type="button" className={`${danger} justify-start`} onClick={() => setDeleteTarget(preset)}>Delete</button>
                        </div>
                      </details>
                    </div>
                  </div>
                )}
                {!isEditing && shownCode?.id === preset.id && (
                  <div className="border-t border-white/[.075] p-2">
                    <p className="mb-1 text-[10px] text-amber-200/90">Copying did not work here. Select this text and press Ctrl+C:</p>
                    <textarea
                      readOnly
                      rows={2}
                      value={shownCode.code}
                      data-testid="text-gta6-preset-code"
                      onFocus={(event) => event.currentTarget.select()}
                      className={`${inputClass} w-full resize-y font-mono`}
                      aria-label={`Code for preset ${preset.name}`}
                    />
                  </div>
                )}
                {!isEditing && (
                  <span className="sr-only">
                    Preset {index + 1} of {presets.length}. Reorder with Alt and arrow keys.
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDeleteTarget(null);
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="gta6-delete-title"
            aria-describedby="gta6-delete-description"
            className="w-full max-w-sm rounded-xl border border-white/15 bg-[#202126] p-4 shadow-2xl"
          >
            <div className="mb-3 flex h-8 w-8 items-center justify-center rounded-lg border border-red-300/20 bg-red-400/10 font-mono text-sm font-bold text-red-200" aria-hidden="true">!</div>
            <h3 id="gta6-delete-title" className="text-sm font-bold text-white">Delete this preset?</h3>
            <p id="gta6-delete-description" className="mt-1.5 text-xs leading-relaxed text-white/60">
              <span className="font-semibold text-white/85">{deleteTarget.name}</span> will be removed from this PC. This cannot be undone.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className={neutral} onClick={() => setDeleteTarget(null)}>Keep preset</button>
              <button
                type="button"
                className={danger}
                onClick={() => {
                  onDelete(deleteTarget.id);
                  setDeleteTarget(null);
                }}
              >
                Delete preset
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
