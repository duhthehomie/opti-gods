// What the four hotbar presets of the GTA 6 tab change in the saved settings, and what a change made by hand does to
// the presets. Plain functions (no React), so the rules can be tested (scripts/test-gta6-presets.ts).
import type { Gta6LayerSettings } from "@/lib/tauri-bridge";
import { MIX_ALL, methodOf } from "@/lib/gta6-framegen";
import { PRESET_SMOOTHEST, PRESET_MAX_FPS, PRESET_LOWEST_DELAY, PRESET_LOW_END } from "@/lib/gta6-pacing-rule";

/** Frame generation is on: a multiplier of 2x or more, or 0 = "Match screen" (one new frame per screen refresh). */
export const fgOn = (mult: number) => (mult | 0) === 0 || (mult | 0) > 1;
/** Multiplier value for Uncapped: 8 new frames per game frame (240 from a 30 FPS game), not limited to the screen's refresh rate. */
export const UNCAPPED = 9;

/** Smoothest and Lowest delay: the two presets that own the pacing buffer. */
const PACING = PRESET_SMOOTHEST | PRESET_LOWEST_DELAY;
const ALL = PRESET_SMOOTHEST | PRESET_MAX_FPS | PRESET_LOWEST_DELAY | PRESET_LOW_END;
/** Low-end GPU limits the motion search to this (the player applies it when the search is used). */
export const LOW_END_SEARCH_RANGE = 7;
/** Motion blur from this strength up is the Motion blur button's strong blur: the presets never change it. */
const STRONG_BLUR = 0.2;

type Change = Partial<Gta6LayerSettings>;

/**
 * The settings after change p. Changing a setting by hand (p names no presets) turns off only the presets that own
 * that setting, so their buttons go dark and the hand-set value is what is used. 5.2.204: before, any of these changes
 * turned all four presets off.
 *   pacing buffer, or the v1 pacing switches: Smoothest and Lowest delay
 *   multiplier: Max FPS (frame generation off: all four, as before)
 *   search range above 7: Low-end GPU, because it limits the search to 7
 *   v1 mode mix or engine: all four
 *   motion blur: none; while Smoothest is on, the hand-set blur becomes the blur to keep when Smoothest goes off
 * What the presets remember (ownJitterMs, ownBlur, leOld) only lasts while their preset is on.
 */
export function applySettingsChange(prev: Gta6LayerSettings, p: Change): Gta6LayerSettings {
  const next: Gta6LayerSettings = { ...prev, ...p, ...(p.mix !== undefined ? { method: methodOf(p.mix) } : {}) };
  if (p.presets === undefined) {
    const has = (...keys: string[]) => keys.some(k => k in p);
    // The one-time 5.2.204 migration marks old Low-end values so they can be restored when the button is turned off.
    // Once the user touches either slider, that marker is stale—even if they choose the same numeric value.
    if (has("sharpen", "searchRange")) next.leOld = undefined;
    const off = (has("jitterMs", "pace", "lowDelay") ? PACING : 0) | (has("mult") ? (fgOn(p.mult ?? 0) ? PRESET_MAX_FPS : ALL) : 0)
      | (has("searchRange") && (p.searchRange ?? 0) > LOW_END_SEARCH_RANGE ? PRESET_LOW_END : 0) | (has("mix", "engine") ? ALL : 0);
    if (off) next.presets = (prev.presets ?? 0) & ~off;
    if (has("blur") && (next.presets ?? 0) & PRESET_SMOOTHEST) next.ownBlur = p.blur;
  }
  const lit = next.presets ?? 0;
  if (!(lit & PACING)) next.ownJitterMs = undefined;
  if (!(lit & PRESET_SMOOTHEST)) next.ownBlur = undefined;
  if (!(lit & PRESET_LOW_END)) next.leOld = undefined;
  return next;
}

/**
 * What changing Smoothest (1) and Lowest delay (4) to the bits in presets sets. 5.2.204: only what those two own.
 *   pacing buffer: Smoothest 10 ms, Lowest delay 2 ms, both 16 ms (in Uncapped, Smoothest starts at 16 ms: see
 *     gta6-pacing-rule.ts). The user's own buffer is remembered when the first of the two goes on and put back when
 *     the last one goes off.
 *   motion blur: Smoothest sets its light 15% and remembers the user's own blur, put back when Smoothest goes off.
 *     The Motion blur button's strong blur is never changed.
 *   Nothing remembered (settings saved before 5.2.204, or a preset code) = the old off values: 6 ms, no blur.
 *   The multiplier is kept; with frame generation off it goes to Match screen so the preset has something to work on.
 * Before 5.2.204 these presets also wrote ghost suppression 5 and sharpening 35% (Smoothest), set the multiplier to
 * Match screen, and reset the buffer to 6 ms and the blur to 0 when turned off. leaq's hand-tuned Uncapped setup
 * (16 ms, sharpness 100%, ghost 8) lost all of that with one click.
 */
export function pacingChange(s: Gta6LayerSettings, presets: number): Change {
  const was = (s.presets ?? 0) & PACING, now = presets & PACING, strong = (s.blur ?? 0) >= STRONG_BLUR;
  const out: Change = { presets };
  if (now) Object.assign(out, { enabled: true, mix: MIX_ALL, autoLimit: true, ...(fgOn(s.mult) ? {} : { mult: 0 }) });
  if (now === was) return out;
  Object.assign(out, { pace: !!(now & PRESET_SMOOTHEST), lowDelay: !!(now & PRESET_LOWEST_DELAY), jitterMs: now === PACING ? 16 : now === PRESET_SMOOTHEST ? 10 : now === PRESET_LOWEST_DELAY ? 2 : s.ownJitterMs ?? 6 });
  if (!was) out.ownJitterMs = s.jitterMs ?? 6;
  if ((now ^ was) & PRESET_SMOOTHEST && !strong) Object.assign(out, now & PRESET_SMOOTHEST ? { ownBlur: s.blur ?? 0, blur: 0.15 } : { blur: s.ownBlur ?? 0 });
  return out;
}

/** Smoothest or Lowest delay button (bit 1 or 4). */
export const togglePacingPreset = (s: Gta6LayerSettings, bit: number): Change => pacingChange(s, (s.presets ?? 0) ^ bit);

/** Mode in the simple view (bits: 1 Smoothest, 0 Balanced, 4 Lowest delay). 5.2.204: the multiplier is kept (a Mode
 *  used to set Match screen); with frame generation off it goes to Match screen. */
export const pickModeChange = (s: Gta6LayerSettings, bits: number): Change =>
  ({ ...pacingChange(s, ((s.presets ?? 0) & ~PACING) | bits), enabled: true, ...(fgOn(s.mult) ? {} : { mult: 0 }) });

/** Max FPS button. It only changes the multiplier: on = 8x (Uncapped stays Uncapped), off = Match screen. Before
 *  5.2.204 it also reset the pacing buffer to 6 ms and the blur to 0. */
export const maxFpsChange = (s: Gta6LayerSettings, on: boolean): Change => on
  ? { presets: (s.presets ?? 0) | PRESET_MAX_FPS, enabled: true, mult: s.mult === 8 || s.mult === UNCAPPED ? s.mult : 8 }
  : { presets: (s.presets ?? 0) & ~PRESET_MAX_FPS, mult: 0 };

/**
 * Low-end GPU button. 5.2.204: it only changes its own bit; the lighter motion search is applied in the player while
 * the button is on. Before, it wrote 25% sharpening and (with Auto quality off) search range 7 into the settings.
 * Settings saved before 5.2.204 with it on (leOld) still hold those written values: turning it off puts 35% and 10
 * back as the old button did only if the user has not touched either slider since loading.
 */
export function lowEndChange(s: Gta6LayerSettings): Change {
  const lit = s.presets ?? 0;
  if (!(lit & PRESET_LOW_END) || !s.leOld) return { presets: lit ^ PRESET_LOW_END };
  return { presets: lit & ~PRESET_LOW_END, ...(s.sharpen === 0.25 ? { sharpen: 0.35 } : {}), ...(!(s.autoQ ?? true) && s.searchRange === LOW_END_SEARCH_RANGE ? { searchRange: 10 } : {}) };
}

/** Motion blur button: next strength (25, 50, 75, 100%), then off. Off while Smoothest is on goes back to its light
 *  15% and means there is no own blur to put back when Smoothest goes off. Presets stay lit. */
export const BLUR_STEPS = [0.25, 0.5, 0.75, 1];
export function blurButtonChange(s: Gta6LayerSettings): Change {
  const lit = s.presets ?? 0, smooth = !!(lit & PRESET_SMOOTHEST), cur = (s.blur ?? 0) >= STRONG_BLUR ? s.blur ?? 0 : 0;
  const next = BLUR_STEPS.find(v => v > cur + 0.001);
  return { blur: next ?? (smooth ? 0.15 : 0), presets: lit, ...(smooth && next === undefined ? { ownBlur: 0 } : {}), ...(s.enabled && fgOn(s.mult) ? {} : { enabled: true, mult: 0 }) };
}
