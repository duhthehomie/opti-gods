import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import {
  buildLocalLooks,
  cloneLook,
  DEFAULT_LOOK,
  LOOK_LIBRARY,
  LOOK_MOMENTS,
  LOOK_SLIDER_KEYS,
  lookColorsAtHour,
  patchTimecycleXml,
  sanitizeLook,
  weatherStrength,
  type GraphicsLook,
} from "../shared/graphics-look";

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    process.stdout.write(`  \u2713 ${name}\n`);
  } catch (error) {
    failed++;
    process.stdout.write(`  \u2717 ${name}\n      ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

// A small file in the exact shape FiveM ships: regions of settings with 13 values each.
const row = (values: number[]) => values.map((value) => value.toFixed(4)).join(" ");
const ramp = (from: number, to: number) => Array.from({ length: 13 }, (_, i) => from + ((to - from) * i) / 12);
const flat = (value: number) => new Array(13).fill(value);
function sampleFile(cycle: string): string {
  const settings: Array<[string, number[]]> = [
    ["light_dir_col_r", ramp(0.2, 1)], ["light_dir_col_g", ramp(0.4, 0.9)], ["light_dir_col_b", ramp(1, 0.3)],
    ["light_dir_mult", ramp(0.2, 64)],
    ["postfx_exposure", flat(0)], ["postfx_intensity_bloom", ramp(1, 0.1)], ["postfx_desaturation", flat(1)],
    ["sky_zenith_col_r", flat(0.06)], ["sky_zenith_col_g", flat(0.2188)], ["sky_zenith_col_b", flat(0.3701)],
    ["sky_zenith_col_inten", flat(1)],
    ["sky_azimuth_east_col_r", flat(0.55)], ["sky_azimuth_east_col_g", flat(0.63)], ["sky_azimuth_east_col_b", flat(0.85)],
    ["sky_azimuth_west_col_r", flat(0.53)], ["sky_azimuth_west_col_g", flat(0.7)], ["sky_azimuth_west_col_b", flat(1.05)],
    ["sky_hdr", flat(32)],
    ["sky_sun_col_r", flat(1)], ["sky_sun_col_g", flat(1)], ["sky_sun_col_b", flat(1)],
    ["sky_sun_disc_size", flat(2)], ["sky_stars_iten", flat(2)],
    ["sky_cloud_density_mult", flat(1.6)],
    ["fog_col_r", ramp(0.01, 1)], ["fog_col_g", ramp(0.01, 0.9)], ["fog_col_b", ramp(0.02, 0.8)], ["fog_col_a", flat(1)],
    ["fog_density", ramp(5, 15)],
    ["far_clip", flat(5000)],
  ];
  const region = (name: string) =>
    `\t\t<region name="${name}">\n${settings.map(([key, values]) => `\t\t\t<${key}> ${row(values)} </${key}>`).join("\n")}\n\t\t</region>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<timecycle_keyframe_data version="1.000000">\n\t<cycle name="${cycle}" regions="2">\n${region("GLOBAL")}\n${region("URBAN")}\n\t</cycle>\n</timecycle_keyframe_data>\n`;
}

function readSettings(xml: string): Array<[string, number[]]> {
  return [...xml.matchAll(/<([a-z_0-9]+)>([^<]*)<\/\1>/gi)].map((match) => [match[1], match[2].trim().split(/\s+/).map(Number)]);
}
const valuesOf = (xml: string, name: string) => readSettings(xml).find(([key]) => key === name)![1];
const neutral = (): GraphicsLook => {
  const look = cloneLook(LOOK_LIBRARY.find((entry) => entry.id === "natural_blue")!);
  for (const key of LOOK_SLIDER_KEYS) look[key] = 50;
  return look;
};

console.log("\n[graphics-look] running tests\n");

test("a look recolours the sky and keeps every setting, in order, with 13 values", () => {
  const source = sampleFile("EXTRASUNNY");
  const result = patchTimecycleXml(source, LOOK_LIBRARY[0]);
  const before = readSettings(source);
  const after = readSettings(result.xml);
  assert.deepEqual(after.map(([name]) => name), before.map(([name]) => name));
  assert.ok(after.every(([, values]) => values.length === 13 && values.every(Number.isFinite)));
  assert.equal(result.cycle, "EXTRASUNNY");
  assert.equal(result.regions, 2);
  assert.ok(result.settingsChanged > 20, `only ${result.settingsChanged} settings changed`);
  assert.notDeepEqual(valuesOf(result.xml, "sky_zenith_col_r"), valuesOf(source, "sky_zenith_col_r"));
  // Settings a look does not own are untouched.
  for (const name of ["sky_hdr", "sky_zenith_col_inten", "far_clip", "light_dir_mult", "fog_col_a"]) {
    assert.deepEqual(valuesOf(result.xml, name), valuesOf(source, name), name);
  }
  assert.ok(!/NaN|Infinity/.test(result.xml));
  assert.ok(result.xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(result.xml.trimEnd().endsWith("</timecycle_keyframe_data>"));
});

test("sliders at 50 leave the game's own amounts alone", () => {
  const source = sampleFile("CLEAR");
  const result = patchTimecycleXml(source, neutral());
  for (const name of ["postfx_exposure", "postfx_intensity_bloom", "postfx_desaturation", "sky_sun_disc_size", "sky_stars_iten", "sky_cloud_density_mult", "fog_density"]) {
    assert.deepEqual(valuesOf(result.xml, name), valuesOf(source, name), name);
  }
});

test("amount sliders scale what the game already uses", () => {
  const look = neutral();
  look.cloudAmount = 0;
  look.saturation = 100;
  look.brightness = 100;
  const result = patchTimecycleXml(sampleFile("CLEAR"), look);
  assert.ok(valuesOf(result.xml, "sky_cloud_density_mult").every((value) => value === 0));
  assert.ok(valuesOf(result.xml, "postfx_desaturation").every((value) => Math.abs(value - 1.5) < 1e-4));
  assert.ok(valuesOf(result.xml, "postfx_exposure").every((value) => Math.abs(value - 0.5) < 1e-4));
});

test("haze keeps night dark: fog takes the new hue but not new brightness", () => {
  const source = sampleFile("CLEAR");
  const result = patchTimecycleXml(source, LOOK_LIBRARY[0]);
  const lum = (xml: string, slot: number) =>
    0.2126 * valuesOf(xml, "fog_col_r")[slot] + 0.7152 * valuesOf(xml, "fog_col_g")[slot] + 0.0722 * valuesOf(xml, "fog_col_b")[slot];
  assert.ok(lum(result.xml, 0) < 0.05, "night fog became bright");
  assert.ok(Math.abs(lum(result.xml, 0) - lum(source, 0)) < 0.01);
});

test("locking a moment gives every hour the same values", () => {
  const look = cloneLook(LOOK_LIBRARY.find((entry) => entry.lockMoment === "sunset")!);
  const source = sampleFile("EXTRASUNNY");
  const result = patchTimecycleXml(source, look);
  for (const [name, values] of readSettings(result.xml)) {
    assert.ok(values.every((value) => value === values[0]), `${name} still changes through the day`);
  }
  // The game's own sunset-hour value is what gets held.
  assert.ok(Math.abs(valuesOf(result.xml, "light_dir_mult")[0] - valuesOf(source, "light_dir_mult")[9]) < 1e-4);
});

test("storm weathers take the look at half strength", () => {
  assert.equal(weatherStrength("extrasunny"), 1);
  assert.equal(weatherStrength("THUNDER"), 0.5);
  const look = neutral();
  look.brightness = 100;
  const storm = patchTimecycleXml(sampleFile("THUNDER"), look);
  assert.ok(valuesOf(storm.xml, "postfx_exposure").every((value) => Math.abs(value - 0.25) < 1e-4));
});

test("the same look on the same file always gives the same result", () => {
  const source = sampleFile("CLOUDS");
  assert.equal(patchTimecycleXml(source, LOOK_LIBRARY[2]).xml, patchTimecycleXml(source, LOOK_LIBRARY[2]).xml);
});

test("files that are not weather sky files are refused", () => {
  assert.throws(() => patchTimecycleXml("<timecycle_modifier_data></timecycle_modifier_data>", DEFAULT_LOOK));
  assert.throws(() => patchTimecycleXml('<timecycle_keyframe_data><cycle name="X" regions="0"></cycle></timecycle_keyframe_data>', DEFAULT_LOOK));
});

test("every built-in look is valid and produces a clean file", () => {
  const ids = new Set<string>();
  for (const look of LOOK_LIBRARY) {
    assert.ok(!ids.has(look.id), `duplicate id ${look.id}`);
    ids.add(look.id);
    assert.deepEqual(sanitizeLook(look), look, `${look.id} is not already clean`);
    const result = patchTimecycleXml(sampleFile("EXTRASUNNY"), look);
    assert.ok(!/NaN|Infinity/.test(result.xml), look.id);
    for (const hour of [0, 6, 12, 19, 23.5]) {
      const colors = lookColorsAtHour(look, hour);
      assert.match(colors.zenith, /^#[0-9a-f]{6}$/);
      assert.ok(colors.night >= 0 && colors.night <= 1);
    }
  }
  assert.ok(LOOK_LIBRARY.filter((look) => look.category === "gta6").length >= 6);
});

test("looks from outside are cleaned before use", () => {
  const cleaned = sanitizeLook({
    name: "<script>alert(1)</script> Pink",
    lockMoment: "noon",
    heroMoment: "sunset",
    saturation: 999,
    bloom: "lots",
    moments: { day: { zenith: "not-a-colour", horizon: "#ABC" }, sunset: { sun: "ff00aa" } },
  });
  assert.ok(!/[<>]/.test(cleaned.name));
  assert.equal(cleaned.lockMoment, "none");
  assert.equal(cleaned.heroMoment, "sunset");
  assert.equal(cleaned.saturation, 100);
  assert.equal(cleaned.bloom, DEFAULT_LOOK.bloom);
  assert.equal(cleaned.moments.day.zenith, DEFAULT_LOOK.moments.day.zenith);
  assert.equal(cleaned.moments.day.horizon, "#aabbcc");
  assert.equal(cleaned.moments.sunset.sun, "#ff00aa");
  for (const moment of LOOK_MOMENTS) assert.match(cleaned.moments[moment].fog, /^#[0-9a-f]{6}$/);
  assert.deepEqual(sanitizeLook(null), { ...DEFAULT_LOOK, id: sanitizeLook(null).id, tagline: "", category: "custom", lockMoment: "none" });
});

test("the built-in rules turn any idea into six usable looks", () => {
  const pink = buildLocalLooks("hot pink sunset with orange clouds over the ocean");
  assert.equal(pink.length, 6);
  assert.equal(new Set(pink.map((look) => look.id)).size, 6);
  assert.equal(pink[0].heroMoment, "sunset");
  assert.ok(pink.every((look) => patchTimecycleXml(sampleFile("CLEAR"), look).settingsChanged > 0));
  const galaxy = buildLocalLooks("always night purple galaxy with stars");
  assert.equal(galaxy[0].lockMoment, "night");
  assert.equal(galaxy[0].stars, 95);
  const green = buildLocalLooks("toxic green sky");
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(green[0].moments.day.zenith.slice(start, start + 2), 16));
  assert.ok(g > r && g > b, `day sky ${green[0].moments.day.zenith} is not green`);
  assert.equal(buildLocalLooks("gta 6 vibes", 3).length, 3);
  assert.equal(buildLocalLooks("gta 6 vibes")[0].moments.sunset.horizon, LOOK_LIBRARY[0].moments.sunset.horizon);
});

// A real sky file from a FiveM pack, when one is available on this machine.
const realFile = process.env.OG_REAL_SKY_FILE;
if (realFile && existsSync(realFile)) {
  test("a real FiveM sky file keeps all its settings", () => {
    const source = readFileSync(realFile, "utf8");
    const result = patchTimecycleXml(source, LOOK_LIBRARY[0]);
    const before = readSettings(source);
    const after = readSettings(result.xml);
    assert.equal(after.length, before.length);
    assert.deepEqual(after.map(([name]) => name), before.map(([name]) => name));
    assert.ok(after.every(([, values]) => values.length === 13 && values.every(Number.isFinite)));
    assert.equal(result.xml.split("\n").length, source.split("\n").length);
    console.log(`      real file: ${result.cycle}, ${result.regions} regions, ${before.length} settings, ${result.settingsChanged} changed (${result.valuesChanged} values)`);
  });
}

console.log(`\n[graphics-look] ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
