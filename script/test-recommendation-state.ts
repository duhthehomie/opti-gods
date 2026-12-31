import assert from "node:assert/strict";
import { getMissingRecommendationIds, type MissingRecommendationOptions } from "../client/src/lib/missing-recommendations";
import { getEligibleSmartRecommendationIds } from "../client/src/lib/smart-recommendations";
import { isPermanentSkipMessage } from "../client/src/lib/not-applicable-tweaks";
import { getCompatibilitySkipMessage } from "../client/src/lib/tweak-run-outcome";
import { buildSafePreset, MANUAL_ONLY_TWEAK_IDS } from "../shared/preset-builder";

const ids = Array.from({ length: 411 }, (_, index) => `tweak-${index}`);
const state: MissingRecommendationOptions = {
  native: true,
  stateReady: true,
  appliedState: Object.fromEntries(ids.slice(0, 45).map(id => [id, true])),
  selectedState: {},
};
const pending = getMissingRecommendationIds(ids, state);
assert.equal(pending.length, 366, "All 366 unconfirmed compatible actions must be queued");
assert.deepEqual(pending, ids.slice(45));
assert.equal(new Set(pending).size, pending.length);
assert.deepEqual(getMissingRecommendationIds(["unknown"], { ...state, stateReady: false }), []);
assert.deepEqual(getMissingRecommendationIds(["a"], {
  ...state, appliedState: { a: false }, runItems: [{ id: "a", status: "applied" }],
}), ["a"], "Current false readback must remain actionable");
assert.deepEqual(getMissingRecommendationIds(["a"], {
  ...state, appliedState: { a: true }, runStatus: "completed", runItems: [{ id: "a", status: "failed" }],
}), ["a"], "Failed attempts must be retryable");
assert.deepEqual(getMissingRecommendationIds(["a"], {
  ...state, runItems: [{ id: "a", status: "skipped" }],
}), ["a"], "An earlier skip is not applied success");
assert.deepEqual(getMissingRecommendationIds(["a"], {
  ...state, runItems: [{ id: "a", status: "applied" }],
}), []);
assert.deepEqual(getMissingRecommendationIds(["NvidiaControlPanelSettings"], state), ["NvidiaControlPanelSettings"]);
assert.deepEqual(getMissingRecommendationIds(["NvidiaControlPanelSettings"], {
  ...state, appliedState: { NvidiaControlPanelSettings: true },
}), []);
assert.deepEqual(
  getEligibleSmartRecommendationIds(
    ["FiveMDisableLSO", "FiveMReduceShadowQuality", "DisableAutoUpdate", "CodDisableLSO", "NetDisableLargeSendOffload"],
    () => true,
    new Set(["FiveMDisableLSO"]),
  ),
  ["FiveMReduceShadowQuality"],
  "Manual-only and not-applicable tweaks must not stay in recommendation/missing-button totals",
);
const lsoFailure = getCompatibilitySkipMessage(
  undefined,
  "PowerShell exited exit code: 1: No MSFT_NetAdapterLsoSettingData objects found with property 'Name' equal to 'Wi-Fi'.",
);
assert(lsoFailure?.includes("does not expose Large Send Offload"));
assert(isPermanentSkipMessage(lsoFailure ?? undefined), "Unsupported Wi-Fi LSO must be remembered as not applicable");
const neverAutomatic = ["DisableAutoUpdate", "FiveMDisableLSO", "CodDisableLSO", "NetDisableLargeSendOffload"];
for (const id of neverAutomatic) assert(MANUAL_ONLY_TWEAK_IDS.has(id), `${id} must be manual-only`);
const nvidiaPreset = buildSafePreset({
  gpuVendor: "nvidia",
  gpuName: "RTX 5070",
  cpuBrand: "intel",
  cpuLabel: "i7-14700F",
  cpuCores: 28,
  ramGB: 32,
  osVersion: "win11",
  isLaptop: false,
  hasDiscreteGpu: true,
}, "balanced");
for (const id of neverAutomatic) assert(!nvidiaPreset.core.includes(id), `${id} must never be included in an automatic preset`);
for (const message of [
  "[SKIP] Spotify is not installed for this Windows user; nothing was changed.",
  "[SKIP] Teams not on startup",
  "[SKIP] Windows-managed per-user services; nothing was changed.",
  "[SKIP] Windows protects this service on this build.",
  "[SKIP] Already debloated / not installed: Roblox not installed",
]) {
  assert(isPermanentSkipMessage(message), `Expected permanent not-applicable skip: ${message}`);
}
console.log("Recommendation state checks passed: 411 - 45 = 366; unknown, skipped, failed, readback and NVIDIA paths.");
