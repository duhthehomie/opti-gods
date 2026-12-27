import { getMissingRecommendationIds } from "../client/src/lib/missing-recommendations";
import "../script/test-native-batch-command-fixes";
// Lightweight assertion tests for shared/preset-builder.ts.
//
// Why not vitest? Adding vitest would change package.json (forbidden in this
// codebase per the fullstack-js skill). This script uses Node's built-in
// `assert` via tsx, mirroring scripts/smoke-test-ps1.ts. CI runs it the same
// way it runs the PS1 smoke test.
//
// Run:  npx tsx scripts/test-preset-builder.ts

import { strict as assert } from "node:assert";
import {
  buildSafePreset,
  FORBIDDEN_AUTO_TWEAKS,
  EXPERT_TWEAK_IDS,
  NVIDIA_CAPTURE_PROTECTED_IDS,
  hardwareFromRig,
  isHardwareCompatible,
  type PresetHardware,
} from "../shared/preset-builder";
import { getOptimalSystemResponsiveness } from "../client/src/lib/hardware-optimization";
import { computeSmartRecs } from "../client/src/lib/smart-recommendations";
import {
  canRunNvidiaPreset,
  getFullOptimizeNvidiaPresetDecision,
  shouldQueueNvidiaPresetReapplyOnce,
  getNvidiaRecommendationIds,
} from "../client/src/lib/nvidia-preset-eligibility";
import { getCompatibilitySkipMessage, getTweakRunItemsForTab, getCompatibleScriptRetryIds, getVerifiedNvidiaVibranceMessage } from "../client/src/lib/tweak-run-outcome";

let passed = 0;
let failed = 0;
const failures: string[] = [];

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    process.stdout.write(`  \u2713 ${name}\n`);
  } catch (err) {
    failed++;
    const msg = err instanceof Error ? err.message : String(err);
    failures.push(`  \u2717 ${name}\n      ${msg}`);
    process.stdout.write(`  \u2717 ${name}\n      ${msg}\n`);
  }
}

console.log("\n[preset-builder] running tests\n");

const nvidiaRtxHw: PresetHardware = {
  gpuVendor: "nvidia",
  gpuName: "RTX 3070",
  cpuBrand: "amd",
  cpuLabel: "Ryzen 5 5600X",
  cpuCores: 12,
  ramGB: 32,
  osVersion: "win11",
  isLaptop: false,
  hasDiscreteGpu: true,
};

const amdGpuHw: PresetHardware = {
  gpuVendor: "amd",
  gpuName: "RX 6700 XT",
  cpuBrand: "amd",
  cpuLabel: "Ryzen 7 5800X",
  cpuCores: 16,
  ramGB: 32,
  osVersion: "win11",
  isLaptop: false,
  hasDiscreteGpu: true,
};

const intelIgpuLaptopHw: PresetHardware = {
  gpuVendor: "intel",
  gpuName: "UHD 770",
  cpuBrand: "intel",
  cpuLabel: "i5-1240P",
  cpuCores: 16,
  ramGB: 16,
  osVersion: "win11",
  isLaptop: true,
  hasDiscreteGpu: false,
};

test("NVIDIA RTX build: includes Nvidia tweaks, no Amd* leakage", () => {
  const p = buildSafePreset(nvidiaRtxHw, "balanced");
  assert.ok(p.core.some(id => id.startsWith("Nvidia")), "expected Nvidia tweaks");
  assert.ok(!p.core.includes("EnableHAGS"), "automatic presets must preserve the current HAGS setting");
  assert.ok(!p.core.some(id => id.startsWith("Amd")), "AMD tweaks must NOT appear on NVIDIA box");
  assert.ok(!p.core.some(id => id.startsWith("IGpu_")), "iGPU tweaks must NOT appear when dGPU present");
});

test("AMD discrete build: includes Amd* tweaks, no Nvidia leakage", () => {
  const p = buildSafePreset(amdGpuHw);
  assert.ok(p.core.some(id => id.startsWith("Amd")), "expected AMD tweaks");
  assert.ok(!p.core.some(id => id.startsWith("Nvidia")), "Nvidia tweaks must NOT appear on AMD box");
});

test("every Pro preset uses one universal scheduler policy without conflicting duplicates", () => {
  const p = buildSafePreset(nvidiaRtxHw, "balanced");
  assert.ok(p.core.includes("SetResponsiveness"), "SystemResponsiveness must be universal");
  assert.ok(p.core.includes("GameModeTweaks"), "the requested Games MMCSS policy must be universal");
  assert.ok(!p.core.includes("ProcMMCSSGaming"), "do not add a duplicate universal Games writer");
  assert.ok(!p.core.includes("CodMMCSS"), "the COD preset must not override the universal Games policy");
  assert.ok(!p.core.includes("FiveMMMCSSAudio"), "do not override the universal responsiveness value with the FiveM-only variant");
});

test("SystemResponsiveness recommendation stays at 10 across hardware profiles", () => {
  assert.equal(getOptimalSystemResponsiveness({} as Parameters<typeof getOptimalSystemResponsiveness>[0]), 10);
  assert.equal(
    getOptimalSystemResponsiveness({
      cpuPhysicalCores: 64,
      nvidiaIsRTX: true,
      isAmdGpu: false,
    } as Parameters<typeof getOptimalSystemResponsiveness>[0]),
    10,
  );
});

test("eligible Pro users receive the NVIDIA preset recommendation", () => {
  const presetId = "NvidiaControlPanelSettings";
  const eligible = canRunNvidiaPreset({
    native: true,
    pro: true,
    hardwareScanned: true,
    dedicatedNvidiaGpuCount: 1,
  });
  assert.deepEqual(getNvidiaRecommendationIds([presetId], eligible, presetId), [presetId]);
  assert.equal(getFullOptimizeNvidiaPresetDecision({
    native: true,
    pro: true,
    hardwareScanned: true,
    dedicatedNvidiaGpuCount: 1,
  }).status, "queue");
});
test("one combined NVIDIA recommendation replaces separate preview and PhysX actions", () => {
  assert.deepEqual(getNvidiaRecommendationIds(["DisableNDU", "NvidiaPhysxGpu", "NvidiaControlPanelSettings", "NvidiaPreviewPerformance", "NvidiaPhysxGpu"], true), ["DisableNDU", "NvidiaControlPanelSettings"]);
});
test("ineligible users receive none of the separate NVIDIA actions", () => {
  assert.deepEqual(getNvidiaRecommendationIds(["NvidiaControlPanelSettings", "NvidiaPhysxGpu", "DisableNDU", "NvidiaPreviewPerformance"], false), ["DisableNDU"]);
});
test("hybrid NVIDIA systems do not require Control Panel detection", () => {
  const hybridWithoutControlPanel = {
    native: true,
    pro: true,
    hardwareScanned: true,
    dedicatedNvidiaGpuCount: 1,
    isHybridGpu: true,
    controlPanelInstalled: false,
  };
  assert.equal(canRunNvidiaPreset(hybridWithoutControlPanel), true);
});

test("Full Optimize queues the NVIDIA preset reapply once per release", () => {
  const eligible = {
    native: true,
    pro: true,
    hardwareScanned: true,
    dedicatedNvidiaGpuCount: 1,
  };
  assert.equal(shouldQueueNvidiaPresetReapplyOnce(eligible, false), true);
  assert.equal(shouldQueueNvidiaPresetReapplyOnce(eligible, true), false);
  assert.equal(shouldQueueNvidiaPresetReapplyOnce({ ...eligible, pro: false }, false), false);
});


test("Full Optimize records unsupported NVIDIA presets and skipped run items", () => {
  const decision = getFullOptimizeNvidiaPresetDecision({
    native: true,
    pro: true,
    hardwareScanned: false,
    dedicatedNvidiaGpuCount: 0,
  });
  assert.equal(decision.status, "skip");
  if (decision.status === "skip") assert.match(decision.reason, /Run a hardware scan/);
  const error = "OG-HTTP-400 · Not for this system: Defender command unavailable.";
  assert.equal(getCompatibilitySkipMessage(undefined, error), error);
  assert.deepEqual(
    getTweakRunItemsForTab([
      { id: "unsupported", status: "skipped" },
      { id: "failed", status: "failed" },
    ], "skipped").map(item => item.id),
    ["unsupported"],
  );
});

test("bulk scripts select only unique compatible script-backed failures and skips", () => {
  const items = [
    { id: "script", status: "skipped" }, { id: "script", status: "failed" },
    { id: "failedScript", status: "failed" }, { id: "blockedScript", status: "failed" },
    { id: "native", status: "failed" }, { id: "appliedScript", status: "applied" },
    { id: "queuedScript", status: "queued" }, { id: "unknown", status: "skipped" },
  ];
  const scripts = new Set(["script", "failedScript", "blockedScript", "appliedScript", "queuedScript"]);
  assert.deepEqual(getCompatibleScriptRetryIds(items, id => scripts.has(id), id => id !== "blockedScript"), ["script", "failedScript"]);
});

test("green NVIDIA success text requires confirmed apply and shows the verified monitor count", () => {
  const message = "Digital Vibrance applied (to 2 monitors) at 85%. Verified 15/15 settings.";
  assert.equal(getVerifiedNvidiaVibranceMessage([{ id: "NvidiaControlPanelSettings", status: "applied", message }]), "Digital Vibrance applied (to 2 monitors) at 85%");
  assert.equal(getVerifiedNvidiaVibranceMessage([{ id: "NvidiaControlPanelSettings", status: "failed", message }]), null);
  assert.equal(getVerifiedNvidiaVibranceMessage([{ id: "NvidiaControlPanelSettings", status: "applied", message: "Submission succeeded; values unverified." }]), null);
});

test("Smart Recommendations do not re-add conflicting MMCSS writers", () => {
  const recs = computeSmartRecs(
    {
      cpuGeneration: 8,
      isIntelCore: true,
      cpuCores: 8,
      cpuPhysicalCores: 8,
    } as Parameters<typeof computeSmartRecs>[0],
    { isWindows: true, isWindows11: true } as Parameters<typeof computeSmartRecs>[1],
  );
  assert.ok(recs.ids.has("SetResponsiveness"), "SystemResponsiveness remains recommended");
  assert.ok(recs.ids.has("GameModeTweaks"), "the universal Games profile remains recommended");
  for (const id of ["ProcMMCSSGaming", "CodMMCSS", "FiveMMMCSSAudio", "Lap_MMCSS_Games"]) {
    assert.ok(!recs.ids.has(id), `${id} must not be auto-recommended alongside the universal writer`);
  }
  const laptopRecs = computeSmartRecs(
    {
      cpuGeneration: 8,
      isIntelCore: true,
      isLaptop: true,
      hasIntegratedGpu: true,
      cpuCores: 8,
      cpuPhysicalCores: 8,
    } as Parameters<typeof computeSmartRecs>[0],
    { isWindows: true, isWindows11: true } as Parameters<typeof computeSmartRecs>[1],
  );
  assert.ok(!laptopRecs.ids.has("Lap_MMCSS_Games"), "laptop recommendations must not add a second Games profile writer");
});

test("Intel iGPU laptop: includes IGpu_Intel + Lap_ tweaks, no Nvidia/Amd dGPU", () => {
  const p = buildSafePreset(intelIgpuLaptopHw);
  assert.ok(p.core.some(id => id.startsWith("IGpu_Intel")), "expected IGpu_Intel tweaks");
  assert.ok(p.core.some(id => id.startsWith("Lap_")), "expected Lap_ tweaks");
  assert.ok(p.core.includes("GameModeTweaks"), "the universal Games profile must apply to laptops too");
  assert.ok(!p.core.includes("Lap_MMCSS_Games"), "laptop presets must not add a second Games profile writer");
  assert.ok(!p.core.some(id => id.startsWith("Nvidia")), "no Nvidia tweaks on Intel iGPU");
});

test("Lap_* tweaks blocked on desktop", () => {
  const p = buildSafePreset(nvidiaRtxHw);
  assert.ok(!p.core.some(id => id.startsWith("Lap_")), "Lap_ tweaks must not appear on desktop");
});

test("Win11* tweaks blocked on Win10", () => {
  const hw: PresetHardware = { ...nvidiaRtxHw, osVersion: "win10" };
  const p = buildSafePreset(hw);
  assert.ok(!p.core.some(id => id.startsWith("Win11")), "Win11 tweaks must not appear on Win10");
});

test("FORBIDDEN tweaks are NEVER in core without opt-in", () => {
  const p = buildSafePreset(nvidiaRtxHw, "balanced", []);
  for (const id of FORBIDDEN_AUTO_TWEAKS) {
    assert.ok(!p.core.includes(id), `forbidden tweak ${id} must NOT be in core`);
    assert.ok(!p.expert.includes(id), `forbidden tweak ${id} must NOT be in expert without opt-in`);
  }
});

test("FORBIDDEN tweaks move to expert when explicitly opted in", () => {
  const p = buildSafePreset(nvidiaRtxHw, "balanced", ["EnableMSIMode"]);
  assert.ok(!p.core.includes("EnableMSIMode"), "opted-in forbidden tweak still NOT in core");
  assert.ok(p.expert.includes("EnableMSIMode"), "opted-in forbidden tweak SHOULD be in expert");
});

test("FORBIDDEN tweaks land in blocked[] with reason when not opted in", () => {
  // V2.2 contract: forbidden trio MUST be visible in blocked[] so the UI
  // can show users WHY they were withheld (not silently absent).
  const p = buildSafePreset(nvidiaRtxHw, "balanced", []);
  for (const fid of FORBIDDEN_AUTO_TWEAKS) {
    const entry = p.blocked.find(b => b.id === fid);
    assert.ok(entry, `forbidden tweak ${fid} should be in blocked[]`);
    assert.match(entry!.reason, /V2\.1 stability rule/i);
  }
});

test("expert[] is populated by default with hw-compatible expert tweaks (UI toggles)", () => {
  // The red "Advanced — Opt-in Required" UI section needs visible toggles.
  // buildSafePreset must seed expert[] with eligible expert tweaks even
  // when nothing is opted in.
  const p = buildSafePreset(nvidiaRtxHw, "balanced", []);
  assert.ok(p.expert.length > 0, "expert[] must surface opt-in suggestions");
  // None of those suggestions may be in core
  for (const eid of p.expert) {
    assert.ok(!p.core.includes(eid), `expert ${eid} must NOT also be in core`);
  }
});

test("Unknown opt-in IDs are rejected — never reach core", () => {
  const p = buildSafePreset(nvidiaRtxHw, "balanced", [
    "NotARealTweak",
    "FormatCDrive",
    "DisableAnimations", // valid core tweak — must NOT be smuggled via opt-in
  ]);
  assert.ok(!p.core.includes("FormatCDrive"));
  assert.ok(!p.core.includes("NotARealTweak"));
  // DisableAnimations is a normal core tweak and is in candidates anyway,
  // but the opt-in path itself should reject it as "unknown opt-in flag"
  const rej1 = p.blocked.find(b => b.id === "NotARealTweak");
  const rej2 = p.blocked.find(b => b.id === "FormatCDrive");
  assert.ok(rej1, "NotARealTweak should be in blocked[]");
  assert.ok(rej2, "FormatCDrive should be in blocked[]");
  assert.match(rej1!.reason, /unknown opt-in flag/i);
});

test("Opt-in IDs with digits/underscores survive parsing (Win11DisableVBS, Lap_Intel_DisableECores)", () => {
  const laptopHw: PresetHardware = {
    ...intelIgpuLaptopHw,
  };
  const p = buildSafePreset(laptopHw, "balanced", [
    "Win11DisableVBS",
    "Lap_Intel_DisableECores",
  ]);
  assert.ok(p.expert.includes("Win11DisableVBS"), "Win11DisableVBS should reach expert");
  assert.ok(p.expert.includes("Lap_Intel_DisableECores"), "Lap_Intel_DisableECores should reach expert");
});

test("EXPERT tweaks land in expert section, not core", () => {
  const p = buildSafePreset({ ...nvidiaRtxHw }, "balanced", ["DisableDefender"]);
  assert.ok(!p.core.includes("DisableDefender"), "DisableDefender must NOT be in core");
  assert.ok(p.expert.includes("DisableDefender"), "DisableDefender SHOULD be in expert when opted in");
});

test("EXPERT registry membership: all FORBIDDEN are in EXPERT set", () => {
  for (const id of FORBIDDEN_AUTO_TWEAKS) {
    assert.ok(EXPERT_TWEAK_IDS.has(id), `FORBIDDEN tweak ${id} should also be EXPERT`);
  }
});

test("Hardware-mismatch opt-in is recorded in blocked", () => {
  // Try to opt an AMD tweak into an NVIDIA box
  const p = buildSafePreset(nvidiaRtxHw, "balanced", ["AmdAntiLag"]);
  assert.ok(!p.core.includes("AmdAntiLag"), "AmdAntiLag must NOT be in core on NVIDIA");
  assert.ok(p.blocked.some(b => b.id === "AmdAntiLag"), "AmdAntiLag should be in blocked[]");
});

test("NVIDIA capture protections never enter generated presets", () => {
  const p = buildSafePreset(nvidiaRtxHw, "balanced");
  for (const id of NVIDIA_CAPTURE_PROTECTED_IDS) {
    assert.ok(!p.core.includes(id), `${id} must not be in core`);
    assert.ok(!p.expert.includes(id), `${id} must not be in expert`);
  }
  const opted = buildSafePreset(nvidiaRtxHw, "balanced", ["NvidiaDisableOverlay"]);
  assert.ok(!opted.core.includes("NvidiaDisableOverlay"));
  assert.ok(!opted.expert.includes("NvidiaDisableOverlay"));
  assert.match(
    opted.blocked.find((entry) => entry.id === "NvidiaDisableOverlay")?.reason ?? "",
    /protected NVIDIA capture action/i,
  );
});

test("Unknown vendor: only universal tweaks, no vendor families", () => {
  const hw: PresetHardware = {
    gpuVendor: "unknown",
    cpuBrand: "unknown",
    ramGB: 16,
    osVersion: "win11",
    isLaptop: false,
  };
  const p = buildSafePreset(hw);
  assert.ok(p.core.length > 0, "should still produce a core preset");
  assert.ok(!p.core.some(id => id.startsWith("Nvidia") || id.startsWith("Amd") || id.startsWith("IGpu_")));
});

test("hardwareFromRig: detects NVIDIA RTX correctly", () => {
  const hw = hardwareFromRig({
    cpu: "AMD Ryzen 5 5600X 6-Core Processor",
    gpu: "NVIDIA GeForce RTX 3070",
    ramGb: 32,
    chassis: "Desktop",
    refreshHz: 144,
  });
  assert.equal(hw.gpuVendor, "nvidia");
  assert.equal(hw.cpuBrand, "amd");
  assert.equal(hw.isLaptop, false);
  assert.equal(hw.hasDiscreteGpu, true);
});

test("hardwareFromRig: Intel i5-14400F gets generation 14 and the P-core FiveM tweak", () => {
  const rig = (cpu: string) => hardwareFromRig({
    cpu, cpuCores: 10, cpuThreads: 16, gpu: "NVIDIA GeForce RTX 5060", ramGb: 16,
    chassis: "Desktop", isLaptop: false, osName: "Microsoft Windows 10 Home", osBuild: 19045, refreshHz: 165,
  } as any);
  const i5 = rig("13th Gen Intel(R) Core(TM) i5-14400F");
  assert.equal(i5.cpuGeneration, 14);
  assert.ok(buildSafePreset(i5, "balanced").core.includes("FiveMIntel14PcoreAffinity"));
  // 0xFFF covers 6 P-cores only; 8 P-core i7/i9 chips must not get it.
  const i7 = rig("Intel(R) Core(TM) i7-14700K");
  assert.equal(i7.cpuGeneration, 14);
  assert.ok(!buildSafePreset(i7, "balanced").core.includes("FiveMIntel14PcoreAffinity"));
  assert.equal(rig("Intel(R) Core(TM) i7-9700K CPU @ 3.60GHz").cpuGeneration, 9);
  assert.equal(rig("AMD Ryzen 5 3500 6-Core Processor").cpuGeneration, undefined);
});

test("HAGS is allowed on Windows 10 2004+ for RTX cards, not on older Windows 10 or GTX", () => {
  const rtx: PresetHardware = { gpuVendor: "nvidia", gpuName: "NVIDIA GeForce RTX 5060", osVersion: "win10", osBuild: 19045 };
  assert.equal(isHardwareCompatible("EnableHAGS", rtx).ok, true);
  assert.equal(isHardwareCompatible("EnableHAGS", { ...rtx, osBuild: 18363 }).ok, false);
  assert.equal(isHardwareCompatible("EnableHAGS", { ...rtx, gpuName: "NVIDIA GeForce GTX 1650 SUPER" }).ok, false);
});

test("RTX 5060-specific tweaks exclude RTX 5070 and 5060 Ti models", () => {
  const standard5060: PresetHardware = { gpuVendor: "nvidia", gpuName: "NVIDIA GeForce RTX 5060" };
  for (const id of ["FiveM5060VRAMBudget", "FiveM5060LowLatency", "FiveM5060EnableHAGS"]) {
    assert.equal(isHardwareCompatible(id, standard5060).ok, true, `${id} should match the standard RTX 5060`);
    assert.equal(isHardwareCompatible(id, { ...standard5060, gpuName: "NVIDIA GeForce RTX 5070" }).ok, false, `${id} must not match RTX 5070`);
    assert.equal(isHardwareCompatible(id, { ...standard5060, gpuName: "NVIDIA GeForce RTX 5060 Ti 16GB" }).ok, false, `${id} must not match RTX 5060 Ti`);
  }
  const dnsChoices = buildSafePreset({ ...standard5060, ramGB: 32 }, "balanced");
  assert.ok(!dnsChoices.core.includes("NetDNSGoogle") && !dnsChoices.core.includes("NetDNSQuad9"), "DNS providers must remain user-selected");
});

test("Intel 4th–8th generation power tweak skips newer and non-Intel CPUs", () => {
  const hw: PresetHardware = { gpuVendor: "nvidia", cpuBrand: "intel", cpuLabel: "Intel Core i7-14700KF" };
  assert.equal(isHardwareCompatible("IntelOldGenPowerOpt", hw).ok, false);
  assert.equal(isHardwareCompatible("IntelOldGenPowerOpt", { ...hw, cpuLabel: "Intel Core i7-8700K" }).ok, true);
  assert.equal(isHardwareCompatible("IntelOldGenPowerOpt", { ...hw, cpuBrand: "amd", cpuLabel: "Ryzen 7 5800X" }).ok, false);
});

test("hardwareFromRig: detects laptop chassis", () => {
  const hw = hardwareFromRig({
    cpu: "Intel Core i7-12700H",
    gpu: "Intel Iris Xe Graphics",
    ramGb: 16,
    chassis: "Notebook",
    refreshHz: 165,
  });
  assert.equal(hw.isLaptop, true);
  assert.equal(hw.gpuVendor, "intel");
  assert.equal(hw.hasDiscreteGpu, false);
});

test("AMD discrete laptop gets full Radeon suite + Lap_ additions (not iGPU path)", () => {
  const amdLaptop: PresetHardware = {
    gpuVendor: "amd",
    gpuName: "Radeon RX 6800M",
    cpuBrand: "amd",
    cpuLabel: "Ryzen 9 5900HX",
    ramGB: 16,
    osVersion: "win11",
    isLaptop: true,
    hasDiscreteGpu: true,
  };
  const p = buildSafePreset(amdLaptop);
  assert.ok(p.core.some(id => id.startsWith("Amd")), "AMD laptop with dGPU MUST get Amd* tweaks");
  assert.ok(p.core.some(id => id.startsWith("Lap_")), "AMD laptop MUST also get Lap_ tweaks");
  assert.ok(!p.core.some(id => id.startsWith("IGpu_")), "AMD discrete laptop must NOT get iGPU tweaks");
});

test("Goal=stability drops aggressive scheduler tweaks", () => {
  const balanced = buildSafePreset(nvidiaRtxHw, "balanced");
  const stable = buildSafePreset(nvidiaRtxHw, "stability");
  assert.ok(balanced.core.includes("DisableDynamicTick"));
  assert.ok(!stable.core.includes("DisableDynamicTick"));
});

const powerPlanIds = [
  "FiveM3500PerfPlan", "FiveM5600PowerPlan", "FiveMIntel14PowerPlan",
  "ArrowLunarLakePowerPlan", "IntelOldGenPowerOpt", "AmdForcePerformancePowerPlan",
  "IGpu_UltimatePerformancePlan", "Lap_UltimatePerformance", "Cod3500PowerPlan",
];
const planScenarios = [
  { gpuVendor: "nvidia" as const, gpuName: "GeForce GTX 1650", cpuBrand: "amd" as const, cpuLabel: "Ryzen 5 3500", cpuCores: 6 },
  { gpuVendor: "amd" as const, gpuName: "Radeon RX 7600", cpuBrand: "amd" as const, cpuLabel: "Ryzen 5 5600", cpuCores: 12 },
  { gpuVendor: "intel" as const, gpuName: "Intel UHD Graphics", cpuBrand: "intel" as const, cpuLabel: "Intel Core i7-12700", cpuCores: 20, isLaptop: true },
];
for (const hardware of planScenarios) {
  const preset = buildSafePreset(hardware, "fps");
  assert.ok(preset.core.includes("SetHighPerformancePlan"), "Full Optimize must keep the Opti Gods/ReviOS plan");
  for (const id of powerPlanIds) assert.ok(!preset.core.includes(id), id + " must not override the universal ReviOS plan");
}

const sharedMissingIds = getMissingRecommendationIds(
  ["detector-false", "known-applied", "run-failed", "run-skipped", "run-applied", "NvidiaControlPanelSettings", "unknown"],
  {
    native: true,
    stateReady: true,
    appliedState: { "detector-false": false, "known-applied": true },
    selectedState: {},
    runStatus: "failed",
    runItems: [
      { id: "run-failed", status: "failed" },
      { id: "run-skipped", status: "skipped" },
      { id: "run-applied", status: "applied" },
    ],
  },
);
assert.deepEqual(sharedMissingIds, ["detector-false", "run-failed", "run-skipped", "NvidiaControlPanelSettings", "unknown"]);
assert.deepEqual(getMissingRecommendationIds(["selected", "unselected"], { native: false, stateReady: true, appliedState: {}, selectedState: { selected: true } }), ["unselected"]);

console.log(`\n[preset-builder] ${passed} passed, ${failed} failed\n`);
if (failed > 0) {
  console.error("FAILURES:\n" + failures.join("\n"));
  process.exit(1);
}

// Test the actual page filters before each Windows release.
import "./test-native-batch-filter";
