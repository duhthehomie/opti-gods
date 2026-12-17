// Tests for the GTA 6 tab's preset rules (5.2.204): the pacing buffer rule, the four hotbar presets, saved presets
// with Copy code / Import, and the session summary at the top of the downloaded log.
// Run: npx tsx scripts/test-gta6-presets.ts [folder with real optigods-gta6-log-*.txt files]
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pacingRule, pacingRuleText, type PacingRule } from "../client/src/lib/gta6-pacing-rule";
import { applySettingsChange, blurButtonChange, lowEndChange, maxFpsChange, pickModeChange, togglePacingPreset, UNCAPPED } from "../client/src/lib/gta6-preset-buttons";
import {
  exportGta6Preset, freeGta6PresetName, GTA6_PRESET_DEFAULTS, importGta6Preset, parseGta6PresetCollection, presetSettingsMatch, presetSnapshot, presetToApply,
} from "../client/src/lib/gta6-presets";
import { summarizeGta6Log } from "../client/src/lib/gta6-log-summary";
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
  for (let presets = 0; presets < 16; presets++) if (presets & 1) for (let saved = 0; saved <= 16; saved++) {
    const now = pacingRule(presets, saved, true), old = before204(presets, saved, true);
    assert.equal(now.floorMs, 16, `floor, presets ${presets}, ${saved} ms`);
    assert.equal(now.floorMs + now.extraMs, old.floorMs + old.extraMs, `highest buffer, presets ${presets}, ${saved} ms`);
    assert.ok(now.extraMs >= 0);
    assert.equal(now.pct, 0.95);
    assert.equal(now.coverGaps, true);
  }
});
test("the numbers for the buttons: all four in Uncapped 16 to 36 ms, Smoothest alone 16 to 46 ms", () => {
  assert.deepEqual(pacingRule(15, 4, true), { floorMs: 16, extraMs: 20, pct: 0.95, coverGaps: true });
  assert.deepEqual(pacingRule(1, 10, true), { floorMs: 16, extraMs: 30, pct: 0.95, coverGaps: true });
  assert.equal(pacingRuleText(pacingRule(15, 4, true)), "16 ms, up to 36 ms, covers 95% of late frames and uneven game frames");
  assert.equal(pacingRuleText(pacingRule(0, 16, true)), "16 ms, up to 28 ms, covers 95% of late frames");
});

console.log("The four preset buttons on leaq's hand-tuned setup");
test("all four on, in every order: nothing he tuned by hand changes", () => {
  for (const order of ORDERS) {
    const s = clicks(TUNED, order);
    assert.equal(s.presets, 15, `order ${order}`);
    for (const k of HAND_TUNED_KEYS) assert.deepEqual(rec(s)[k], rec(TUNED)[k], `${k}, order ${order}`);
    assert.equal(s.mult, UNCAPPED, "Max FPS keeps Uncapped");
    assert.equal(s.blur, 0.15, "his own 15% blur is also Smoothest's");
    assert.equal(s.jitterMs, 4, "saved buffer with Smoothest + Lowest delay");
    assert.equal(s.ownJitterMs, 16, "his 16 ms is remembered");
    assert.deepEqual(pacingRule(s.presets ?? 0, s.jitterMs ?? 6, true), { floorMs: 16, extraMs: 20, pct: 0.95, coverGaps: true });
  }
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
    assert.equal(s.jitterMs, 4, JSON.stringify(p));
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
test("buffer values 10 / 2 / 4 ms and Smoothest's 15% blur; off puts 6 ms and no blur back", () => {
  const sm = click(FRESH, 1);
  assert.deepEqual([sm.presets, sm.jitterMs, sm.blur, sm.ownJitterMs, sm.ownBlur], [1, 10, 0.15, 6, 0]);
  const both = click(sm, 4);
  assert.deepEqual([both.presets, both.jitterMs, both.blur], [5, 4, 0.15]);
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
test("Low-end GPU that was on before 5.2.204: off puts back 35% sharpening and search range 10, only where the old button's value is still there", () => {
  const old: S = { ...FRESH, presets: 8, sharpen: 0.25, leOld: true };
  assert.deepEqual([click(old, 8).sharpen, click(old, 8).presets, click(old, 8).leOld], [0.35, 0, undefined]);
  const manual: S = { ...FRESH, presets: 8, sharpen: 0.25, autoQ: false, searchRange: 7, leOld: true };
  assert.deepEqual([click(manual, 8).sharpen, click(manual, 8).searchRange], [0.35, 10]);
  const retuned: S = { ...FRESH, presets: 8, sharpen: 1, autoQ: false, searchRange: 6, leOld: true };
  assert.deepEqual([click(retuned, 8).sharpen, click(retuned, 8).searchRange], [1, 6]);
});
test("Motion blur button: 25, 50, 75, 100%, then off; with Smoothest on, off goes back to its light 15%", () => {
  let s = FRESH;
  const seen: (number | undefined)[] = [];
  for (let i = 0; i < 5; i++) { s = change(s, blurButtonChange(s)); seen.push(s.blur); }
  assert.deepEqual(seen, [0.25, 0.5, 0.75, 1, 0]);
  let t = click(FRESH, 1);
  for (let i = 0; i < 5; i++) t = change(t, blurButtonChange(t));
  assert.deepEqual([t.blur, t.presets], [0.15, 1]);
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
  assert.match(out, /frames from the Xbox per second: lowest 598, middle 600, highest 601/);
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
  }
}

console.log(`\n${passed} passed, ${failed.length} failed`);
if (failed.length) { console.log(`Failed:\n  ${failed.join("\n  ")}`); process.exit(1); }
