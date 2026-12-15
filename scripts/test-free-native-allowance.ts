// Regression tests for the server-authoritative free native allowance.
//
// Run: npx tsx scripts/test-free-native-allowance.ts
//
// These tests intentionally use Node's built-in assertions so they do not
// change package.json or add another test runner to the desktop build.

import { strict as assert } from "node:assert";
import { freeUndoCommand } from "../server/free-tweak-undo";
import { EXPERT_TWEAK_IDS, FORBIDDEN_AUTO_TWEAKS, NVIDIA_CAPTURE_PROTECTED_IDS } from "../shared/preset-builder";
import {
  BEST_15_PRIORITY,
  FREE_EXTRA_TWEAK_IDS,
  FREE_NATIVE_TWEAK_LIMIT,
  FREE_INSTANT_TWEAK_ID_SET,
  selectBestInstantTweaks,
} from "../shared/native-tweak-ids";

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${error instanceof Error ? error.message : String(error)}`);
  }
}

console.log("\n[free-native-allowance] running tests\n");

const oversizedSelection = [
  ...BEST_15_PRIORITY,
  ...BEST_15_PRIORITY.slice(0, 4),
  "Lap_TimerResolution",
  "DisableIPv6",
];

test("fresh Best 15 selection never returns more than the free limit of unique IDs", () => {
  const result = selectBestInstantTweaks(oversizedSelection, new Set(), FREE_NATIVE_TWEAK_LIMIT, false);
  assert.equal(result.ids.length, FREE_NATIVE_TWEAK_LIMIT);
  assert.equal(new Set(result.ids).size, FREE_NATIVE_TWEAK_LIMIT);
  assert.ok(result.ids.every(id => FREE_INSTANT_TWEAK_ID_SET.has(id)));
});

test("six active slots leave exactly the remaining slots without re-authorizing active IDs", () => {
  const active = new Set(BEST_15_PRIORITY.slice(0, 6));
  const result = selectBestInstantTweaks(oversizedSelection, active, FREE_NATIVE_TWEAK_LIMIT - 6, false);
  assert.equal(result.ids.length, FREE_NATIVE_TWEAK_LIMIT - 6);
  assert.ok(result.ids.every(id => !active.has(id)));
  assert.equal(new Set([...active, ...result.ids]).size, FREE_NATIVE_TWEAK_LIMIT);
});

test("a full allowance returns no new IDs", () => {
  const active = new Set(BEST_15_PRIORITY.slice(0, FREE_NATIVE_TWEAK_LIMIT));
  const result = selectBestInstantTweaks(oversizedSelection, active, 0, false);
  assert.deepEqual(result.ids, []);
  assert.equal(result.requestedCount, 0);
});

test("Pro selection keeps its original 15-ID cap", () => {
  const result = selectBestInstantTweaks(oversizedSelection, new Set(), 0, true);
  assert.equal(result.ids.length, 15);
  assert.equal(new Set(result.ids).size, 15);
});

test("the free limit is 100 and the priority list can fill it", () => {
  assert.equal(FREE_NATIVE_TWEAK_LIMIT, 100);
  assert.ok(new Set(BEST_15_PRIORITY).size >= FREE_NATIVE_TWEAK_LIMIT);
});

test("no expert, forbidden, capture-protected or Pro-only ID is in the added free list", () => {
  const proOnly = ["EnableNvidiaMSIPro", "OpenMsiUtilityPro", "ImportNvidiaPresetPro"];
  for (const id of FREE_EXTRA_TWEAK_IDS) {
    assert.ok(!EXPERT_TWEAK_IDS.has(id), `${id} is expert`);
    assert.ok(!(FORBIDDEN_AUTO_TWEAKS as readonly string[]).includes(id), `${id} is forbidden`);
    assert.ok(!NVIDIA_CAPTURE_PROTECTED_IDS.has(id), `${id} is capture-protected`);
    assert.ok(!proOnly.includes(id), `${id} is Pro-only`);
    assert.ok(!id.startsWith("game_"), `${id} is a game pack`);
  }
  assert.equal(new Set(FREE_EXTRA_TWEAK_IDS).size, FREE_EXTRA_TWEAK_IDS.length);
});

test("every free extra tweak has a reviewed undo command", () => {
  for (const id of FREE_EXTRA_TWEAK_IDS) {
    const cmd = freeUndoCommand(id);
    assert.ok(cmd && cmd.trim().length > 20, `${id} has no undo`);
  }
});

if (failed > 0) {
  console.error(`\n${failed} allowance test(s) failed.`);
  process.exit(1);
}
console.log(`\n${passed} allowance test(s) passed.`);