// Graphics Pack Maker: the look model and the editor for FiveM's real sky files.
//
// FiveM reads its sky from citizen/common/data/timecycle/w_<weather>.xml. Each file holds
// regions (GLOBAL, URBAN) of settings, and every setting has 13 values, one per time slot.
// A look never invents settings and never builds a file from nothing: it rewrites values of
// settings that already exist in the file the game ships, so the file keeps everything else.

export const LOOK_MOMENTS = ["night", "dawn", "day", "sunset", "dusk"] as const;
export type LookMomentKey = (typeof LOOK_MOMENTS)[number];

export const LOOK_COLOR_KEYS = ["zenith", "horizon", "sun", "clouds", "fog"] as const;
export type LookColorKey = (typeof LOOK_COLOR_KEYS)[number];
export type LookMoment = Record<LookColorKey, string>;

export const LOOK_COLOR_LABELS: Record<LookColorKey, string> = {
  zenith: "Top of sky",
  horizon: "Horizon",
  sun: "Sun and light",
  clouds: "Clouds",
  fog: "Haze",
};

export const LOOK_MOMENT_LABELS: Record<LookMomentKey, string> = {
  night: "Night",
  dawn: "Sunrise",
  day: "Day",
  sunset: "Sunset",
  dusk: "Dusk",
};

/** Every slider runs 0-100. Unless noted, 50 leaves the game's own value untouched. */
export const LOOK_SLIDERS = [
  { key: "skyStrength", label: "Sky colour strength", low: "Soft", high: "Intense" },
  { key: "saturation", label: "Colour saturation", low: "Faded", high: "Punchy" },
  { key: "brightness", label: "Brightness", low: "Darker", high: "Brighter" },
  { key: "bloom", label: "Bloom", low: "None", high: "Dreamy" },
  { key: "cloudAmount", label: "Clouds", low: "None", high: "Double" },
  { key: "haze", label: "Haze and fog", low: "Clear", high: "Thick" },
  { key: "sunSize", label: "Sun size", low: "Small", high: "Huge" },
  { key: "sunGlow", label: "Sun glow", low: "None", high: "Blazing" },
  { key: "lightRays", label: "Sun rays", low: "Off", high: "Strong" },
  { key: "lightTint", label: "World light tint", low: "Untouched", high: "Full sun colour" },
  { key: "stars", label: "Stars", low: "None", high: "Double" },
  { key: "moonSize", label: "Moon size", low: "Small", high: "Huge" },
] as const;
export type LookSliderKey = (typeof LOOK_SLIDERS)[number]["key"];
export const LOOK_SLIDER_KEYS = LOOK_SLIDERS.map((slider) => slider.key) as LookSliderKey[];

export const LOOK_CATEGORIES = ["gta6", "clean", "night", "color", "weather", "film", "custom"] as const;
export type LookCategory = (typeof LOOK_CATEGORIES)[number];
export const LOOK_CATEGORY_LABELS: Record<LookCategory, string> = {
  gta6: "GTA 6 style",
  clean: "Clean",
  night: "Night",
  color: "Colour skies",
  weather: "Weather",
  film: "Film",
  custom: "Custom",
};

export interface GraphicsLook extends Record<LookSliderKey, number> {
  id: string;
  name: string;
  tagline: string;
  category: LookCategory;
  /** The moment that shows the look at its best; the preview opens on it. */
  heroMoment: LookMomentKey;
  /** "none" follows the time of day. A moment gives every hour that moment's sky. */
  lockMoment: LookMomentKey | "none";
  moments: Record<LookMomentKey, LookMoment>;
}

// ── Colour maths ──────────────────────────────────────────────────────────────
type Rgb = [number, number, number];

const HEX_PATTERN = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const match = value.trim().match(HEX_PATTERN);
  if (!match) return fallback;
  const digits = match[1].length === 3 ? match[1].split("").map((d) => d + d).join("") : match[1];
  return `#${digits.toLowerCase()}`;
}

function hexToLinear(hex: string): Rgb {
  const value = parseInt(normalizeHex(hex, "#000000").slice(1), 16);
  const channel = (shift: number) => Math.pow(((value >> shift) & 255) / 255, 2.2);
  return [channel(16), channel(8), channel(0)];
}

function linearToHex(rgb: Rgb): string {
  const channel = (v: number) =>
    Math.round(Math.pow(Math.min(1, Math.max(0, v)), 1 / 2.2) * 255).toString(16).padStart(2, "0");
  return `#${channel(rgb[0])}${channel(rgb[1])}${channel(rgb[2])}`;
}

const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const scaleRgb = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k];
const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Mix two hex colours the way light mixes (not the way paint numbers mix). */
export function mixHex(a: string, b: string, t: number): string {
  return linearToHex(mixRgb(hexToLinear(a), hexToLinear(b), clamp(t, 0, 1)));
}

// ── Time slots ────────────────────────────────────────────────────────────────
const SLOT_COUNT = 13;
/** Hour of each of the 13 time slots in a FiveM sky file. */
export const TIME_SLOT_HOURS = [0, 5, 6, 7, 10, 12, 16, 17, 18, 19, 20, 21, 22] as const;

/** How much of each moment (night, dawn, day, sunset, dusk) every time slot gets. */
const SLOT_WEIGHTS: number[][] = [
  [1, 0, 0, 0, 0],
  [0.6, 0.4, 0, 0, 0],
  [0, 1, 0, 0, 0],
  [0, 0.5, 0.5, 0, 0],
  [0, 0, 1, 0, 0],
  [0, 0, 1, 0, 0],
  [0, 0, 1, 0, 0],
  [0, 0, 0.6, 0.4, 0],
  [0, 0, 0.2, 0.8, 0],
  [0, 0, 0, 1, 0],
  [0, 0, 0, 0.4, 0.6],
  [0.3, 0, 0, 0, 0.7],
  [1, 0, 0, 0, 0],
];
/** How far the sun warms the east horizon (sunrise) and the west horizon (sunset) per slot. */
const EAST_WARM = [0, 0.3, 0.45, 0.3, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const WEST_WARM = [0, 0, 0, 0, 0, 0, 0, 0.2, 0.4, 0.45, 0.35, 0.1, 0];
const LOCK_SLOT: Record<LookMomentKey, number> = { night: 0, dawn: 2, day: 5, sunset: 9, dusk: 10 };
/** Hour the preview jumps to for each moment. */
export const MOMENT_HOURS: Record<LookMomentKey, number> = { night: 0, dawn: 6, day: 12, sunset: 19, dusk: 20.5 };

function slotWeights(look: GraphicsLook, slot: number): number[] {
  if (look.lockMoment === "none") return SLOT_WEIGHTS[slot];
  return LOOK_MOMENTS.map((moment) => (moment === look.lockMoment ? 1 : 0));
}

function slotColors(look: GraphicsLook, slot: number): Record<LookColorKey, Rgb> {
  const weights = slotWeights(look, slot);
  const out = {} as Record<LookColorKey, Rgb>;
  for (const key of LOOK_COLOR_KEYS) {
    const sum: Rgb = [0, 0, 0];
    LOOK_MOMENTS.forEach((moment, index) => {
      const weight = weights[index];
      if (!weight) return;
      const color = hexToLinear(look.moments[moment][key]);
      sum[0] += color[0] * weight;
      sum[1] += color[1] * weight;
      sum[2] += color[2] * weight;
    });
    out[key] = sum;
  }
  return out;
}

const skyScale = (look: GraphicsLook) => 0.6 + (look.skyStrength / 100) * 0.8;

// ── Preview colours ───────────────────────────────────────────────────────────
export interface LookPreviewColors {
  zenith: string;
  mid: string;
  horizon: string;
  sun: string;
  clouds: string;
  fog: string;
  /** 0 in daylight, 1 in full night. */
  night: number;
}

/** Colours for the on-screen preview at any hour. An approximation, not the game. */
export function lookColorsAtHour(look: GraphicsLook, hour: number): LookPreviewColors {
  const h = ((hour % 24) + 24) % 24;
  let slot = SLOT_COUNT - 1;
  for (let i = 0; i < SLOT_COUNT; i++) {
    if (h >= TIME_SLOT_HOURS[i]) slot = i;
  }
  const nextSlot = (slot + 1) % SLOT_COUNT;
  const start = TIME_SLOT_HOURS[slot];
  const end = nextSlot === 0 ? 24 : TIME_SLOT_HOURS[nextSlot];
  const t = end === start ? 0 : (h - start) / (end - start);
  const a = slotColors(look, slot);
  const b = slotColors(look, nextSlot);
  const scale = skyScale(look);
  const pick = (key: LookColorKey, k = 1) => scaleRgb(mixRgb(a[key], b[key], t), k);
  const zenith = pick("zenith", scale);
  const horizon = pick("horizon", scale);
  const wa = slotWeights(look, slot);
  const wb = slotWeights(look, nextSlot);
  const nightAt = (w: number[]) => w[0] + w[4] * 0.45;
  return {
    zenith: linearToHex(zenith),
    mid: linearToHex(mixRgb(zenith, horizon, 0.45)),
    horizon: linearToHex(horizon),
    sun: linearToHex(pick("sun")),
    clouds: linearToHex(pick("clouds")),
    fog: linearToHex(pick("fog")),
    night: clamp(nightAt(wa) + (nightAt(wb) - nightAt(wa)) * t, 0, 1),
  };
}

// ── Editing a real sky file ───────────────────────────────────────────────────
/** Recolour `base` with the hue of `color` while keeping how bright `base` was. */
function tint(base: Rgb, color: Rgb, amount: number): Rgb {
  const colorLum = luminance(color);
  const baseLum = luminance(base);
  if (amount <= 0 || colorLum < 1e-5 || baseLum < 1e-6) return base;
  const colorMax = Math.max(color[0], color[1], color[2]);
  const baseMax = Math.max(base[0], base[1], base[2]);
  const scale = Math.min(baseLum / colorLum, (baseMax * 1.5) / colorMax);
  return mixRgb(base, scaleRgb(color, scale), clamp(amount, 0, 1));
}

/** Full-strength version of a colour (brightest channel at 1), for the sun itself. */
function fullBright(color: Rgb, base: Rgb): Rgb {
  const max = Math.max(color[0], color[1], color[2]);
  return max < 1e-5 ? base : scaleRgb(color, 1 / max);
}

type SettingValues = Map<string, number[]>;

function applyLookToRegion(base: SettingValues, look: GraphicsLook): SettingValues {
  const next: SettingValues = new Map();
  const lock = look.lockMoment === "none" ? -1 : LOCK_SLOT[look.lockMoment];
  const colors = Array.from({ length: SLOT_COUNT }, (_, slot) => slotColors(look, slot));
  const east = (slot: number) => EAST_WARM[lock >= 0 ? lock : slot];
  const west = (slot: number) => WEST_WARM[lock >= 0 ? lock : slot];
  const white: Rgb = [1, 1, 1];

  const editColor = (prefix: string, edit: (slot: number, current: Rgb) => Rgb) => {
    const names = [`${prefix}_r`, `${prefix}_g`, `${prefix}_b`];
    const channels = names.map((name) => base.get(name));
    if (!channels[0] || !channels[1] || !channels[2]) return;
    const result = [new Array<number>(SLOT_COUNT), new Array<number>(SLOT_COUNT), new Array<number>(SLOT_COUNT)];
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const value = edit(slot, [channels[0][slot], channels[1][slot], channels[2][slot]]);
      for (let ch = 0; ch < 3; ch++) result[ch][slot] = clamp(value[ch], 0, 16);
    }
    names.forEach((name, ch) => next.set(name, result[ch]));
  };
  const editNumber = (name: string, edit: (current: number) => number, min = 0, max = 100000) => {
    const values = base.get(name);
    if (!values) return;
    next.set(name, values.map((value) => clamp(edit(value), min, max)));
  };

  // Sky gradient: these are the colours the player actually sees.
  const scale = skyScale(look);
  editColor("sky_zenith_col", (slot) => scaleRgb(colors[slot].zenith, scale));
  editColor("sky_zenith_transition_col", (slot) => scaleRgb(mixRgb(colors[slot].zenith, colors[slot].horizon, 0.4), scale));
  editColor("sky_azimuth_east_col", (slot) => scaleRgb(mixRgb(colors[slot].horizon, colors[slot].sun, east(slot)), scale));
  editColor("sky_azimuth_west_col", (slot) => scaleRgb(mixRgb(colors[slot].horizon, colors[slot].sun, west(slot)), scale));
  editColor("sky_azimuth_transition_col", (slot) => scaleRgb(mixRgb(colors[slot].horizon, colors[slot].zenith, 0.5), scale));
  editColor("sky_plane", (slot, current) => tint(current, colors[slot].horizon, 1));

  // Sun.
  editColor("sky_sun_col", (slot, current) => fullBright(colors[slot].sun, current));
  editColor("sky_sun_disc_col", (slot, current) => fullBright(mixRgb(colors[slot].sun, white, 0.35), current));

  // Clouds, haze and light keep the game's own brightness for each hour and take the new hue,
  // so nights stay dark and noon stays bright.
  for (const prefix of ["sky_cloud_base_col", "sky_cloud_mid_col", "sky_small_cloud_col"]) {
    editColor(prefix, (slot, current) => tint(current, colors[slot].clouds, 1));
  }
  editColor("sky_cloud_shadow_col", (slot, current) => tint(current, mixRgb(colors[slot].clouds, colors[slot].zenith, 0.5), 1));
  for (const prefix of ["fog_col", "fog_near_col", "fog_east_col", "fog_haze_col"]) {
    editColor(prefix, (slot, current) => tint(current, colors[slot].fog, 0.85));
  }
  const lightTint = look.lightTint / 100;
  editColor("light_dir_col", (slot, current) => tint(current, colors[slot].sun, lightTint * 0.8));
  editColor("light_ray_col", (slot, current) => tint(current, colors[slot].sun, lightTint));
  editColor("light_natural_amb_down_col", (slot, current) => tint(current, colors[slot].zenith, lightTint * 0.35));

  // Amounts are multiples of what the game already uses: 50 on a slider changes nothing.
  const relative = (value: number) => value / 50;
  const gentle = (value: number) => 0.5 + value / 100;
  editNumber("sky_cloud_density_mult", (v) => v * relative(look.cloudAmount));
  editNumber("sky_small_cloud_density_mult", (v) => v * relative(look.cloudAmount));
  editNumber("fog_density", (v) => v * Math.max(0.1, relative(look.haze)));
  editNumber("fog_haze_density", (v) => v * Math.max(0.1, relative(look.haze)));
  editNumber("sky_sun_disc_size", (v) => v * gentle(look.sunSize));
  editNumber("sky_sun_mie_intensity_mult", (v) => v * relative(look.sunGlow));
  editNumber("sky_sun_scatter_inten", (v) => v * relative(look.sunGlow));
  editNumber("light_ray_mult", (v) => v * relative(look.lightRays));
  editNumber("postfx_intensity_bloom", (v) => v * relative(look.bloom));
  editNumber("postfx_desaturation", (v) => v * gentle(look.saturation), 0, 2.5);
  editNumber("postfx_exposure", (v) => v + ((look.brightness - 50) / 50) * 0.5, -4, 4);
  editNumber("sky_stars_iten", (v) => v * relative(look.stars));
  editNumber("sky_moon_disc_size", (v) => v * gentle(look.moonSize));
  return next;
}

/** Weathers where the look applies in full. Storm, fog and snow weathers get half, so they stay themselves. */
const CLEAR_WEATHERS = new Set(["EXTRASUNNY", "CLEAR", "CLOUDS", "SMOG", "NEUTRAL", "CLEARING"]);
export function weatherStrength(cycleName: string): number {
  return CLEAR_WEATHERS.has(cycleName.trim().toUpperCase()) ? 1 : 0.5;
}

export interface TimecyclePatchResult {
  xml: string;
  /** Weather name inside the file, for example EXTRASUNNY. */
  cycle: string;
  regions: number;
  /** Settings whose values changed, counted once per region. */
  settingsChanged: number;
  valuesChanged: number;
}

const SETTING_PATTERN = /<([A-Za-z_][A-Za-z0-9_]*)>([^<]*)<\/\1>/g;
const REGION_PATTERN = /(<region\b[^>]*>)([\s\S]*?)(<\/region>)/g;

/**
 * Apply a look to the text of one FiveM weather sky file (w_<weather>.xml).
 * Only values of settings already in the file change. Throws when the text is not such a file.
 */
export function patchTimecycleXml(xml: string, look: GraphicsLook, strength?: number): TimecyclePatchResult {
  const cycleMatch = xml.match(/<cycle\b[^>]*\bname="([^"]+)"/);
  if (!xml.includes("<timecycle_keyframe_data") || !cycleMatch) {
    throw new Error("This is not a FiveM weather sky file.");
  }
  const cycle = cycleMatch[1];
  const k = clamp(strength ?? weatherStrength(cycle), 0, 1);
  const lock = look.lockMoment === "none" ? -1 : LOCK_SLOT[look.lockMoment];
  let regions = 0;
  let settingsChanged = 0;
  let valuesChanged = 0;

  const patched = xml.replace(REGION_PATTERN, (_whole, open: string, body: string, close: string) => {
    regions++;
    const base: SettingValues = new Map();
    for (const match of Array.from(body.matchAll(SETTING_PATTERN))) {
      const values = match[2].trim().split(/\s+/).map(Number);
      if (values.length === SLOT_COUNT && values.every(Number.isFinite)) base.set(match[1], values);
    }
    const edited = applyLookToRegion(base, look);
    const nextBody = body.replace(SETTING_PATTERN, (setting: string, name: string) => {
      const original = base.get(name);
      if (!original) return setting;
      let values = original;
      const target = edited.get(name);
      if (target) values = target.map((value, slot) => original[slot] + (value - original[slot]) * k);
      if (lock >= 0) values = new Array<number>(SLOT_COUNT).fill(values[lock]);
      let changed = 0;
      for (let slot = 0; slot < SLOT_COUNT; slot++) {
        if (Math.abs(values[slot] - original[slot]) > 5e-5) changed++;
      }
      if (!changed) return setting;
      settingsChanged++;
      valuesChanged += changed;
      return `<${name}> ${values.map((value) => value.toFixed(4)).join(" ")} </${name}>`;
    });
    return `${open}${nextBody}${close}`;
  });
  if (!regions) throw new Error("This sky file has no regions to edit.");
  return { xml: patched, cycle, regions, settingsChanged, valuesChanged };
}

// ── Built-in looks ────────────────────────────────────────────────────────────
const m = (zenith: string, horizon: string, sun: string, clouds: string, fog: string): LookMoment => ({
  zenith, horizon, sun, clouds, fog,
});
const blendMoment = (a: LookMoment, b: LookMoment, t: number): LookMoment => ({
  zenith: mixHex(a.zenith, b.zenith, t),
  horizon: mixHex(a.horizon, b.horizon, t),
  sun: mixHex(a.sun, b.sun, t),
  clouds: mixHex(a.clouds, b.clouds, t),
  fog: mixHex(a.fog, b.fog, t),
});
/** Sunrise and dusk can be left out; they are then blended from their neighbours. */
function palette(day: LookMoment, sunset: LookMoment, night: LookMoment, dawn?: LookMoment, dusk?: LookMoment) {
  return {
    night,
    dawn: dawn ?? blendMoment(sunset, day, 0.45),
    day,
    sunset,
    dusk: dusk ?? blendMoment(sunset, night, 0.55),
  };
}

export const NEUTRAL_SLIDERS: Record<LookSliderKey, number> = {
  skyStrength: 50, saturation: 50, brightness: 50, bloom: 50, cloudAmount: 50, haze: 50,
  sunSize: 50, sunGlow: 50, lightRays: 50, lightTint: 40, stars: 50, moonSize: 50,
};

type LookSeed = Pick<GraphicsLook, "id" | "name" | "tagline" | "category" | "heroMoment" | "moments"> &
  Partial<Pick<GraphicsLook, "lockMoment">> & Partial<Record<LookSliderKey, number>>;
const look = (seed: LookSeed): GraphicsLook => ({ ...NEUTRAL_SLIDERS, lockMoment: "none", ...seed });

const NATURAL_DAY = m("#4780a2", "#c3cfed", "#fff6e0", "#ffffff", "#d5def0");
const NATURAL_SUNSET = m("#4a5f9e", "#f2a66b", "#ffc98a", "#f7c9a8", "#d9a88c");
const NATURAL_NIGHT = m("#05070f", "#0d1424", "#cfd8ff", "#141a2b", "#0a0f1c");

const VICE_DAY = m("#1f74d6", "#9fdcf0", "#fff4d6", "#ffffff", "#cfeaf5");
const VICE_SUNSET = m("#4a2f8f", "#ff6a3d", "#ffb347", "#ff8fb8", "#f29a7a");
const VICE_NIGHT = m("#0b0a2a", "#3a1456", "#cdd6ff", "#2a1b4d", "#1a1033");
const VICE_DAWN = m("#3f5fb8", "#ff9e7a", "#ffd1a1", "#ffb4a8", "#f2b6a0");
const VICE_DUSK = m("#2a1560", "#e0457b", "#ff8a5c", "#b35aa6", "#6e2f6b");

export const LOOK_LIBRARY: GraphicsLook[] = [
  look({
    id: "vice_sunset", name: "Vice Sunset", category: "gta6", heroMoment: "sunset",
    tagline: "Hot orange horizon under a violet sky, pink clouds, teal-bright days.",
    moments: palette(VICE_DAY, VICE_SUNSET, VICE_NIGHT, VICE_DAWN, VICE_DUSK),
    skyStrength: 58, saturation: 68, bloom: 62, cloudAmount: 60, haze: 55, sunSize: 60, sunGlow: 70, lightRays: 60, lightTint: 65, stars: 60, moonSize: 55,
  }),
  look({
    id: "leonida_golden", name: "Leonida Golden Hour", category: "gta6", heroMoment: "sunset", lockMoment: "sunset",
    tagline: "Golden hour at every hour: amber horizon, soft lilac sky, warm light on everything.",
    moments: palette(VICE_DAY, m("#5a6fc0", "#ffb057", "#ffc76b", "#ffd9a8", "#f5c08a"), VICE_NIGHT),
    skyStrength: 55, saturation: 62, bloom: 60, haze: 60, sunSize: 62, sunGlow: 75, lightRays: 65, lightTint: 75,
  }),
  look({
    id: "ocean_drive", name: "Ocean Drive Day", category: "gta6", heroMoment: "day", lockMoment: "day",
    tagline: "Postcard afternoon all day: deep azure sky, turquoise horizon, bright white clouds.",
    moments: palette(m("#1668d8", "#8fe3ee", "#fff6dc", "#ffffff", "#c9f0f2"), VICE_SUNSET, VICE_NIGHT),
    skyStrength: 58, saturation: 72, bloom: 55, haze: 40, sunGlow: 60, lightTint: 35,
  }),
  look({
    id: "flamingo_dusk", name: "Flamingo Dusk", category: "gta6", heroMoment: "dusk", lockMoment: "dusk",
    tagline: "Pink horizon fading into deep purple, held at dusk around the clock.",
    moments: palette(VICE_DAY, VICE_SUNSET, VICE_NIGHT, VICE_DAWN, m("#3b1b78", "#ff5fa2", "#ff9a6b", "#ff8fc7", "#a8457f")),
    skyStrength: 60, saturation: 70, bloom: 66, haze: 58, sunGlow: 65, lightTint: 60, stars: 65,
  }),
  look({
    id: "neon_night", name: "Neon Night", category: "gta6", heroMoment: "night", lockMoment: "night",
    tagline: "Indigo night with a magenta glow on the horizon and bright stars.",
    moments: palette(VICE_DAY, VICE_SUNSET, m("#120a3a", "#7a1fa2", "#e6d9ff", "#3a1f6e", "#2a124f")),
    skyStrength: 62, saturation: 70, brightness: 55, bloom: 70, haze: 55, stars: 80, moonSize: 60, lightTint: 45,
  }),
  look({
    id: "keys_sunrise", name: "Keys Sunrise", category: "gta6", heroMoment: "dawn", lockMoment: "dawn",
    tagline: "Peach and pink sunrise over a soft blue sky, at every hour.",
    moments: palette(VICE_DAY, VICE_SUNSET, VICE_NIGHT, m("#5f7fd0", "#ffb199", "#ffd9a6", "#ffc2b8", "#f7c4b0")),
    skyStrength: 55, saturation: 62, bloom: 60, haze: 62, sunGlow: 70, lightTint: 60,
  }),
  look({
    id: "tropic_haze", name: "Tropic Haze", category: "gta6", heroMoment: "day",
    tagline: "Humid coastal air: pale warm haze, soft sun, colours that follow the clock.",
    moments: palette(m("#3a8fd9", "#d9eef0", "#fff1cf", "#fbfbf5", "#e6efe8"), VICE_SUNSET, VICE_NIGHT, VICE_DAWN, VICE_DUSK),
    saturation: 58, bloom: 58, haze: 78, sunGlow: 72, lightTint: 50,
  }),
  look({
    id: "natural_blue", name: "Natural Blue", category: "clean", heroMoment: "day",
    tagline: "Pale natural blue with a brighter hazy horizon. Nothing loud.",
    moments: palette(NATURAL_DAY, NATURAL_SUNSET, NATURAL_NIGHT),
    lightTint: 25,
  }),
  look({
    id: "clean_sky", name: "Clean Sky", category: "clean", heroMoment: "day",
    tagline: "No generated clouds, light haze, no sun rays, low bloom.",
    moments: palette(m("#2f78c8", "#b5d3f0", "#fff7e6", "#ffffff", "#c8dbee"), NATURAL_SUNSET, NATURAL_NIGHT),
    cloudAmount: 0, haze: 25, lightRays: 0, bloom: 30, sunGlow: 40, lightTint: 20,
  }),
  look({
    id: "purple_galaxy", name: "Purple Galaxy", category: "night", heroMoment: "night", lockMoment: "night",
    tagline: "Deep purple night packed with stars.",
    moments: palette(VICE_DAY, VICE_SUNSET, m("#0d0628", "#4b1a8a", "#d9c7ff", "#2b1259", "#1c0b3d")),
    skyStrength: 60, saturation: 66, bloom: 65, stars: 100, moonSize: 65,
  }),
  look({
    id: "blood_moon", name: "Blood Moon", category: "night", heroMoment: "night", lockMoment: "night",
    tagline: "Dark red night sky with a large moon.",
    moments: palette(NATURAL_DAY, m("#3a0a12", "#c2181f", "#ff7a5c", "#7a1a22", "#4a0d12"), m("#1a0306", "#6e0b12", "#ff5a4a", "#3a0a0d", "#2a0507")),
    skyStrength: 60, saturation: 65, bloom: 58, stars: 40, moonSize: 85, lightTint: 55,
  }),
  look({
    id: "crimson_sky", name: "Crimson Sky", category: "color", heroMoment: "sunset", lockMoment: "sunset",
    tagline: "Red sky at every hour, in Opti Gods colours.",
    moments: palette(NATURAL_DAY, m("#5a0a14", "#e11d2e", "#ff7a5c", "#c2303d", "#7a1a22"), m("#0a0305", "#3a0810", "#ff8a7a", "#2a0a0e", "#16060a")),
    skyStrength: 58, saturation: 66, bloom: 56, lightTint: 60,
  }),
  look({
    id: "emerald_sky", name: "Emerald Sky", category: "color", heroMoment: "day",
    tagline: "Green sky by day, dark forest green at night.",
    moments: palette(m("#0f8a4a", "#8fe6b0", "#f4ffd6", "#e9fff0", "#b9ecc9"), m("#0b5a3a", "#d9c24a", "#ffe08a", "#bfe6a8", "#8fb98a"), m("#03140c", "#0c3a22", "#d6ffe6", "#0c2a1a", "#061a10")),
    saturation: 62, lightTint: 45,
  }),
  look({
    id: "cotton_candy", name: "Cotton Candy", category: "color", heroMoment: "day",
    tagline: "Pastel pink and baby blue, soft and bright.",
    moments: palette(m("#7fb7ff", "#ffc9e6", "#fff3e6", "#fff0f8", "#ffdcee"), m("#9a7fe0", "#ff9ec7", "#ffc9a8", "#ffc2e0", "#f2a8cf"), m("#1a1440", "#5a2f7a", "#f0d9ff", "#3a2a66", "#2a1d4d")),
    saturation: 58, bloom: 64, haze: 60, lightTint: 45,
  }),
  look({
    id: "storm_front", name: "Storm Front", category: "weather", heroMoment: "day",
    tagline: "Heavy grey-blue sky, thick haze, muted colours.",
    moments: palette(m("#4a5563", "#8b97a3", "#dfe6ee", "#9aa3ad", "#8d98a3"), m("#3a3f52", "#a8785a", "#e6b08a", "#8a8590", "#7a747a"), m("#05070a", "#11161c", "#b9c4d6", "#0f1319", "#0a0d12")),
    saturation: 35, brightness: 44, bloom: 40, cloudAmount: 95, haze: 85, sunGlow: 30, lightRays: 20, lightTint: 30,
  }),
  look({
    id: "arctic", name: "Arctic", category: "weather", heroMoment: "day",
    tagline: "Cold pale blue sky with a white horizon.",
    moments: palette(m("#6fb7e6", "#e8f6ff", "#ffffff", "#ffffff", "#e6f2fa"), m("#6a8fd0", "#f2c9d9", "#ffe6d9", "#f2e6f0", "#d9d6e6"), m("#060b1a", "#12203a", "#dbe8ff", "#16213a", "#0c1526")),
    saturation: 42, brightness: 54, haze: 60, lightTint: 35,
  }),
  look({
    id: "faded_film", name: "Faded Film", category: "film", heroMoment: "sunset",
    tagline: "Washed-out colours and soft light, like an old film.",
    moments: palette(m("#6f8fa8", "#d6d9d2", "#fff2d9", "#f2efe6", "#d9d6cc"), m("#6a6a8a", "#e0a878", "#ffcf9a", "#e6c9b0", "#c9a88f"), m("#0a0c12", "#1a1d26", "#d9dbe6", "#181b24", "#101218")),
    saturation: 22, brightness: 48, bloom: 58, haze: 62, lightTint: 40,
  }),
];

export const DEFAULT_LOOK: GraphicsLook = LOOK_LIBRARY[0];

export function cloneLook(source: GraphicsLook): GraphicsLook {
  const moments = {} as Record<LookMomentKey, LookMoment>;
  for (const moment of LOOK_MOMENTS) moments[moment] = { ...source.moments[moment] };
  return { ...source, moments };
}

// ── Cleaning up a look that came from outside (AI, a shared file) ─────────────
const cleanText = (value: unknown, max: number, fallback: string) => {
  if (typeof value !== "string") return fallback;
  const text = value.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return text || fallback;
};
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/** Turn anything into a valid look. Unknown or broken parts fall back to `fallback`. */
export function sanitizeLook(input: unknown, fallback: GraphicsLook = DEFAULT_LOOK): GraphicsLook {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const rawMoments = (raw.moments && typeof raw.moments === "object" ? raw.moments : {}) as Record<string, unknown>;
  const moments = {} as Record<LookMomentKey, LookMoment>;
  for (const moment of LOOK_MOMENTS) {
    const source = (rawMoments[moment] && typeof rawMoments[moment] === "object" ? rawMoments[moment] : {}) as Record<string, unknown>;
    const cleaned = {} as LookMoment;
    for (const key of LOOK_COLOR_KEYS) cleaned[key] = normalizeHex(source[key], fallback.moments[moment][key]);
    moments[moment] = cleaned;
  }
  const isMoment = (value: unknown): value is LookMomentKey => LOOK_MOMENTS.includes(value as LookMomentKey);
  const name = cleanText(raw.name, 40, fallback.name);
  const result = {
    id: typeof raw.id === "string" && /^[a-z0-9_-]{1,40}$/.test(raw.id) ? raw.id : slug(name) || "custom-look",
    name,
    tagline: cleanText(raw.tagline, 140, ""),
    category: LOOK_CATEGORIES.includes(raw.category as LookCategory) ? (raw.category as LookCategory) : "custom",
    heroMoment: isMoment(raw.heroMoment) ? raw.heroMoment : fallback.heroMoment,
    lockMoment: isMoment(raw.lockMoment) ? raw.lockMoment : "none",
    moments,
  } as GraphicsLook;
  for (const key of LOOK_SLIDER_KEYS) {
    const value = raw[key];
    result[key] = typeof value === "number" && Number.isFinite(value) ? Math.round(clamp(value, 0, 100)) : fallback[key];
  }
  return result;
}

// ── Built-in idea-to-looks rules (used when the AI service is unavailable) ────
const COLOR_WORDS: Array<[string, string]> = [
  ["hot pink", "#ff2d95"], ["sky blue", "#38bdf8"], ["baby blue", "#8fc7ff"], ["blood red", "#8a0f14"],
  ["red", "#e11d2e"], ["crimson", "#b2122a"], ["scarlet", "#dc1e26"], ["blood", "#8a0f14"], ["orange", "#f97316"],
  ["amber", "#f59e0b"], ["gold", "#f5b83d"], ["golden", "#f5b83d"], ["yellow", "#f6d743"], ["lime", "#84cc16"],
  ["green", "#16a34a"], ["emerald", "#10b981"], ["forest", "#14532d"], ["mint", "#6ee7b7"], ["teal", "#14b8a6"],
  ["turquoise", "#2dd4bf"], ["cyan", "#22d3ee"], ["aqua", "#22d3ee"], ["blue", "#2563eb"], ["azure", "#1e6fd9"],
  ["navy", "#0b1b4d"], ["indigo", "#4338ca"], ["violet", "#7c3aed"], ["purple", "#8b2fc9"], ["lavender", "#b9a5f5"],
  ["magenta", "#d6249f"], ["pink", "#ff4fa3"], ["rose", "#f43f5e"], ["peach", "#ffb38a"], ["coral", "#ff6b5e"],
  ["white", "#e8eef5"], ["grey", "#6b7280"], ["gray", "#6b7280"], ["silver", "#a3acb9"], ["black", "#07080c"],
  ["brown", "#7a4a22"], ["sand", "#d9c39a"], ["beige", "#d9c39a"],
];

const THEME_WORDS: Array<[RegExp, string]> = [
  [/\b(gta ?(6|vi)|vice|miami|leonida|florida)\b/, "vice_sunset"],
  [/\b(galaxy|space|cosmic|nebula)\b/, "purple_galaxy"],
  [/\b(horror|halloween|blood moon|demon|hell)\b/, "blood_moon"],
  [/\b(storm|stormy|rain|rainy|thunder|moody|overcast|gloomy)\b/, "storm_front"],
  [/\b(snow|snowy|winter|arctic|ice|icy|frozen|cold)\b/, "arctic"],
  [/\b(fps|performance|competitive|clean|minimal|simple)\b/, "clean_sky"],
  [/\b(cartoon|anime|pastel|candy|cute|kawaii)\b/, "cotton_candy"],
  [/\b(film|vintage|retro|faded|washed|cinematic)\b/, "faded_film"],
  [/\b(neon|cyberpunk|synthwave|club)\b/, "neon_night"],
  [/\b(tropical|tropic|beach|island|humid|summer)\b/, "tropic_haze"],
  [/\b(sunset|golden hour|evening)\b/, "leonida_golden"],
  [/\b(sunrise|dawn|morning)\b/, "keys_sunrise"],
  [/\b(dusk|twilight)\b/, "flamingo_dusk"],
  [/\b(realistic|natural|real life|vanilla)\b/, "natural_blue"],
];

const MOMENT_WORDS: Array<[RegExp, LookMomentKey]> = [
  [/\b(night|midnight|moon|stars?)\b/, "night"],
  [/\b(sunrise|dawn|morning)\b/, "dawn"],
  [/\b(sunset|golden hour|evening)\b/, "sunset"],
  [/\b(dusk|twilight)\b/, "dusk"],
  [/\b(day|daytime|noon|midday|afternoon)\b/, "day"],
];

function findColors(text: string): string[] {
  const found: Array<{ index: number; end: number; hex: string }> = [];
  for (const [word, hex] of [...COLOR_WORDS].sort((a, b) => b[0].length - a[0].length)) {
    const pattern = new RegExp(`\\b${word}\\b`, "g");
    for (const match of Array.from(text.matchAll(pattern))) {
      const index = match.index ?? 0;
      const end = index + word.length;
      if (found.some((entry) => index < entry.end && end > entry.index)) continue;
      found.push({ index, end, hex });
    }
  }
  const ordered = found.sort((a, b) => a.index - b.index).map((entry) => entry.hex);
  return ordered.filter((hex, index) => ordered.indexOf(hex) === index).slice(0, 3);
}

function paletteFromColors(colors: string[]): Record<LookMomentKey, LookMoment> {
  const main = colors[0];
  const second = colors[1] ?? mixHex(main, "#ffffff", 0.35);
  const accent = colors[2] ?? mixHex(second, "#ffd9a0", 0.5);
  const day = m(mixHex(main, "#000000", 0.12), mixHex(second, "#ffffff", 0.45), mixHex(accent, "#ffffff", 0.75), mixHex(second, "#ffffff", 0.7), mixHex(second, "#ffffff", 0.55));
  const sunset = m(mixHex(main, "#1a0b2e", 0.4), mixHex(second, accent, 0.35), mixHex(accent, "#ffb347", 0.4), mixHex(second, "#ffffff", 0.3), mixHex(second, "#000000", 0.2));
  const night = m(mixHex(main, "#000000", 0.88), mixHex(second, "#000000", 0.72), mixHex(accent, "#ffffff", 0.6), mixHex(main, "#000000", 0.78), mixHex(main, "#000000", 0.84));
  return palette(day, sunset, night);
}

function titleFrom(description: string, fallback: string): string {
  const words = description.replace(/[^a-zA-Z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean).slice(0, 4);
  const title = words.map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase()).join(" ").slice(0, 28).trim();
  return title || fallback;
}

/** Rule-based looks for a plain-English idea. Always returns `count` usable looks. */
export function buildLocalLooks(description: string, count = 6): GraphicsLook[] {
  const text = description.toLowerCase();
  const themeId = THEME_WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? "natural_blue";
  const seed = cloneLook(LOOK_LIBRARY.find((entry) => entry.id === themeId) ?? DEFAULT_LOOK);
  const colors = findColors(text);
  if (colors.length) seed.moments = paletteFromColors(colors);
  const moment = MOMENT_WORDS.find(([pattern]) => pattern.test(text))?.[1];
  if (moment) seed.heroMoment = moment;
  else if (colors.length && themeId === "natural_blue") seed.heroMoment = "day";
  seed.lockMoment = /\b(always|all day|24\/7|permanent|locked?|forever|every hour|non ?stop)\b/.test(text)
    ? seed.heroMoment
    : colors.length || moment ? "none" : seed.lockMoment;
  if (/\b(dark|darker|moody|gloomy)\b/.test(text)) { seed.brightness = 42; seed.skyStrength = 42; }
  if (/\b(bright|vivid|vibrant|saturated|colou?rful|punchy)\b/.test(text)) { seed.saturation = 74; seed.skyStrength = 64; }
  if (/\b(soft|pastel|gentle|subtle)\b/.test(text)) { seed.saturation = 42; seed.skyStrength = 44; }
  if (/\b(no clouds?|cloudless|clear sky)\b/.test(text)) seed.cloudAmount = 0;
  else if (/\b(cloudy|clouds|overcast)\b/.test(text)) seed.cloudAmount = 85;
  if (/\b(fog|foggy|haze|hazy|mist|misty|humid)\b/.test(text)) seed.haze = 85;
  if (/\b(bloom|glow|glowing|dreamy)\b/.test(text)) seed.bloom = 80;
  if (/\b(stars?|starry)\b/.test(text)) seed.stars = 95;
  if (/\b(god ?rays?|sun ?rays?|light ?rays?)\b/.test(text)) seed.lightRays = 85;
  if (/\b(big|huge|giant) (sun|moon)\b/.test(text)) { seed.sunSize = 85; seed.moonSize = 85; }
  seed.name = titleFrom(description, seed.name);
  seed.category = "custom";
  seed.tagline = "Built from your idea with the built-in rules.";

  const recolor = (source: GraphicsLook, edit: (hex: string) => string): GraphicsLook => {
    const copy = cloneLook(source);
    for (const key of LOOK_MOMENTS) for (const color of LOOK_COLOR_KEYS) copy.moments[key][color] = edit(copy.moments[key][color]);
    return copy;
  };
  const bump = (source: GraphicsLook, changes: Partial<Record<LookSliderKey, number>>): GraphicsLook => {
    const copy = cloneLook(source);
    for (const key of LOOK_SLIDER_KEYS) if (changes[key] != null) copy[key] = clamp(copy[key] + (changes[key] ?? 0), 0, 100);
    return copy;
  };
  const flipped = cloneLook(seed);
  for (const key of LOOK_MOMENTS) {
    const moments = flipped.moments[key];
    [moments.zenith, moments.horizon] = [mixHex(moments.horizon, "#000000", 0.25), mixHex(moments.zenith, "#ffffff", 0.25)];
  }
  const variants: Array<[string, GraphicsLook]> = [
    ["", seed],
    ["Vivid", bump(seed, { saturation: 18, skyStrength: 14, bloom: 8 })],
    ["Soft", bump(recolor(seed, (hex) => mixHex(hex, "#ffffff", 0.18)), { saturation: -10, haze: 14 })],
    [`Always ${LOOK_MOMENT_LABELS[seed.heroMoment]}`, { ...cloneLook(seed), lockMoment: seed.heroMoment }],
    ["Deep", bump(recolor(seed, (hex) => mixHex(hex, "#000000", 0.25)), { brightness: -6, bloom: 6 })],
    ["Flipped", flipped],
  ];
  return variants.slice(0, clamp(Math.round(count), 1, 6)).map(([label, variant], index) =>
    sanitizeLook({ ...variant, id: `idea-${index + 1}`, name: label ? `${seed.name} · ${label}`.slice(0, 40) : seed.name }, seed),
  );
}
