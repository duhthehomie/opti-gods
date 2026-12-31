// Tests for the GTA 6 tab's preset rules (5.2.204): the pacing buffer rule, the four hotbar presets, saved presets
// with Copy code / Import, and the downloaded log (summary, whole-session table, setups, marks, restart carry).
// Run: npx tsx scripts/test-gta6-presets.ts [folder with real optigods-gta6-log-*.txt files]
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pacingRule, pacingRuleText, type PacingRule } from "../client/src/lib/gta6-pacing-rule";
import { applySettingsChange, blurButtonChange, isMotionBlurEnabled, lowEndChange, maxFpsChange, pickModeChange, togglePacingPreset, UNCAPPED } from "../client/src/lib/gta6-preset-buttons";
import { nvidiaRtxSeries, ogssAllowedOn } from "../client/src/lib/gta6-framegen";
import { fastTurnBlurCutPercent, fastTurnBlurScale, GHOST_CONFIDENCE_EXPONENT_GLSL, LOW_CONFIDENCE_INTERP_TRUST_GLSL } from "../client/src/lib/framegen-v2";
import {
  exportGta6Preset, freeGta6PresetName, GTA6_PRESET_DEFAULTS, importGta6Preset, parseGta6PresetCollection, presetSettingsMatch, presetSnapshot, presetToApply,
} from "../client/src/lib/gta6-presets";
import { summarizeGta6Log } from "../client/src/lib/gta6-log-summary";
import { delayTip, headlineTip, LOW_LABEL, lowTip, MADE_LABEL, madeTip, PS_PICKER_NOTE, PS_PLAYER_NOTE, PS_SETUP_PLAYER, SCREEN_LABEL, SCREEN_TIP, screenValue, sourceLabel, sourceTip } from "../client/src/lib/gta6-stat-labels";
import { DETAIL_MAX, GTA6_TABLE_HEAD, GTA6_TABLE_LEGEND, Gta6LogStore, isRoutineLine, summarizeGta6History, type Gta6LogEntry } from "../client/src/lib/gta6-log-store";
import type { Gta6LayerSettings } from "../client/src/lib/tauri-bridge";

let passed = 0;
const failed: string[] = [];
function test(name: string, run: () => void) {
  try { run(); passed++; console.log(`  ok    ${name}`); }
  catch (e) { failed.push(name); console.log(`  FAIL  ${name}\n        ${String((e as Error)?.message ?? e).split("\n").join("\n        ")}`); }
}

type S = Gta6LayerSettings;
type Rec = Record<string, unknown>;
const rec = (s: S) => s as unknown as Rec;
/** What the page's set() does with a change. */
const change = (s: S, p: Partial<S>): S => applySettingsChange(s, p);
/** A click on a hotbar preset (bit 1 Smoothest, 2 Max FPS, 4 Lowest delay, 8 Low-end GPU), as the page does it. */
const click = (s: S, bit: number): S => change(s, bit === 8 ? lowEndChange(s) : bit === 2 ? maxFpsChange(s, !((s.presets ?? 0) & 2)) : togglePacingPreset(s, bit));
const clicks = (s: S, bits: number[]) => bits.reduce(click, s);
const permutations = <T,>(a: T[]): T[][] => a.length < 2 ? [a] : a.flatMap((x, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map(r => [x, ...r]));
/** A settings object without the keys that are undefined and without the two v1 pacing switches (v2 does not read them). */
const tidy = (s: S): Rec => Object.fromEntries(Object.entries(rec(s)).filter(([k, v]) => v !== undefined && k !== "pace" && k !== "lowDelay"));

// leaq's hand-tuned setup, copied from the settings line of his log of 2026-12-17 05:56 UTC (the "good" baseline).
const TUNED: S = { enabled: true, mult: 9, method: 2, sharpen: 1, scale: 1, hud: true, autoLimit: true, vsr: false, out: 0, mix: 7, engine: "v2", jitterMs: 16, autoQ: false, antiSmear: true, fgv: 3,
  blur: 0.15, presets: 0, pace: true, lowDelay: true, ghost: 8, bright: 0.25, charLock: 0.0225, searchRange: 6, occl: 0.5 };
// Settings right after install.
const FRESH: S = { enabled: true, mult: 0, method: 2, sharpen: 0.35, scale: 1, hud: true, autoLimit: true, vsr: false, out: 0, mix: 7, engine: "v2", jitterMs: 6, autoQ: true, antiSmear: true, fgv: 3 };
/** Everything a preset button must leave alone on a hand-tuned setup. */
const HAND_TUNED_KEYS = ["sharpen", "ghost", "searchRange", "charLock", "bright", "occl", "autoQ", "antiSmear", "scale", "out", "vsr", "hud", "engine", "mix", "method"];
const ORDERS = permutations([1, 2, 4, 8]);

console.log("Pacing buffer rule");
// The rule exactly as the player had it before 5.2.204.
const before204 = (presets: number, saved: number, uncapped: boolean): PacingRule => {
  const smoothest = (presets & 1) !== 0, lowest = (presets & 4) !== 0;
  let extraMs = smoothest ? (lowest ? 20 : 36) : 12;
  if (uncapped && smoothest && lowest) extraMs = 32;
  return { floorMs: saved, extraMs, pct: smoothest ? 0.9 : 0.95, coverGaps: smoothest };
};
test("Capped mode: identical to 5.2.203 for every preset combination and every buffer value", () => {
  for (let presets = 0; presets < 16; presets++) for (let saved = 0; saved <= 16; saved++) assert.deepEqual(pacingRule(presets, saved, false), before204(presets, saved, false), `presets ${presets}, ${saved} ms`);
});
test("Uncapped without Smoothest (leaq's own setup included): identical to 5.2.203", () => {
  for (let presets = 0; presets < 16; presets++) if (!(presets & 1)) for (let saved = 0; saved <= 16; saved++) assert.deepEqual(pacingRule(presets, saved, true), before204(presets, saved, true), `presets ${presets}, ${saved} ms`);
  assert.deepEqual(pacingRule(0, 16, true), { floorMs: 16, extraMs: 12, pct: 0.95, coverGaps: false });
});
test("Uncapped with Smoothest: starts at 16 ms, covers 95%, keeps covering uneven frames, highest buffer not raised", () => {
  for (let presets = 0; presets < 16; presets++) if ((presets & 1) && !(presets & 4)) for (let saved = 0; saved <= 16; saved++) {
    const now = pacingRule(presets, saved, true), old = before204(presets, saved, true);
    assert.equal(now.floorMs, 16, `floor, presets ${presets}, ${saved} ms`);
    assert.equal(now.floorMs + now.extraMs, old.floorMs + old.extraMs, `highest buffer, presets ${presets}, ${saved} ms`);
    assert.ok(now.extraMs >= 0);
    assert.equal(now.pct, 0.95);
    assert.equal(now.coverGaps, true);
  }
  for (let presets = 0; presets < 16; presets++) if ((presets & 5) === 5) {
    const now = pacingRule(presets, 16, true);
    assert.deepEqual(now, { floorMs: 16, extraMs: 20, pct: 0.95, coverGaps: true }, `all pacing buttons, presets ${presets}`);
  }
});
test("the numbers for the buttons: all four save 16 ms and use 16 to 36 ms; Smoothest alone 16 to 46 ms", () => {
  assert.deepEqual(pacingRule(15, 16, true), { floorMs: 16, extraMs: 20, pct: 0.95, coverGaps: true });
  assert.deepEqual(pacingRule(1, 10, true), { floorMs: 16, extraMs: 30, pct: 0.95, coverGaps: true });
  assert.equal(pacingRuleText(pacingRule(15, 16, true)), "16 ms, up to 36 ms, covers 95% of late frames and uneven game frames");
  assert.equal(pacingRuleText(pacingRule(0, 16, true)), "16 ms, up to 28 ms, covers 95% of late frames");
});

test("the approved Capped setup (4x, Lowest delay + Low-end GPU) keeps its buffer rule: 2 ms, up to 14 ms", () => {
  const s = clicks({ ...FRESH, mult: 4 }, [4, 8]);
  assert.deepEqual([s.mult, s.presets, s.jitterMs, s.vsr], [4, 12, 2, false]);
  assert.deepEqual(pacingRule(s.presets ?? 0, s.jitterMs ?? 6, false), { floorMs: 2, extraMs: 12, pct: 0.95, coverGaps: false });
  assert.equal(pacingRuleText(pacingRule(s.presets ?? 0, s.jitterMs ?? 6, false)), "2 ms, up to 14 ms, covers 95% of late frames");
});
test("every preset combination, mode and saved buffer: starts at or above the saved value, never above 52 ms", () => {
  for (const uncapped of [false, true]) for (let presets = 0; presets < 16; presets++) for (let saved = 0; saved <= 16; saved++) {
    const r = pacingRule(presets, saved, uncapped), where = `presets ${presets}, ${saved} ms, ${uncapped ? "Uncapped" : "Capped"}`;
    assert.ok(r.floorMs >= saved, `floor, ${where}`);
    assert.ok(r.extraMs >= 0, `extra, ${where}`);
    assert.ok(r.floorMs + r.extraMs <= 52, `highest buffer, ${where}`);
    assert.ok(r.pct === 0.9 || r.pct === 0.95, `share of late frames, ${where}`);
    assert.equal(r.coverGaps, (presets & 1) !== 0, `uneven game frames, ${where}`);
  }
});

console.log("The four preset buttons on leaq's hand-tuned setup");
test("all four on, in every order: nothing he tuned by hand changes", () => {
  for (const order of ORDERS) {
    const s = clicks(TUNED, order);
    assert.equal(s.presets, 15, `order ${order}`);
    for (const k of HAND_TUNED_KEYS) assert.deepEqual(rec(s)[k], rec(TUNED)[k], `${k}, order ${order}`);
    assert.equal(s.mult, UNCAPPED, "Max FPS keeps Uncapped");
    assert.equal(s.blur, 0.15, "his own 15% blur is also Smoothest's");
    assert.equal(s.jitterMs, 16, "saved buffer with all four on");
    assert.equal(s.ownJitterMs, 16, "his 16 ms is remembered");
    assert.deepEqual(pacingRule(s.presets ?? 0, s.jitterMs ?? 6, true), { floorMs: 16, extraMs: 20, pct: 0.95, coverGaps: true });
  }
});
test("all four on match the exact tested settings", () => {
  const s = clicks(TUNED, [1, 2, 4, 8]);
  assert.deepEqual([s.mult, s.jitterMs, s.autoQ, s.sharpen, s.ghost, s.charLock, s.searchRange, s.occl, s.blur],
    [9, 16, false, 1, 8, 0.0225, 6, 0.5, 0.15]);
});
test("all four on then off, in every order: his setup is back (Max FPS off = Match screen is the only change)", () => {
  for (const on of ORDERS) for (const off of ORDERS) assert.deepEqual(tidy(clicks(clicks(TUNED, on), off)), tidy({ ...TUNED, mult: 0 }), `on ${on}, off ${off}`);
});
test("Smoothest, Lowest delay and Low-end GPU on then off, in every order: exactly his setup", () => {
  const three = permutations([1, 4, 8]);
  for (const on of three) for (const off of three) assert.deepEqual(tidy(clicks(clicks(TUNED, on), off)), tidy(TUNED), `on ${on}, off ${off}`);
});
test("each button alone on then off: exactly his setup (Max FPS: multiplier to Match screen)", () => {
  for (const bit of [1, 4, 8]) assert.deepEqual(tidy(clicks(TUNED, [bit, bit])), tidy(TUNED), `button ${bit}`);
  assert.deepEqual(tidy(clicks(TUNED, [2, 2])), tidy({ ...TUNED, mult: 0 }));
});

console.log("Changing a setting by hand while presets are on");
const ALL_ON = clicks(TUNED, [1, 2, 4, 8]);
test("pacing buffer slider: Smoothest and Lowest delay go off, Max FPS and Low-end GPU stay, the hand value is used", () => {
  const s = change(ALL_ON, { jitterMs: 12 });
  assert.equal(s.presets, 10);
  assert.equal(s.jitterMs, 12);
  assert.equal(s.ownJitterMs, undefined);
  assert.equal(s.ownBlur, undefined);
  assert.deepEqual(pacingRule(s.presets ?? 0, s.jitterMs ?? 6, true), before204(10, 12, true));
});
test("search range above 7 turns Low-end GPU off; 7 or less keeps it", () => {
  assert.equal(change(ALL_ON, { searchRange: 8, autoQ: false }).presets, 7);
  assert.equal(change(ALL_ON, { searchRange: 7, autoQ: false }).presets, 15);
  assert.equal(change(ALL_ON, { searchRange: 6, autoQ: false }).presets, 15);
});
test("sharpness, ghost suppression, brightness, character lock, occlusion, auto quality: no preset goes off", () => {
  for (const p of [{ sharpen: 0.5 }, { ghost: 6 }, { bright: 0.1 }, { charLock: 0.01 }, { occl: 0.6 }, { autoQ: true }, { antiSmear: false }, { temporal: false }, { hudAuto: false }, { vsr: true }, { out: 1440 }] as Partial<S>[]) {
    const s = change(ALL_ON, p);
    assert.equal(s.presets, 15, JSON.stringify(p));
    assert.equal(s.jitterMs, 16, JSON.stringify(p));
    assert.equal(s.ownJitterMs, 16, JSON.stringify(p));
  }
});
test("multiplier by hand: Max FPS goes off; frame generation off turns all four off", () => {
  assert.equal(change(ALL_ON, { mult: 4 }).presets, 13);
  const off = change(ALL_ON, { mult: 1 });
  assert.equal(off.presets, 0);
  assert.equal(off.ownJitterMs, undefined);
});
test("motion blur slider while Smoothest is on: becomes the blur that stays when Smoothest goes off", () => {
  const light = change(ALL_ON, { blur: 0.1 });
  assert.equal(light.presets, 15);
  assert.equal(click(light, 1).blur, 0.1);
  const strong = change(ALL_ON, { blur: 0.3 });
  assert.equal(click(strong, 1).blur, 0.3);
});

console.log("Smoothest, Lowest delay and Mode from fresh settings");
test("buffer values 10 / 2 / 16 ms and Smoothest's 15% blur; off puts 6 ms and no blur back", () => {
  const sm = click(FRESH, 1);
  assert.deepEqual([sm.presets, sm.jitterMs, sm.blur, sm.ownJitterMs, sm.ownBlur], [1, 10, 0.15, 6, 0]);
  const both = click(sm, 4);
  assert.deepEqual([both.presets, both.jitterMs, both.blur], [5, 16, 0.15]);
  const fast = click(both, 1);
  assert.deepEqual([fast.presets, fast.jitterMs, fast.blur], [4, 2, 0]);
  const none = click(fast, 4);
  assert.deepEqual(tidy(none), tidy({ ...FRESH, presets: 0, blur: 0 }));
  assert.deepEqual([click(FRESH, 4).jitterMs, click(FRESH, 4).blur], [2, undefined]);
});
test("Smoothest never writes sharpness, ghost suppression or the multiplier (it did before 5.2.204)", () => {
  const s = click({ ...FRESH, sharpen: 0.8, ghost: 7.5, mult: 6 }, 1);
  assert.deepEqual([s.sharpen, s.ghost, s.mult], [0.8, 7.5, 6]);
});
test("with frame generation off, a pacing preset turns it on at Match screen", () => {
  const s = click({ ...FRESH, mult: 1, enabled: false }, 1);
  assert.deepEqual([s.mult, s.enabled, s.presets], [0, true, 1]);
});
test("the Motion blur button's strong blur survives Smoothest on and off", () => {
  const s = click({ ...FRESH, blur: 0.5 }, 1);
  assert.equal(s.blur, 0.5);
  assert.equal(click(s, 1).blur, 0.5);
});
test("Mode (simple view): keeps the multiplier, switches the buffer, Balanced puts the own values back", () => {
  const sm = change(TUNED, pickModeChange(TUNED, 1));
  assert.deepEqual([sm.presets, sm.mult, sm.jitterMs, sm.sharpen, sm.ghost], [1, 9, 10, 1, 8]);
  const fast = change(sm, pickModeChange(sm, 4));
  assert.deepEqual([fast.presets, fast.mult, fast.jitterMs, fast.blur], [4, 9, 2, 0.15]);
  const balanced = change(fast, pickModeChange(fast, 0));
  assert.deepEqual(tidy(balanced), tidy(TUNED));
  const keepsOthers = change(ALL_ON, pickModeChange(ALL_ON, 0));
  assert.equal(keepsOthers.presets, 10);
});

console.log("Max FPS, Low-end GPU and Motion blur buttons");
test("Max FPS only changes the multiplier: on = 8x (Uncapped stays), off = Match screen", () => {
  for (const [from, to] of [[0, 8], [1, 8], [4, 8], [8, 8], [9, 9]]) {
    const on = click({ ...TUNED, mult: from }, 2);
    assert.deepEqual([on.mult, on.presets, on.enabled], [to, 2, true], `from ${from}`);
    assert.deepEqual(tidy({ ...on, mult: 0, presets: 0 }), tidy({ ...TUNED, mult: 0 }), `from ${from}: nothing else changed`);
  }
  assert.equal(click(click(TUNED, 2), 2).mult, 0);
});
test("Low-end GPU changes only its own switch", () => {
  const on = click(TUNED, 8);
  assert.deepEqual(tidy({ ...on, presets: 0 }), tidy(TUNED));
  const fresh = click(FRESH, 8);
  assert.deepEqual(tidy({ ...fresh, presets: 0 }), tidy({ ...FRESH, presets: 0 }));
});
test("Low-end GPU that was on before 5.2.204: off restores old values only if the user has not touched either slider", () => {
  const old: S = { ...FRESH, presets: 8, sharpen: 0.25, autoQ: false, searchRange: 7, leOld: true };
  assert.deepEqual([click(old, 8).sharpen, click(old, 8).searchRange, click(old, 8).presets, click(old, 8).leOld], [0.35, 10, 0, undefined]);
  const manualSharpness: S = { ...old };
  const touchedSharpness = change(manualSharpness, { sharpen: 0.25 });
  assert.equal(touchedSharpness.leOld, undefined);
  assert.deepEqual([click(touchedSharpness, 8).sharpen, click(touchedSharpness, 8).searchRange], [0.25, 7]);
  const manualRange: S = { ...FRESH, presets: 8, sharpen: 0.25, autoQ: false, searchRange: 7, leOld: true };
  const touchedRange = change(manualRange, { searchRange: 7 });
  assert.equal(touchedRange.leOld, undefined);
  assert.deepEqual([click(touchedRange, 8).sharpen, click(touchedRange, 8).searchRange], [0.25, 7]);
  const retuned: S = { ...FRESH, presets: 8, sharpen: 1, autoQ: false, searchRange: 6, leOld: true };
  assert.deepEqual([click(retuned, 8).sharpen, click(retuned, 8).searchRange], [1, 6]);
});
test("Motion blur reads on for every positive value and off at zero", () => {
  assert.equal(isMotionBlurEnabled(0), false);
  assert.equal(isMotionBlurEnabled(0.15), true);
  assert.equal(isMotionBlurEnabled(1), true);
});
test("fast turns fully suppress added motion blur, and diagnostics report the same cut", () => {
  assert.deepEqual([fastTurnBlurScale(0), fastTurnBlurCutPercent(0)], [1, 0]);
  assert.deepEqual([fastTurnBlurScale(0.73), fastTurnBlurCutPercent(0.73)], [0.27, 73]);
  assert.deepEqual([fastTurnBlurScale(1), fastTurnBlurCutPercent(1)], [0, 100]);
  assert.deepEqual([fastTurnBlurScale(-1), fastTurnBlurCutPercent(2)], [1, 100]);
});
test("uncertain shader matches select the nearer real frame instead of cross-fading", () => {
  assert.equal(GHOST_CONFIDENCE_EXPONENT_GLSL, "mix(1.0, u_ghost, 1.0 - conf)");
  assert.equal(LOW_CONFIDENCE_INTERP_TRUST_GLSL, "smoothstep(0.05, 0.35, conf)");
});
test("Motion blur button: 25, 50, 75, 100%, then truly off, including with Smoothest on", () => {
  let s = FRESH;
  const seen: (number | undefined)[] = [];
  for (let i = 0; i < 5; i++) { s = change(s, blurButtonChange(s)); seen.push(s.blur); }
  assert.deepEqual(seen, [0.25, 0.5, 0.75, 1, 0]);
  let t = click(FRESH, 1);
  for (let i = 0; i < 5; i++) t = change(t, blurButtonChange(t));
  assert.deepEqual([t.blur, t.presets], [0, 1]);
  assert.equal(click(t, 1).blur, 0);
});

console.log("Saved presets, Copy code and Import");
const MESSY: S = { ...FRESH, mult: 3, presets: 5, jitterMs: 4, blur: 0.15, sharpen: 0.6, ghost: 2, charLock: 0.05, searchRange: 12, bright: 1, occl: 0.1, temporal: false, flowSmooth: false, hudAuto: false, autoQ: false, antiSmear: false,
  ownJitterMs: 9, ownBlur: 0.1, out: 1440, vsr: true, hudZones: [[0.1, 0.1, 0.2, 0.2]] };
const tuning = (s: Partial<S>) => Object.fromEntries(Object.keys(GTA6_PRESET_DEFAULTS).map(k => [k, (s as Rec)[k] ?? (GTA6_PRESET_DEFAULTS as Rec)[k]]));
test("a saved preset gives the same tuning whatever was set before it", () => {
  const snap = presetSnapshot(TUNED);
  for (const start of [FRESH, MESSY, ALL_ON, TUNED]) {
    const s = change(start, presetToApply(snap));
    assert.deepEqual(tuning(s), tuning(TUNED));
    assert.equal(presetSettingsMatch(s, snap), true);
    assert.deepEqual(pacingRule(s.presets ?? 0, s.jitterMs ?? 6, true), pacingRule(0, 16, true));
  }
});
test("a saved preset with the buttons on comes back with what the buttons remember", () => {
  const s = change(FRESH, presetToApply(presetSnapshot(ALL_ON)));
  assert.deepEqual(tuning(s), tuning(ALL_ON));
  assert.deepEqual([s.ownJitterMs, s.ownBlur], [16, 0.15]);
  const off = clicks(s, [1, 4, 8]);
  assert.deepEqual(tuning(off), tuning({ ...TUNED, presets: 2 }));
  assert.deepEqual([off.ownJitterMs, off.ownBlur, off.leOld], [undefined, undefined, undefined]);
});
test("\"matched\" turns off as soon as any tuning setting differs", () => {
  const snap = presetSnapshot(TUNED);
  for (const p of [{ mult: 8 }, { presets: 1 }, { jitterMs: 15 }, { sharpen: 0.95 }, { bright: 0.3 }, { blur: 0.2 }, { occl: 0.55 }, { ghost: 7.5 }, { charLock: 0.02 }, { searchRange: 7 }, { temporal: false }, { flowSmooth: false },
    { hudAuto: false }, { autoQ: true }, { antiSmear: false }, { out: 1440 }, { vsr: true }, { hudZones: [[0, 0, 0.1, 0.1]] }] as Partial<S>[]) assert.equal(presetSettingsMatch({ ...TUNED, ...p }, snap), false, JSON.stringify(p));
});
test("a code holds every tuning setting and nothing that belongs to one PC", () => {
  const code = exportGta6Preset("  leaq tuned 8x  ", { ...TUNED, out: 2160, vsr: true, ownJitterMs: 3 });
  assert.equal(code.includes("\n"), false);
  const data = JSON.parse(code);
  assert.deepEqual(Object.keys(data), ["optigodsGta6Preset", "name", "settings"]);
  assert.equal(data.name, "leaq tuned 8x");
  assert.deepEqual(Object.keys(data.settings).sort(), Object.keys(GTA6_PRESET_DEFAULTS).sort());
  assert.deepEqual(data.settings, tuning(TUNED));
});
test("Copy code then Import gives the same preset (his setup, all four on, fresh, a full custom one)", () => {
  for (const s of [TUNED, ALL_ON, FRESH, MESSY]) {
    const r = importGta6Preset(exportGta6Preset("Round trip", s));
    assert.equal(r.ok, true);
    if (!r.ok) continue;
    assert.deepEqual(r.ignored, []);
    assert.deepEqual(tuning(r.settings as Partial<S>), tuning(s));
    assert.deepEqual(r.settings.hudZones, s.hudZones);
    const applied = change(FRESH, presetToApply(r.settings));
    assert.deepEqual(tuning(applied), tuning(s));
    assert.equal(presetSettingsMatch(applied, r.settings), true);
  }
});
test("an imported preset never changes output size, RTX, render scale, the FPS counter or your own HUD boxes", () => {
  const mine: S = { ...FRESH, out: 1440, vsr: true, scale: 1.5, hud: false, hudZones: [[0.5, 0.5, 0.1, 0.1]] };
  const r = importGta6Preset(exportGta6Preset("From a friend", TUNED));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const s = change(mine, presetToApply(r.settings));
  assert.deepEqual([s.out, s.vsr, s.scale, s.hud, s.hudZones], [1440, true, 1.5, false, [[0.5, 0.5, 0.1, 0.1]]]);
  assert.deepEqual(tuning(s), tuning(TUNED));
  const boxes = importGta6Preset(exportGta6Preset("With boxes", MESSY));
  assert.equal(boxes.ok && change(mine, presetToApply(boxes.settings)).hudZones?.[0]?.[0], 0.1);
});
test("an imported preset with the layer off on this PC turns the layer on (frame generation is part of the preset)", () => {
  const r = importGta6Preset(exportGta6Preset("On", TUNED));
  assert.equal(r.ok && change({ ...FRESH, enabled: false, mult: 1 }, presetToApply(r.settings)).enabled, true);
});
test("a code pasted with other text around it still imports", () => {
  const code = exportGta6Preset("Wrapped", TUNED);
  for (const text of [`Here is your preset:\n\`\`\`json\n${code}\n\`\`\`\nPaste it into Import.`, `  ${code}  \r\n`, `Preset code for these settings (Settings > Advanced > Saved presets > Import): ${code}`]) {
    const r = importGta6Preset(text);
    assert.equal(r.ok && r.name, "Wrapped", text.slice(0, 30));
  }
});
const code = (settings: Rec, extra: Rec = {}) => JSON.stringify({ optigodsGta6Preset: 1, name: "Test", settings, ...extra });
test("settings this version does not know are listed and not used; missing ones get their default", () => {
  const r = importGta6Preset(code({ mult: 8, jitterMs: 12, futureThing: 5, vsr: true, out: 2160, enabled: false, engine: "v1", scale: 3, ownJitterMs: 1, __proto__x: 1 }));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.ignored.sort(), ["__proto__x", "enabled", "engine", "futureThing", "out", "ownJitterMs", "scale", "vsr"]);
  assert.deepEqual(r.settings, { ...GTA6_PRESET_DEFAULTS, mult: 8, jitterMs: 12 });
  const proto = importGta6Preset('{"optigodsGta6Preset":1,"name":"P","settings":{"mult":0,"__proto__":{"polluted":true}}}');
  assert.equal(proto.ok, true);
  assert.equal(({} as Rec).polluted, undefined);
  assert.equal(proto.ok && (proto.settings as Rec).polluted, undefined);
});
test("every lowest and highest allowed value imports", () => {
  for (const settings of [{ mult: 0, presets: 0, jitterMs: 0, sharpen: 0, bright: 0, blur: 0, occl: 0, ghost: 1, charLock: 0, searchRange: 6 }, { mult: 9, presets: 15, jitterMs: 16, sharpen: 1, bright: 1, blur: 1, occl: 1, ghost: 8, charLock: 0.05, searchRange: 12 }]) {
    const r = importGta6Preset(code(settings));
    assert.equal(r.ok, true, JSON.stringify(settings));
    assert.deepEqual(r.ok && tuning(r.settings as Partial<S>), tuning(settings as Partial<S>));
  }
});
test("wrong or out-of-range codes are refused with the setting named, never guessed", () => {
  const bad: [string, RegExp][] = [
    ["", /not a preset code/], ["hello", /not a preset code/], ["{ not json }", /damaged/], ["[1,2]", /not a preset code/], ['{"name":"x","settings":{"mult":0}}', /not an Opti Gods/],
    [JSON.stringify({ optigodsGta6Preset: 2, name: "x", settings: { mult: 0 } }), /newer Opti Gods/], [JSON.stringify({ optigodsGta6Preset: 0, name: "x", settings: { mult: 0 } }), /not supported/],
    [JSON.stringify({ optigodsGta6Preset: 1, name: "  ", settings: { mult: 0 } }), /no name/], [JSON.stringify({ optigodsGta6Preset: 1, name: "x" }), /no settings/], [JSON.stringify({ optigodsGta6Preset: 1, name: "x", settings: [] }), /no settings/],
    [code({ mult: 7 }), /"mult" must be one of/], [code({ mult: 10 }), /"mult"/], [code({ mult: "8" }), /"mult" must be a number/], [code({ mult: 2.5 }), /"mult"/],
    [code({ jitterMs: 17 }), /"jitterMs" must be a whole number from 0 to 16; this code has 17/], [code({ jitterMs: -1 }), /"jitterMs"/], [code({ jitterMs: 6.5 }), /"jitterMs"/],
    [code({ presets: 16 }), /"presets"/], [code({ sharpen: 1.5 }), /"sharpen" must be from 0 to 1/], [code({ bright: -0.1 }), /"bright"/], [code({ blur: 2 }), /"blur"/], [code({ occl: 1.01 }), /"occl"/],
    [code({ ghost: 0.5 }), /"ghost"/], [code({ ghost: 9 }), /"ghost"/], [code({ charLock: 0.06 }), /"charLock"/], [code({ searchRange: 5 }), /"searchRange"/], [code({ searchRange: 13 }), /"searchRange"/],
    [code({ autoQ: 1 }), /"autoQ" must be true or false/], [code({ temporal: "yes" }), /"temporal"/], [code({ sharpen: null }), /"sharpen" must be a number/],
    [code({ hudZones: [[0, 0, 2, 1]] }), /"hudZones"/], [code({ hudZones: [[0, 0, 1]] }), /"hudZones"/], [code({ hudZones: "none" }), /"hudZones"/], [code({ hudZones: [[0, 0, 0.1, 0.1], [0, 0, 0.1, 0.1], [0, 0, 0.1, 0.1], [0, 0, 0.1, 0.1], [0, 0, 0.1, 0.1]] }), /"hudZones"/],
    ["x".repeat(20001), /too long/],
  ];
  for (const [text, want] of bad) {
    const r = importGta6Preset(text);
    assert.equal(r.ok, false, text.slice(0, 60));
    if (!r.ok) assert.match(r.error, want, text.slice(0, 60));
  }
});
test("an imported name that is taken gets a number; names stay within 40 characters", () => {
  assert.equal(freeGta6PresetName("Smooth", ["Other"]), "Smooth");
  assert.equal(freeGta6PresetName("Smooth", ["smooth "]), "Smooth (2)");
  assert.equal(freeGta6PresetName("Smooth", ["Smooth", "SMOOTH (2)"]), "Smooth (3)");
  const long = "A".repeat(40), next = freeGta6PresetName(long, [long]);
  assert.equal(next.length, 40);
  assert.equal(next.endsWith(" (2)"), true);
  const r = importGta6Preset(JSON.stringify({ optigodsGta6Preset: 1, name: "N".repeat(60), settings: { mult: 0 } }));
  assert.equal(r.ok && r.name.length, 40);
});
test("the saved list survives being written and read again", () => {
  const stored = { version: 1, at: 5, activePresetId: "b", presets: [
    { id: "a", name: "Mine", settings: presetSnapshot(TUNED), createdAt: 1, updatedAt: 2 },
    { id: "b", name: "Imported", settings: (importGta6Preset(exportGta6Preset("Imported", ALL_ON)) as { settings: Rec }).settings, createdAt: 3, updatedAt: 3 },
    { id: "a", name: "Duplicate id", settings: { mult: 0 }, createdAt: 1, updatedAt: 1 }, { id: "c", name: "No settings" }, null, { id: "d", name: "", settings: { mult: 0 } },
  ] };
  const back = parseGta6PresetCollection(JSON.stringify(stored));
  assert.deepEqual(back.presets.map(p => p.name), ["Mine", "Imported"]);
  assert.equal(back.activePresetId, "b");
  assert.deepEqual(tuning(change(FRESH, presetToApply(back.presets[0].settings))), tuning(TUNED));
  assert.deepEqual(tuning(change(FRESH, presetToApply(back.presets[1].settings))), tuning(ALL_ON));
  assert.deepEqual(parseGta6PresetCollection("not json").presets, []);
  assert.deepEqual(parseGta6PresetCollection(null).presets, []);
});

console.log("Session summary at the top of the downloaded log");
const line = (t: string, buffer: number, using: number, waits: number, longest: number, sent: number, shown: number, made: number, tail = "") =>
  `[+${t}] own player: frames last 10 s: engine v2 (delay about ${40 + waits} ms, jitter buffer ${buffer} ms (using ${using.toFixed(1)}), waited for the Xbox ${waits}x (${waits * 20} ms in total, longest ${longest.toFixed(1)} ms), quality manual, scene cuts 0, motion 12 px, strength 100%, bad match 1%, fast-turn blur cut 0%), Xbox sent ${sent}, shown ${shown} FPS (made ${made}/s)${tail}, pacing moved 0 frames`;
test("made-up log: numbers, tabbed-out reports on their own line, freezes and errors counted", () => {
  const out = summarizeGta6Log([
    "[+0:05] own player: frame gen v2 ready",
    line("0:10", 16, 17.1, 11, 81.6, 601, 240, 236),
    line("0:20", 16, 19.5, 9, 94.1, 598, 242, 234),
    line("0:30", 16, 22, 30, 120, 590, 200, 180, ", tabbed out 6.7 s of these 10 s"),
    line("0:35", 16, 22, 14, 120, 590, 233, 231, ", tabbed out 10.0 s of these 10 s"),
    "[+0:31] own player: freeze: this PC paused the picture for 300 ms",
    "[+0:40] own player: frames last 10 s: engine v1 (2x)",
    line("0:50", 16, 16, 20, 60.5, 600, 239, 238),
  ], 2).join("\n");
  assert.match(out, /reports used: 3 with Opti Gods in focus for the whole 10 s \(stream time 0:10 to 0:50\), 1 from legacy frame gen v1 left out/);
  assert.match(out, /with Opti Gods tabbed out for part or all of the 10 s \(2 reports, not in the numbers above\): frames made per second middle 231, waits for the Xbox per 10 s middle 30/);
  assert.match(out, /frames made per second: lowest 234, middle 236, highest 238/);
  assert.match(out, /frames shown per second \(FPS counter\): lowest 239, middle 240, highest 242/);
  assert.match(out, /video frames from the Xbox per 10 s \(repeats included\): lowest 598, middle 600, highest 601/);
  assert.doesNotMatch(out, /frames from the Xbox per second: /);
  assert.match(out, /pacing buffer in use: lowest 16\.0 ms, middle 17\.1 ms, highest 19\.5 ms/);
  assert.match(out, /waits for the Xbox per 10 s: lowest 9, middle 11, highest 20 \(longest single wait 94\.1 ms\)/);
  assert.match(out, /freezes logged: 1; errors logged: 2/);
});
test("a log without frame generation reports says so", () => {
  assert.match(summarizeGta6Log(["[+0:05] own player: connecting"], 0).join("\n"), /no frame generation v2 reports with Opti Gods in focus in this log; freezes logged: 0; errors logged: 0/);
  assert.match(summarizeGta6Log([], 3).join("\n"), /errors logged: 3/);
  const onlyAway = summarizeGta6Log([line("0:30", 16, 22, 30, 120, 590, 200, 180, ", tabbed out 10.0 s of these 10 s")], 0);
  assert.deepEqual(onlyAway.slice(1), ["  no frame generation v2 reports with Opti Gods in focus in this log; freezes logged: 0; errors logged: 0",
    "  with Opti Gods tabbed out for part or all of the 10 s (1 report): frames made per second middle 180, waits for the Xbox per 10 s middle 30"]);
  // A line that is not text (damaged saved log) makes the summary fail loudly; the log builder catches that and still saves the log.
  assert.throws(() => summarizeGta6Log([undefined as unknown as string], 0));
});

test("the summary keeps game frames, Opti Gods frames and video frames apart", () => {
  const withNew = (t: string, fresh: number) => `${line(t, 16, 17, 10, 50, 600, 240, 236)}, ${fresh} new (2 right after another), ${600 - fresh} repeated, cadence x`;
  const out = summarizeGta6Log([withNew("0:10", 298), withNew("0:20", 301), withNew("0:30", 305)], 0).join("\n");
  assert.match(out, /new game frames from the Xbox per second \(the game's own frame rate, before frame generation\): lowest 30, middle 30, highest 31/);
  assert.match(out, /frames made per second: lowest 236, middle 236, highest 236/);
  assert.match(out, /frames shown per second \(FPS counter\): lowest 240, middle 240, highest 240/);
  assert.match(out, /video frames from the Xbox per 10 s \(repeats included\): lowest 600, middle 600, highest 600/);
  // Lines from before the "new" count was read still give a summary, without the game-frames line.
  assert.doesNotMatch(summarizeGta6Log([line("0:10", 16, 17, 10, 50, 600, 240, 236)], 0).join("\n"), /new game frames/);
});

console.log("What each frame-rate number is called");
test("console frames, Opti Gods frames and screen frames never share a label", () => {
  const labels = [sourceLabel("Xbox"), sourceLabel("PlayStation"), MADE_LABEL, SCREEN_LABEL, LOW_LABEL];
  assert.deepEqual(labels, ["From Xbox", "From PlayStation", "Made with Framegen", "Reached the screen", "1% low"]);
  assert.equal(new Set(labels).size, labels.length);
});
test("the Opti Gods number is never described as frames the game rendered", () => {
  for (const tip of [madeTip(false), madeTip(true), headlineTip(true, "Xbox"), headlineTip(true, "PlayStation")]) assert.match(tip, /generated ones/);
  assert.match(madeTip(false), /not frames the game rendered/);
  assert.match(madeTip(true), /not frames the game rendered/);
  assert.match(madeTip(true), /sends to Windows/);
  assert.match(madeTip(true), /at most its refresh rate: see Reached the screen/);
  assert.equal(madeTip(false, "Uncapped is picked"), "Uncapped is picked");
  assert.match(headlineTip(true, "Xbox"), /"From Xbox" line/);
  assert.match(headlineTip(true, "PlayStation"), /"From PlayStation" line/);
  assert.match(headlineTip(false, "Xbox"), /no frames are added/);
});
test("console frames: the game's own frame rate on Xbox, the captured chiaki-ng window on PlayStation", () => {
  assert.match(sourceTip("Xbox"), /New game frames arriving from your Xbox each second, before Opti Gods frame generation/);
  assert.match(sourceTip("Xbox"), /game's own frame rate/);
  assert.doesNotMatch(sourceTip("Xbox"), /chiaki/);
  assert.match(sourceTip("PlayStation"), /window of the separate chiaki-ng player/);
  assert.match(sourceTip("PlayStation"), /Measured on this PC, not on the PlayStation/);
  assert.match(delayTip("Xbox"), /Does not include the game, the Xbox, the network or your screen\.$/);
  assert.match(delayTip("PlayStation"), /the PlayStation, the chiaki-ng player and the capture of its window, the network or your screen\.$/);
});
test("screen frames come only from Screen check; 1% low says when generated frames are in it", () => {
  assert.equal(screenValue(null), "press Screen check");
  assert.equal(screenValue({ shown: 165, tearing: false }), "165/s (no tearing)");
  assert.equal(screenValue({ shown: 238, tearing: true }), "238/s (tearing on)");
  assert.match(SCREEN_TIP, /Intel PresentMon/);
  assert.match(lowTip(true), /Generated frames are included, so this is not the console's own 1% low/);
  assert.doesNotMatch(lowTip(false), /[Gg]enerated/);
});
test("PlayStation is described as the separate chiaki-ng player, captured, not as an Opti Gods stream", () => {
  assert.match(PS_PLAYER_NOTE, /^PlayStation streaming is not built into Opti Gods\./);
  assert.match(PS_PLAYER_NOTE, /chiaki-ng, a separate free open-source Remote Play player that is not made or supported by Sony or by Opti Gods/);
  assert.match(PS_PLAYER_NOTE, /shows a capture of its window/);
  assert.match(PS_PLAYER_NOTE, /The capture adds some delay/);
  assert.match(PS_PICKER_NOTE, /separate chiaki-ng player, captured/);
  assert.equal(PS_SETUP_PLAYER, "chiaki-ng window captured by Opti Gods (PlayStation)");
});
test("the log legend says what made, shown and sent count, and what a PlayStation session is", () => {
  const legend = GTA6_TABLE_LEGEND.join(" ");
  assert.match(legend, /made = frames Opti Gods made per second \(the console's frames plus generated ones\)/);
  assert.match(legend, /shown = the FPS counter: in Capped, new pictures per second at page draws/);
  assert.match(legend, /"screen check" lines hold what really reached it/);
  assert.match(legend, /sent = video frames from the Xbox in the 10 s, repeats included/);
  assert.match(legend, /the game's own frame rate is the "new" count in the frames line/);
  assert.match(legend, /PlayStation sessions: the picture is a capture of the separate chiaki-ng player's window/);
});
test("the panel, the counter over the picture and the setup screen take their words from the label file", () => {
  const read = (...parts: string[]) => readFileSync(join(process.cwd(), "client", "src", ...parts), "utf8");
  const panel = read("components", "gta6-stats-panel.tsx"), player = read("components", "gta6-xhome-player.tsx"), setup = read("components", "gta6-playstation.tsx"), page = read("pages", "gta6.tsx");
  for (const [name, src] of [["panel", panel], ["player", player]] as const) {
    assert.equal(/From Xbox|From \$\{source\}/.test(src), false, `${name}: the console label is written out`);
    assert.match(src, /sourceLabel\(/, name);
    assert.match(src, /MADE_LABEL/, name);
  }
  const panels = page.match(/<Gta6StatsPanel [^>]*>/g) ?? [];
  assert.ok(panels.length >= 2);
  for (const tag of panels) assert.ok(tag.includes('source={platform === "playstation" ? "PlayStation" : "Xbox"}'), `a panel is not told which console it shows: ${tag}`);
  assert.match(setup, /\{PS_PLAYER_NOTE\}/);
  assert.match(page, /note: PS_PICKER_NOTE/);
  assert.equal(/streaming is not built yet|setup screen only|Opti Gods \(PlayStation\)/.test(setup + page), false, "old wording that hides the separate player");
});

console.log("Whole-session log: table, setups, marks, kept lines, restart carry");
const T0 = Date.parse("2026-12-17T05:00:00.000Z");
const clock = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
interface BlockOptions { waits?: number; made?: number; tail?: string; rtc?: [number, number, number]; v1?: boolean }
/** The lines of one 10-second report, in the order the player writes them (texts copied from leaq's log of 2026-12-17). */
const block = (sec: number, o: BlockOptions = {}): string[] => {
  const p = `[+${clock(sec)}] own player: `, rtc = o.rtc ?? [29, 0, 669];
  return [
    `${p}fades last 10 s: 9 frame pairs blended`,
    o.v1 ? `${p}frames last 10 s: engine v1, Xbox sent 600, shown 60 FPS (made 60/s), 300 new` : line(clock(sec), 16, 22.6, o.waits ?? 15, 104.9, 588, 240, o.made ?? 227, o.tail ?? ""),
    `${p}controller: none seen on this PC (a PC controller shows up after its first button press)`,
    `${p}pacing check: frame arrival late p50 4.0 p95 22.3 max 24.1 ms, late + uneven game frames p50 4.3 p95 22.3 ms, rtp steps 586 (586 not 1500, last 1530), clock worker 281 ticks/s, late avg 0.05 ms max 0.2, made-frame gaps p50 4.2 p95 4.5 max 321.3 ms, 13 longer than 10.4 ms (2.5 steps)`,
    `${p}motion evenness (what the page draws put on the canvas): 574 page draws (57/s, gap p50 17.6 p95 18.4 ms), same picture again 5%, speed of the picture (1.00 = even) p5 0.49 p50 0.96 p95 1.21, 8% of draws off by more than half, 0 stepped back`,
    `${p}longest gaps last 10 s (time = how long after the previous 10 s lines it began): video frames arriving 329.6 ms at 4.6 s (Xbox picture clock moved 17 ms across it, 8 frames in the next 100 ms), new game frames 330.5 ms at 4.6 s, frames made 321.3 ms at 4.7 s, frame clock on the page 20.1 ms at 5.1 s, page draws 19.3 ms at 6.1 s, slowest frame upload 0.4 ms`,
    `${p}timing last 10 s: page draws 58/s (0 late for the screen), frame work avg 0.7 ms max 14.4, Xbox frame check avg - ms max 0.0 (0x on the page's thread), off the page's thread 135x avg 4.3 ms max 14.7, upload avg 0.1 ms, graphics card per made frame 1.3 ms, output 1920x1080`,
    `${p}rtc: received 73222 decoded 73189 dropped ${rtc[0]} lost ${rtc[1]} nack ${rtc[2]} pli 4 key 45 freezes 9 decode 110.8 s, jitter 5 ms, held in WebRTC 5.3 ms per frame in the last 10 s (avg 4 ms since start, asked to hold 0 ms)`,
    `${p}delay parts: Opti Gods about 60 ms (estimate); measured: round trip 4 ms, decode 1.5 ms per frame since start`,
  ];
};
const feed = (store: Gta6LogStore, sec: number, lines: string[], kind: "action" | "error" = "action") => { let reports = 0; for (const action of lines) if (store.push({ time: new Date(T0 + sec * 1000).toISOString(), kind, action }, T0 + sec * 1000)) reports++; return reports; };
const COLUMNS = GTA6_TABLE_HEAD.trim().split(/\s+/).slice(0, -1);
/** A table row as { column: value }, with everything after the last column as "notes". */
const rowOf = (row: string): Record<string, string> => { const t = row.trim().split(/\s+/); return { ...Object.fromEntries(COLUMNS.map((c, i) => [c, t[i]])), notes: t.slice(COLUMNS.length).join(" ") }; };
const START_UP = ["settings at start: multiplier 8x (8), presets 15, jitter buffer 16 ms, blur 0.15, sharpen 1 (file and app storage match)", "own player: layer on ANGLE (NVIDIA, NVIDIA GeForce RTX 5060); motion tracking available",
  "own player: controller on this PC: no dead zone added, changes sent to the Xbox at once", "screen from Windows: DISPLAY1 165 Hz now (max 165 Hz); using 165 Hz"];

test("which lines are repeating reports (their numbers go in the table) and which are kept", () => {
  for (const l of block(70)) assert.equal(isRoutineLine(l), true, l);
  for (const l of ["[+01:10] own player: gap check: no video frame for 59 ms", "own player: uncapped check: page draws 58/s", "[+01:10] own player: controller on this PC (Xbox Wireless Controller): read 250/s, new readings from Windows 120/s",
    "[+01:10] own player: controller on this PC: not read in the last 10 s", "[+01:10] long tasks last 10 s: 2 (the page was blocked for more than 50 ms; longest 81 ms)"]) assert.equal(isRoutineLine(l), true, l);
  for (const l of [...START_UP, "[+01:10] own player: freeze: no video for 330 ms; Xbox picture clock moved 17 ms", "[+01:10] MARK 1: stutter or gap (marked with F8)", "[+01:10] setup S2: changed: pacing buffer 10 ms (was: pacing buffer 16 ms)",
    "download error log", "[+01:10] own player: controller attached (Xbox Wireless Controller)", "[+01:10] own player: picture size: made at 964x542", "[+01:10] own player: stats line with frame-time graph shown (Ctrl+Shift+F)"]) assert.equal(isRoutineLine(l), false, l);
});
test("one 10-second report = one table row holding the numbers of its lines", () => {
  const store = new Gta6LogStore();
  assert.equal(feed(store, 70, block(70)), 1);
  const rows = store.history.all();
  assert.equal(rows.length, 1);
  assert.deepEqual(rowOf(rows[0]), { clock: "05:01:10", time: "01:10", setup: "S0", made: "227", shown: "240", sent: "588", delay: "55", buf: "22.6", waits: "15", "wait-ms": "300", longest: "104.9", away: "0", q: "man", cuts: "0", "bad%": "1", mot: "12",
    late95: "22.3", "arr-gap": "329.6", "made-gap": "321.3", slow: "13", "draw-gap": "19.3", work: "14.4", gpu: "1.3", gaps: "0", drop: "29", lost: "0", nack: "669", jit: "5", held: "5.3", rtt: "4", even: "0.49-1.21", "off%": "8", notes: "" });
  // A report whose other lines are missing still gets its row; what is not there shows as "-".
  const bare = new Gta6LogStore();
  feed(bare, 70, [block(70)[1]]);
  const b = rowOf(bare.history.all()[0]);
  assert.deepEqual([b.made, b.waits, b.mot, b.late95, b.gpu, b.drop, b.jit, b.held, b.rtt, b.even, b["off%"]], ["227", "15", "12", "-", "-", "-", "-", "-", "-", "-", "-"]);
  const legacy = new Gta6LogStore();
  feed(legacy, 70, block(70, { v1: true }));
  const v = rowOf(legacy.history.all()[0]);
  assert.deepEqual([v.made, v.shown, v.q, v.waits, v.buf, v.mot, v.gpu], ["60", "60", "v1", "-", "-", "-", "1.3"]);
});
test("what is logged between two reports lands on the next report's row; WebRTC counters become changes", () => {
  const store = new Gta6LogStore();
  feed(store, 70, block(70));
  feed(store, 73, ["[+01:13] own player: gap check: no video frame for 59 ms, starting 2.2 s after the last 10 s lines.", "[+01:13] own player: freeze: no video for 330 ms; Xbox picture clock moved 17 ms across it",
    "[+01:14] own player: stuck stream: no new picture, asking the Xbox for a fresh one", "[+01:15] own player: gap check: no video frame for 66 ms", "[+01:16] own player: freeze: this PC paused the picture for 300 ms"]);
  feed(store, 76, [store.markText("smear or ghosting", "F9", T0 + 76_000)]);
  feed(store, 77, ["save error log"], "error");
  feed(store, 80, [...block(80, { rtc: [41, 2, 675], tail: ", tabbed out 6.7 s of these 10 s" }), "[+01:20] long tasks last 10 s: 2 (the page was blocked for more than 50 ms; longest 81 ms, 4.1 s after the previous 10 s lines)"]);
  const row = rowOf(store.history.all()[1]);
  assert.equal(row.gaps, "2"); assert.equal(row.away, "6.7");
  assert.deepEqual([row.drop, row.lost, row.nack], ["+12", "+2", "+6"]);
  assert.equal(row.notes, "no video 330 ms; stuck stream; PC paused 300 ms; MARK 1: smear or ghosting; ERROR save error log; long tasks 2, longest 81 ms");
  assert.equal(rowOf(store.history.all()[0]).notes, "");
  const text = summarizeGta6History(store.history.all()).join("\n");
  assert.match(text, /S0: 1 report, clock 05:01:10 to 05:01:10 UTC \(stream time 01:10 to 01:10\): frames made per second middle 227 \(lowest 227, highest 227\); FPS counter middle 240; waits for the Xbox per 10 s middle 15 \(lowest 15, highest 15\); longest single wait 104\.9 ms; pacing buffer in use middle 22\.6 ms; delay middle 55 ms/);
  assert.match(text, /not in these numbers: 1 report with Opti Gods tabbed out, 0 from legacy frame gen v1/);
  assert.match(text, /in the table's notes: marks 1, freezes with no video 1, freezes where this PC paused the picture 1, stuck streams 1, connection dropouts 0, 10-second reports with a long task 1, errors 1/);
  // What happened after the last report is still in the file.
  feed(store, 83, ["[+01:23] own player: gap check: no video frame for 70 ms"]);
  assert.match(store.build(["head"]), /\(since the last report, not in a row yet: 1 gap check line\)/);
});
test("setups: numbered, a change says what changed, no change gives no line, the table names the setup of every report", () => {
  const store = new Gta6LogStore(), parts = (buffer: number, fullscreen: string) => ["mode Uncapped (screen sync off)", "multiplier 8x", `pacing buffer ${buffer} ms`, `fullscreen ${fullscreen}`];
  feed(store, 60, block(60));
  const first = store.setupText(parts(16, "off"), { mult: 8, jitterMs: 16, hud: true, hudZones: undefined }, "05:01:05");
  assert.equal(first, 'setup S1: first setup of this session (in full under "Setups used" in the downloaded log)');
  feed(store, 65, [first!]); feed(store, 70, block(70));
  assert.equal(store.setupText(parts(16, "off"), { mult: 8, jitterMs: 16, hud: true }, "05:01:12"), null);
  const second = store.setupText(parts(10, "on"), { mult: 8, jitterMs: 10, hud: true }, "05:01:15");
  assert.equal(second, 'setup S2: changed: pacing buffer 10 ms (was: pacing buffer 16 ms); fullscreen on (was: fullscreen off) | saved values changed from S1: {"jitterMs":10}');
  const third = store.setupText(parts(10, "on"), { mult: 8, jitterMs: 10, hud: false }, "05:01:16");
  assert.equal(third, 'setup S3: changed: only saved values that are not shown in words | saved values changed from S2: {"hud":false}');
  feed(store, 76, [second!, third!]); feed(store, 80, block(80));
  assert.deepEqual(store.history.all().map(r => rowOf(r).setup), ["S0", "S1", "S3"]);
  assert.equal(rowOf(store.history.all()[2]).notes, "changed to S2; changed to S3");
  const out = store.build(["head"]);
  assert.ok(out.includes('S1 from 05:01:05: mode Uncapped (screen sync off); multiplier 8x; pacing buffer 16 ms; fullscreen off | saved values: {"mult":8,"jitterMs":16,"hud":true}'), out.slice(0, 3000));
  assert.ok(out.includes('S2 from 05:01:15: mode Uncapped (screen sync off); multiplier 8x; pacing buffer 10 ms; fullscreen on | saved values changed from S1: {"jitterMs":10}'));
  assert.match(out, /S1: 1 report, .*\n  S3: 1 report, /);
});
test("a mark keeps the full 10-second lines from 15 s before it to 12 s after it, after they roll off the detailed lines", () => {
  const store = new Gta6LogStore();
  feed(store, 0, START_UP);
  for (let sec = 10; sec <= 100; sec += 10) feed(store, sec, block(sec));
  const mark = store.markText("stutter or gap", "F8", T0 + 105_000);
  assert.equal(mark, "MARK 1: stutter or gap (marked with F8), 5.0 s after the last 10 s lines");
  feed(store, 105, [`[+01:45] ${mark}`]);
  for (let sec = 110; sec <= 900; sec += 10) feed(store, sec, block(sec));
  assert.equal(store.entries.length, DETAIL_MAX);
  const out = store.build(["head"]), kept = out.slice(out.indexOf("==== Lines kept from before the detailed lines"), out.indexOf("Summary of the detailed lines below"));
  for (const t of ["01:30", "01:40", "01:50"]) for (const what of ["frames last 10 s", "pacing check", "longest gaps last 10 s", "timing last 10 s", "rtc:", "delay parts:"]) assert.ok(kept.includes(`[+${t}] own player: ${what}`), `${t} ${what}`);
  for (const t of ["01:20", "02:00"]) assert.equal(kept.includes(`[+${t}] own player: frames last 10 s`), false, t);
  assert.ok(kept.includes("[+01:45] MARK 1: stutter or gap (marked with F8)"));
  for (const l of START_UP) assert.ok(kept.includes(l), l);
  assert.equal(rowOf(store.history.all()[10]).notes, "MARK 1: stutter or gap");
  // The lines are in time order, each once.
  const times = kept.split("\n").filter(l => l.startsWith("[20")).map(l => l.slice(1, 25));
  assert.deepEqual(times, [...times].sort());
  assert.equal(new Set(kept.split("\n").filter(l => l.startsWith("[20"))).size, times.length);
});
test("many marks: every mark keeps its own line and its table note; the newest ones keep the full lines around them", () => {
  const store = new Gta6LogStore();
  for (let sec = 10; sec <= 1800; sec += 10) {
    feed(store, sec, block(sec));
    // 14 marks: 01:05, 02:05 ... 14:05.
    if (sec % 60 === 0 && sec <= 840) feed(store, sec + 5, [`[+${clock(sec + 5)}] ${store.markText("stutter or gap", "F8", T0 + (sec + 5) * 1000)}`]);
  }
  assert.equal(store.pinned.length, 330);
  const out = store.build(["head"]), kept = out.slice(out.indexOf("==== Lines kept from before the detailed lines"), out.indexOf("Summary of the detailed lines below"));
  for (let n = 1; n <= 14; n++) assert.ok(kept.includes(`MARK ${n}: stutter or gap (marked with F8)`), `mark ${n}`);
  assert.ok(out.includes("in the table's notes: marks 14,"), out.slice(0, 2500));
  for (const t of ["13:50", "14:00", "14:10", "03:00", "03:10"]) assert.ok(kept.includes(`[+${t}] own player: frames last 10 s`), t);
  assert.equal(kept.includes("[+01:00] own player: frames last 10 s"), false, "the oldest mark's lines gave way");
  assert.ok(out.length < 345_000, `file is ${out.length} characters`);
});
test("a 40-minute session: every report is in the table, start-up lines are kept, the file stays small enough to send", () => {
  const store = new Gta6LogStore();
  feed(store, 0, START_UP);
  feed(store, 1, [store.setupText(["mode Uncapped (screen sync off)", "multiplier 8x"], { mult: 8 }, "05:00:01")!]);
  let reports = 0;
  for (let sec = 10; sec <= 2400; sec += 10) {
    reports += feed(store, sec, block(sec, { waits: 10 + (sec / 10) % 7, rtc: [29, 0, 669 + sec / 10] }));
    feed(store, sec + 3, [`[+${clock(sec + 3)}] own player: gap check: no video frame for 59 ms, starting 3.0 s after the last 10 s lines. ${"x".repeat(600)}`, `[+${clock(sec + 5)}] own player: uncapped check: page draws 58/s, frames made 232/s`]);
    if (sec % 300 === 0) feed(store, sec + 6, [`[+${clock(sec + 6)}] own player: freeze: no video for 330 ms; Xbox picture clock moved 17 ms across it`]);
  }
  assert.equal(reports, 240);
  const rows = store.history.all();
  assert.equal(rows.length, 240);
  assert.deepEqual([rowOf(rows[0]).time, rowOf(rows[239]).time, rowOf(rows[239]).nack, rowOf(rows[1]).gaps], ["00:10", "40:00", "+1", "1"]);
  const out = store.build(["head"]);
  assert.match(out.slice(0, 4000), /S1: 240 reports, clock 05:00:10 to 05:40:00 UTC \(stream time 00:10 to 40:00\): frames made per second middle 227 .*waits for the Xbox per 10 s middle 13 \(lowest 10, highest 16\)/);
  // 8 freezes were logged; the last one came after the last report, so it has no row yet and the file says so.
  assert.ok(out.includes("freezes with no video 7,"), out.slice(0, 2500));
  assert.ok(out.includes("(since the last report, not in a row yet: no video 330 ms; 1 gap check line)"));
  for (const l of START_UP) assert.ok(out.includes(l), l);
  assert.ok(out.includes("[+05:06] own player: freeze: no video for 330 ms"), "the first freeze is kept");
  assert.ok(out.includes("==== Detailed lines: everything that was logged, the most recent 600 lines ===="));
  assert.ok(out.length < 345_000, `file is ${out.length} characters`);
  // 100 minutes = 600 reports: the table keeps 540 finished rows plus the report in progress, and says how many it left out.
  for (let sec = 2410; sec <= 6000; sec += 10) feed(store, sec, block(sec));
  assert.equal(store.history.all().length, 541);
  assert.equal(store.history.all().length + store.history.dropped, 600);
  const long = store.build(["head"]);
  assert.ok(long.includes("==== Whole-session table: one row per 10-second report, oldest first (59 older rows left out) ===="), long.slice(0, 2500));
  assert.ok(long.length < 345_000, `file is ${long.length} characters`);
});
test("very long lines: the oldest detailed lines are left out, never fewer than 300, and the file says so", () => {
  const store = new Gta6LogStore();
  for (let sec = 10; sec <= 700; sec += 10) feed(store, sec, block(sec).map(l => `${l} ${"y".repeat(900)}`));
  const out = store.build(["head"]), m = /==== Detailed lines: everything that was logged, the most recent (\d+) lines \((\d+) older ones left out to keep this file small enough to send; their numbers are in the table above\) ====/.exec(out);
  assert.ok(m, out.slice(0, 200));
  assert.equal(Number(m![1]) + Number(m![2]), DETAIL_MAX);
  assert.ok(Number(m![1]) >= 300, m![1]);
  assert.match(out, /reports used: /);
  assert.ok(out.includes("==== Whole-session table: one row per 10-second report, oldest first ===="), "70 rows: none left out");
  // 100 minutes of such lines: the oldest table rows give way too, never fewer than 30 minutes of them, and the
  // numbers by setup still come from every row.
  const long = new Gta6LogStore();
  for (let sec = 10; sec <= 6000; sec += 10) feed(long, sec, block(sec).map(l => `${l} ${"y".repeat(900)}`));
  const text = long.build(["head"]);
  assert.ok(text.includes("oldest first (420 older rows left out, 361 of them to keep this file small enough to send; the numbers by setup above still include those) ===="), text.slice(0, 3000));
  assert.ok(text.includes("  S0: 541 reports, "), text.slice(0, 1500));
  assert.equal(text.split("\n").filter(l => /^\d\d:\d\d:\d\d /.test(l)).length, 180);
  assert.ok(text.includes("the most recent 300 lines (300 older ones left out"));
});
test("a new repeating line the list does not know cannot push out the start-up lines", () => {
  const store = new Gta6LogStore();
  feed(store, 0, START_UP);
  for (let i = 0; i < 1500; i++) feed(store, 1 + i, [`[+${clock(1 + i)}] own player: brand new counter ${i}: value ${i * 3}`]);
  assert.ok(store.kept.length <= START_UP.length + 40, String(store.kept.length));
  assert.ok(store.keptDropped > 800);
  for (const l of START_UP) assert.ok(store.kept.some(e => e.action === l), l);
  // "picture size" is written again every 2 minutes: kept once while it does not change.
  const sizes = new Gta6LogStore();
  for (let i = 0; i < 700; i++) feed(sizes, i, [`own player: picture size: made at ${i < 400 ? 964 : 1920}x542, shown at 964x542 screen pixels`]);
  assert.equal(sizes.kept.length, 1);
  for (let i = 700; i < 1400; i++) feed(sizes, i, ["own player: something else"]);
  assert.deepEqual(sizes.kept.filter(e => e.action.includes("picture size")).map(e => /made at (\d+)/.exec(e.action)![1]), ["964", "1920"]);
});
test("restart carry and the copy of the last session: the table, setups and numbering survive; a damaged copy never stops the log", () => {
  const store = new Gta6LogStore();
  feed(store, 0, START_UP);
  feed(store, 1, [store.setupText(["multiplier 8x"], { mult: 8 }, "05:00:01")!]);
  for (let sec = 10; sec <= 900; sec += 10) feed(store, sec, block(sec));
  feed(store, 905, [store.markText("stutter or gap", "the button", T0 + 905_000)]);
  const copy = new Gta6LogStore();
  copy.load(JSON.parse(JSON.stringify(store.dump())));
  assert.deepEqual(copy.history.all(), store.history.all());
  assert.deepEqual(copy.entries, JSON.parse(JSON.stringify(store.entries)));
  assert.deepEqual(copy.kept.map(e => e.action), store.kept.map(e => e.action));
  feed(copy, 930, ["---- Opti Gods restarted (into Uncapped mode), 2.1 s after the restart was asked; everything above is from before the restart ----"]);
  assert.equal(copy.setupText(["multiplier 8x"], { mult: 8 }, "05:15:31"), 'setup S2: first setup after the restart (in full under "Setups used" in the downloaded log)');
  assert.match(copy.markText("smear or ghosting", "F9", T0 + 940_000), /^MARK 2: smear or ghosting \(marked with F9\)$/);
  feed(copy, 950, block(10));
  const rows = copy.history.all();
  assert.match(rows[rows.length - 2], /^---- Opti Gods restarted \(into Uncapped mode\)/);
  assert.equal(rowOf(rows[rows.length - 1]).setup, "S2");
  assert.equal(rowOf(rows[rows.length - 1]).nack, "669", "WebRTC counters start again after a restart: the total, not a change");
  // The small copy saved while streaming, added to the next download as the previous session.
  const small = JSON.parse(JSON.stringify(store.dump(45, 40, false, 6, 180)));
  assert.ok(JSON.stringify(small).length < 70_000, String(JSON.stringify(small).length));
  assert.equal(small.entries.length, 45); assert.equal(small.rows.length, 90);
  const next = new Gta6LogStore();
  feed(next, 5000, ["own player: connecting"]);
  const out = next.build(["head"], { label: "app 5.2.204, last saved 2026-12-17T05:15:00.000Z, still streaming then", dump: small });
  assert.match(out, /==== Previous session \(app 5\.2\.204, last saved 2026-12-17T05:15:00\.000Z, still streaming then\)\. It ended with lines that were never downloaded/);
  assert.ok(out.indexOf("==== Previous session") > out.indexOf("own player: connecting"), "the previous session is at the end");
  assert.match(out.slice(out.indexOf("==== Previous session")), /S1: 90 reports, .*\n[\s\S]*MARK 1: stutter or gap \(marked with the button\)[\s\S]*==== End of the previous session ====$/);
  // Damaged copies: nothing throws, what can be read is used.
  const damaged = new Gta6LogStore();
  damaged.load({ entries: "x", rows: [1, "ok row"], kept: [null, { time: "t", kind: "action", action: "kept line" }], setups: null, setupN: "3", markN: -2 } as never);
  assert.deepEqual([damaged.entries.length, damaged.history.all(), damaged.kept.length, damaged.setupN, damaged.markN], [0, ["ok row"], 1, 0, 0]);
  damaged.push({ time: "not a time", kind: "action", action: undefined as never });
  damaged.push({ time: new Date(T0).toISOString(), kind: "action", action: "after the damaged line" });
  damaged.entries.push({ time: "t2", action: "line without a kind" } as never);
  const built = damaged.build(["head"], { label: "damaged", dump: { rows: null } as never });
  assert.match(built, /Session summary: could not be worked out/);
  assert.match(built, /Previous session: could not be worked out/);
  assert.match(built, /ACTION after the damaged line$/m);
  assert.match(built, /^\[t2\] UNDEFINED line without a kind$/m);
  // A saved line without its kind is not loaded.
  const noKind = new Gta6LogStore();
  noKind.load({ entries: [{ time: "t", action: "a" } as never, { time: "t", kind: "error", action: "b" }] });
  assert.deepEqual(noKind.entries.map(e => e.action), ["b"]);
});

const logDir = process.argv[2];
if (logDir && existsSync(logDir)) {
  const files = readdirSync(logDir).filter(f => /^optigods-gta6-log-.*\.txt$/.test(f)).sort();
  console.log(`Real logs in ${logDir} (${files.length} files)`);
  for (const f of files) {
    const text = readFileSync(join(logDir, f), "utf8");
    // Body lines are "[time] KIND action"; the first line of an entry starts with "[20".
    const entries = text.split("\n").filter(l => /^\[20\d\d-/.test(l)).map(l => ({ kind: l.slice(l.indexOf("] ") + 2).split(" ")[0], action: l.slice(l.indexOf("] ") + 2).replace(/^\S+ /, "") }));
    // Only the 10-second line as it is written today (older versions wrote it without the waits).
    const v2 = entries.filter(e => e.action.includes("frames last 10 s: engine v2") && /jitter buffer [\d.]+ ms \(using [\d.]+\), waited for the Xbox \d+x \(\d+ ms in total, longest/.test(e.action) && /Xbox sent \d+, shown \d+ FPS \(made \d+\/s\)/.test(e.action));
    if (v2.length < 5) continue;
    let detail = "";
    test(`${f}: summary matches a separate count`, () => {
      const out = summarizeGta6Log(entries.map(e => e.action), entries.filter(e => e.kind === "ERROR").length);
      const used = v2.filter(e => !e.action.includes(", tabbed out ")), awayN = v2.length - used.length;
      const waits = used.map(e => Number(/waited for the Xbox (\d+)x/.exec(e.action)![1])).sort((a, b) => a - b);
      const made = used.map(e => Number(/\(made (\d+)\/s\)/.exec(e.action)![1])).sort((a, b) => a - b);
      const text2 = out.join("\n");
      if (awayN) assert.ok(text2.includes(`tabbed out for part or all of the 10 s (${awayN} report${awayN === 1 ? "" : "s"}`), text2); else assert.equal(text2.includes("tabbed out"), false, text2);
      if (!used.length) { assert.match(text2, /no frame generation v2 reports/); return; }
      assert.match(text2, new RegExp(`reports used: ${used.length} with Opti Gods in focus`));
      assert.ok(text2.includes(`waits for the Xbox per 10 s: lowest ${waits[0]}, middle ${waits[waits.length >> 1]}, highest ${waits[waits.length - 1]} `), text2);
      assert.ok(text2.includes(`frames made per second: lowest ${made[0]}, middle ${made[made.length >> 1]}, highest ${made[made.length - 1]}`), text2);
      detail = `        presets ${/"presets":(\d+)/.exec(text)?.[1] ?? "?"}, mult ${/"mult":(\d+)/.exec(text)?.[1] ?? "?"}, v2 reports ${v2.length}, used ${used.length}\n        ${out.slice(1).join("\n        ")}`;
    });
    if (detail && process.argv.includes("--show")) console.log(detail);
    test(`${f}: whole-session table and file from the same lines`, () => {
      const timed: Gta6LogEntry[] = [];
      for (const l of text.split("\n")) { const m = /^\[(20\d\d-[^\]]+)\] (ACTION|ERROR) (.*)$/.exec(l); if (m) timed.push({ time: m[1], kind: m[2] === "ERROR" ? "error" : "action", action: m[3] }); }
      const store = new Gta6LogStore();
      let reports = 0;
      for (const e of timed) if (store.push({ ...e }, Date.parse(e.time))) reports++;
      const frames = timed.filter(e => e.kind === "action" && /^(\[\+\d+:\d\d\] )?(own player: )?frames last /.test(e.action));
      assert.equal(reports, frames.length);
      const rows = store.history.all().filter(r => !r.startsWith("---- "));
      assert.equal(rows.length, frames.length);
      // Each row against its own frames line, read here with separate patterns.
      rows.forEach((r, i) => {
        const a = frames[i].action, row = rowOf(r), made = /\(made (\d+)\/s\)/.exec(a), waits = /waited for the Xbox (\d+)x/.exec(a), away = /tabbed out ([\d.]+) s of these 10 s/.exec(a);
        assert.equal(row.made, made ? made[1] : "-", a); assert.equal(row.away, away ? away[1] : "0", a);
        if (a.includes("engine v2")) assert.equal(row.waits, waits ? waits[1] : "-", a); else assert.equal(row.q, "v1", a);
      });
      const used = v2.filter(e => !e.action.includes(", tabbed out ")), waits = used.map(e => Number(/waited for the Xbox (\d+)x/.exec(e.action)![1])).sort((a, b) => a - b);
      const whole = summarizeGta6History(store.history.all()).join("\n");
      if (used.length) assert.ok(whole.includes(`S0: ${used.length} report${used.length === 1 ? "" : "s"}, `) && whole.includes(`waits for the Xbox per 10 s middle ${waits[waits.length >> 1]} (lowest ${waits[0]}, highest ${waits[waits.length - 1]})`), whole);
      const out = store.build(["head"]);
      // Non-routine facts are in the earlier section; routine lines older than DETAIL_MAX are intentionally summarized.
      const sourceLines = text.split("\n").filter(x => /^\[20\d\d-/.test(x));
      sourceLines.forEach((l, i) => {
        if (out.includes(l)) return;
        assert.ok(i < Math.max(0, timed.length - DETAIL_MAX) && isRoutineLine(timed[i]?.action ?? ""),
          `line missing outside the intentionally trimmed routine details: ${l.slice(0, 160)}`);
      });
      assert.ok(out.length < text.length + 30_000, `file ${out.length} characters, the log it came from ${text.length}`);
    });
  }
}

// OGSS (realism filter button): offered on NVIDIA RTX 30-series cards and newer only (leaq, 2026-12-31).
test("OGSS is offered on NVIDIA RTX 30-series cards and newer, and on nothing else", () => {
  const cases: [string, boolean][] = [
    ["NVIDIA GeForce RTX 5070", true], ["NVIDIA GeForce RTX 4090", true], ["NVIDIA GeForce RTX 3060 Ti", true], ["NVIDIA GeForce RTX 4060 Laptop GPU", true],
    ["ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 (0x00002F04) Direct3D11 vs_5_0 ps_5_0, D3D11)", true],
    ["NVIDIA GeForce RTX 2080 Ti", false], ["NVIDIA GeForce GTX 1650 SUPER", false], ["NVIDIA GeForce GTX 1080", false],
    ["GeForce RTX 5070", true], ["RTX 4070 SUPER", true], ["NVIDIA Quadro RTX 4000", false], ["NVIDIA RTX A4000", false],
    ["AMD Radeon RX 7900 XT", false], ["AMD Radeon RX 6700 XT", false], ["Intel(R) Arc(TM) A770 Graphics", false], ["Intel(R) UHD Graphics 770", false], ["", false],
  ];
  for (const [name, ok] of cases) assert.equal(ogssAllowedOn(name), ok, name || "(no card)");
  assert.equal(nvidiaRtxSeries("NVIDIA GeForce RTX 5070"), 50);
  assert.equal(nvidiaRtxSeries("NVIDIA GeForce RTX 3090"), 30);
  assert.equal(nvidiaRtxSeries("NVIDIA GeForce GTX 1650 SUPER"), null);
});

console.log(`\n${passed} passed, ${failed.length} failed`);
if (failed.length) { console.log(`Failed:\n  ${failed.join("\n  ")}`); process.exit(1); }
