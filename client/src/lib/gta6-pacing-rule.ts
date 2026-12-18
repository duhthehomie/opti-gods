// How the hotbar presets set the frame generation v2 pacing buffer (DisplayPacer). One place, so the player, the
// settings page and the log all show the same numbers.

/** Preset bits (Gta6LayerSettings.presets). */
export const PRESET_SMOOTHEST = 1, PRESET_MAX_FPS = 2, PRESET_LOWEST_DELAY = 4, PRESET_LOW_END = 8;

/** 5.2.204: the smallest buffer Smoothest uses in Uncapped mode. */
export const UNCAPPED_SMOOTHEST_FLOOR_MS = 16;

export interface PacingRule {
  /** The buffer never goes below this (DisplayPacer.jitterBufferMs). */
  floorMs: number;
  /** How far measured lateness may raise the buffer above the floor (DisplayPacer.autoExtraMs). */
  extraMs: number;
  /** Which share of the late frames the buffer covers: 0.95 = all but the latest 5% (DisplayPacer.autoPct). */
  pct: number;
  /** The buffer also covers uneven game frames (DisplayPacer.coverGaps). */
  coverGaps: boolean;
}

/**
 * savedMs is the saved "Frame pacing buffer" value.
 *
 * With the same savedMs, Capped mode and every setup without Smoothest use the same rule as before 5.2.204:
 *   no Smoothest: saved buffer, up to +12 ms, covers 95% of late frames
 *   Smoothest: saved buffer, up to +36 ms (+20 ms with Lowest delay), covers 90%, covers uneven game frames
 *   Uncapped, Smoothest + Lowest delay (5.2.173): up to +32 ms
 *
 * 5.2.204, Uncapped with Smoothest on: in leaq's logs at 8x, with the app in front, all four presets on waited for
 * the Xbox 25-30 times every 10 s (middle of three logs) and his own setup (16 ms buffer, no presets) 19-25 times,
 * with 55-80 in one heavy scene. Two things in Smoothest were weaker than no presets at all: it started the buffer
 * at 4 ms (10 ms without Lowest delay) where he had 16, and it covered 90% of late frames where no presets cover
 * 95%. All four presets now save 16 ms; together the pacing presets keep their previous 36 ms maximum.
 * A simulation of the pacer (frame lateness modelled on his logs, the same frames for every rule) gave, per
 * 10 s on a typical network: even game frames 25 waits with the old numbers, 10 with the new ones and 10 with his
 * own setup; a heavy scene (game at about 27 FPS, uneven) 17 old, 9 new, 55 with his own setup, which does not
 * cover uneven game frames. So in Uncapped, Smoothest now starts at 16 ms and covers 95%, keeps covering uneven
 * game frames, and keeps the same highest buffer as before, so the most delay it can add has
 * not gone up. Cost in the simulation against the old numbers: 3-5 ms more delay on a typical network, 10 ms on a
 * calm one (the same delay as his own setup there); in heavy scenes it adds about 9 ms more than his own setup.
 */
export function pacingRule(presets: number, savedMs: number, uncapped: boolean): PacingRule {
  const smoothest = (presets & PRESET_SMOOTHEST) !== 0, lowest = (presets & PRESET_LOWEST_DELAY) !== 0;
  let floorMs = savedMs, extraMs = smoothest ? (lowest ? 20 : 36) : 12, pct = smoothest ? 0.9 : 0.95;
  // Both pacing presets now save 16 ms. Keep their previous 36 ms maximum instead of raising it to 48 ms.
  if (uncapped && smoothest && lowest) {
    floorMs = Math.max(floorMs, UNCAPPED_SMOOTHEST_FLOOR_MS);
    extraMs = Math.max(0, 36 - floorMs);
  }
  if (uncapped && smoothest) {
    const top = floorMs + extraMs;
    floorMs = Math.max(floorMs, UNCAPPED_SMOOTHEST_FLOOR_MS);
    extraMs = Math.max(0, top - floorMs);
    pct = 0.95;
  }
  return { floorMs, extraMs, pct, coverGaps: smoothest };
}

/** The rule in words, for the log. */
export function pacingRuleText(r: PacingRule): string {
  return `${r.floorMs} ms, up to ${r.floorMs + r.extraMs} ms, covers ${Math.round(r.pct * 100)}% of late frames${r.coverGaps ? " and uneven game frames" : ""}`;
}
