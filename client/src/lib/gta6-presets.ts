import type { Gta6LayerSettings } from "@/lib/tauri-bridge";
import { fgOn } from "@/lib/gta6-preset-buttons";

export const GTA6_PRESETS_STORAGE_KEY = "optigods.gta6.presets";
export const GTA6_PRESETS_AT_KEY = "optigods.gta6.presets.at";
export const GTA6_PRESETS_VERSION = 1;
export const GTA6_PRESETS_LIMIT = 40;
export const GTA6_PRESET_NAME_LIMIT = 40;
/** Version of the preset code that users send to each other (Copy code / Import). */
export const GTA6_PRESET_CODE_VERSION = 1;

/** What a saved preset holds: always the multiplier, plus any other setting it names.
 *  hudZones: boxes = use these, null = use the standard GTA boxes, left out = keep the boxes the user has now. */
export type Gta6PresetSettings = Omit<Partial<Gta6LayerSettings>, "hudZones"> & { mult: number; hudZones?: [number, number, number, number][] | null };

export interface Gta6SavedPreset {
  id: string;
  name: string;
  settings: Gta6PresetSettings;
  createdAt: number;
  updatedAt: number;
}

export interface Gta6PresetCollection {
  version: number;
  at: number;
  activePresetId: string | null;
  presets: Gta6SavedPreset[];
}

/**
 * The tuning settings a preset carries, with the value used when a preset does not name one (the same values as
 * Reset to defaults). Applying a preset sets every one of these, so nothing is left over from the settings before it.
 */
export const GTA6_PRESET_DEFAULTS = {
  mult: 0, presets: 0, jitterMs: 6, sharpen: 0.35, bright: 0, blur: 0, occl: 0.5, ghost: 5, charLock: 0.015, searchRange: 10,
  temporal: true, flowSmooth: true, hudAuto: true, autoQ: true, antiSmear: true,
};
type TuningKey = keyof typeof GTA6_PRESET_DEFAULTS;
const TUNING_KEYS = Object.keys(GTA6_PRESET_DEFAULTS) as TuningKey[];
/** Allowed multiplier values: 0 = Match screen, 1 = Off, 2-8 = that many frames per game frame, 9 = Uncapped. */
const MULT_VALUES = [0, 1, 2, 3, 4, 5, 6, 8, 9];
/** Allowed range of every number in a preset code: [lowest, highest, whole numbers only]. Same as the sliders. */
const NUMBER_RANGE: Partial<Record<TuningKey, [number, number, boolean]>> = {
  presets: [0, 15, true], jitterMs: [0, 16, true], sharpen: [0, 1, false], bright: [0, 1, false], blur: [0, 1, false],
  occl: [0, 1, false], ghost: [1, 8, false], charLock: [0, 0.05, false], searchRange: [6, 12, true],
};
/** Settings that belong to this PC and screen: kept in a preset saved here, never put in a preset code. */
const LOCAL_KEYS = ["enabled", "scale", "hud", "vsr", "out"] as const;
/** What the hotbar presets remember about the user's own values: kept in a preset saved here only. */
const MEMORY_KEYS = ["ownJitterMs", "ownBlur", "leOld"] as const;
const MAX_HUD_ZONES = 4;

type Loose = Record<string, unknown>;
type AnySettings = Partial<Gta6LayerSettings> | Gta6PresetSettings;
const loose = (s: AnySettings) => s as unknown as Loose;
const tuningOf = (s: AnySettings): typeof GTA6_PRESET_DEFAULTS => {
  const out: Loose = {};
  for (const k of TUNING_KEYS) out[k] = loose(s)[k] ?? GTA6_PRESET_DEFAULTS[k];
  return out as typeof GTA6_PRESET_DEFAULTS;
};

export function emptyGta6PresetCollection(): Gta6PresetCollection {
  return { version: GTA6_PRESETS_VERSION, at: 0, activePresetId: null, presets: [] };
}

export function parseGta6PresetCollection(raw?: string | null): Gta6PresetCollection {
  if (!raw) return emptyGta6PresetCollection();
  try {
    const parsed = JSON.parse(raw) as Partial<Gta6PresetCollection>;
    if (!parsed || !Array.isArray(parsed.presets)) return emptyGta6PresetCollection();
    const presets: Gta6SavedPreset[] = [];
    const seen = new Set<string>();
    for (const item of parsed.presets.slice(0, GTA6_PRESETS_LIMIT)) {
      if (!item || typeof item !== "object") continue;
      const candidate = item as Partial<Gta6SavedPreset>;
      const id = typeof candidate.id === "string" ? candidate.id.trim().slice(0, 80) : "";
      const name = typeof candidate.name === "string" ? candidate.name.trim().slice(0, GTA6_PRESET_NAME_LIMIT) : "";
      const settings = candidate.settings;
      if (!id || !name || seen.has(id) || !settings || typeof settings !== "object" || typeof settings.mult !== "number") continue;
      seen.add(id);
      const createdAt = Number(candidate.createdAt) || 0;
      const updatedAt = Number(candidate.updatedAt) || createdAt;
      presets.push({ id, name, settings: { ...settings, engine: "v2" }, createdAt, updatedAt });
    }
    const requestedActive = typeof parsed.activePresetId === "string" ? parsed.activePresetId : null;
    return {
      version: GTA6_PRESETS_VERSION,
      at: Number(parsed.at) || 0,
      activePresetId: requestedActive && seen.has(requestedActive) ? requestedActive : null,
      presets,
    };
  } catch {
    return emptyGta6PresetCollection();
  }
}

/** What "Save preset" stores: every tuning setting, the HUD zones, and this PC's own settings (output size, RTX...). */
export function presetSnapshot(s: Gta6LayerSettings): Gta6PresetSettings {
  const out: Loose = { ...tuningOf(s), hudZones: s.hudZones ? s.hudZones.map(z => [...z]) : null };
  for (const k of [...LOCAL_KEYS, ...MEMORY_KEYS]) if (loose(s)[k] !== undefined) out[k] = loose(s)[k];
  return out as Gta6PresetSettings;
}

/**
 * The full set of changes a preset makes when it is applied. Every tuning setting is set (a setting the preset does
 * not name goes to its default), so the result never depends on what was set before. This PC's own settings
 * (output size, RTX, FPS counter, render scale) only change when the preset was saved here with them, and the HUD
 * boxes only change when the preset carries them (a preset code from someone else never resets your own boxes).
 */
export function presetToApply(p: Gta6PresetSettings): Partial<Gta6LayerSettings> {
  const t = tuningOf(p);
  const out: Loose = { ...t, engine: "v2", pace: (t.presets & 1) !== 0, lowDelay: (t.presets & 4) !== 0 };
  if (p.hudZones !== undefined) out.hudZones = p.hudZones ?? undefined;
  for (const k of LOCAL_KEYS) if (loose(p)[k] !== undefined) out[k] = loose(p)[k];
  for (const k of MEMORY_KEYS) out[k] = loose(p)[k];
  // A preset code has no on/off switch for the layer: frame generation in the preset means the layer is on.
  if (out.enabled === undefined && fgOn(t.mult)) out.enabled = true;
  return out as Partial<Gta6LayerSettings>;
}

const same = (a: unknown, b: unknown) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-9 : JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** True while the current settings are still what the preset sets (what the hotbar presets remember is not compared). */
export function presetSettingsMatch(current: Gta6LayerSettings, preset: Gta6PresetSettings): boolean {
  const now = tuningOf(current), want = tuningOf(preset);
  for (const k of TUNING_KEYS) if (!same(now[k], want[k])) return false;
  if (preset.hudZones !== undefined && !same(current.hudZones, preset.hudZones)) return false;
  for (const k of LOCAL_KEYS) if (loose(preset)[k] !== undefined && !same(loose(current)[k], loose(preset)[k])) return false;
  if (preset.enabled === undefined && fgOn(want.mult) && !current.enabled) return false;
  return true;
}

/**
 * The text users send to each other: one line of JSON with every tuning setting. This PC's own settings (output
 * size, RTX, FPS counter, render scale) are left out, so a code never changes them on someone else's PC.
 */
export function exportGta6Preset(name: string, settings: AnySettings): string {
  const s: Loose = { ...tuningOf(settings) };
  if (settings.hudZones) s.hudZones = settings.hudZones;
  return JSON.stringify({ optigodsGta6Preset: GTA6_PRESET_CODE_VERSION, name: name.trim().slice(0, GTA6_PRESET_NAME_LIMIT), settings: s });
}

export type Gta6PresetImport =
  | { ok: true; name: string; settings: Gta6PresetSettings; ignored: string[] }
  | { ok: false; error: string };

/** Reads a preset code. Nothing is guessed: a wrong or out-of-range value stops the import and names the setting. */
export function importGta6Preset(text: string): Gta6PresetImport {
  if (text.length > 20000) return { ok: false, error: "This text is too long to be a preset code." };
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return { ok: false, error: "This is not a preset code. Use Copy code on a saved preset and paste the whole text here." };
  let data: unknown;
  try { data = JSON.parse(text.slice(a, b + 1)); }
  catch { return { ok: false, error: "This preset code is damaged (part of it is missing or was changed). Copy the whole code again." }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "This is not a preset code." };
  const d = data as Loose, version = d.optigodsGta6Preset;
  if (typeof version !== "number") return { ok: false, error: "This is not an Opti Gods GTA 6 preset code." };
  if (version > GTA6_PRESET_CODE_VERSION) return { ok: false, error: "This preset code was made by a newer Opti Gods. Update Opti Gods, then import it again." };
  if (version !== GTA6_PRESET_CODE_VERSION) return { ok: false, error: `Preset code version ${version} is not supported.` };
  const name = typeof d.name === "string" ? d.name.trim().slice(0, GTA6_PRESET_NAME_LIMIT) : "";
  if (!name) return { ok: false, error: "This preset code has no name." };
  const raw = d.settings;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "This preset code has no settings." };
  const src = raw as Loose, out: Loose = { ...GTA6_PRESET_DEFAULTS }, ignored: string[] = [];
  for (const [k, v] of Object.entries(src)) {
    if (k === "hudZones") {
      const ok = Array.isArray(v) && v.length <= MAX_HUD_ZONES && v.every(z => Array.isArray(z) && z.length === 4 && z.every(n => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1));
      if (!ok) return { ok: false, error: `Setting "hudZones" must be up to ${MAX_HUD_ZONES} boxes of four numbers between 0 and 1.` };
      out.hudZones = (v as number[][]).map(z => [...z]);
      continue;
    }
    if (!TUNING_KEYS.includes(k as TuningKey)) { ignored.push(k); continue; }
    const key = k as TuningKey, def = GTA6_PRESET_DEFAULTS[key];
    if (typeof def === "boolean") {
      if (typeof v !== "boolean") return { ok: false, error: `Setting "${key}" must be true or false.` };
      out[key] = v;
      continue;
    }
    if (typeof v !== "number" || !Number.isFinite(v)) return { ok: false, error: `Setting "${key}" must be a number.` };
    if (key === "mult") {
      if (!MULT_VALUES.includes(v)) return { ok: false, error: `Setting "mult" must be one of ${MULT_VALUES.join(", ")} (0 = Match screen, 1 = Off, 9 = Uncapped).` };
    } else {
      const [lo, hi, whole] = NUMBER_RANGE[key]!;
      if (v < lo || v > hi || (whole && !Number.isInteger(v))) return { ok: false, error: `Setting "${key}" must be ${whole ? "a whole number " : ""}from ${lo} to ${hi}; this code has ${v}.` };
    }
    out[key] = v;
  }
  return { ok: true, name, settings: out as Gta6PresetSettings, ignored };
}

/** A name that is not in use yet: "Name", then "Name (2)", "Name (3)"... An import never replaces a saved preset. */
export function freeGta6PresetName(name: string, taken: string[]): string {
  const used = new Set(taken.map(n => n.trim().toLocaleLowerCase()));
  if (!used.has(name.trim().toLocaleLowerCase())) return name;
  for (let i = 2; ; i++) {
    const tail = ` (${i})`, candidate = name.slice(0, GTA6_PRESET_NAME_LIMIT - tail.length).trimEnd() + tail;
    if (!used.has(candidate.toLocaleLowerCase())) return candidate;
  }
}

export function createGta6PresetId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `gta6-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
