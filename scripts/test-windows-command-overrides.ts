import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSafePreset, FORBIDDEN_AUTO_TWEAKS, MANUAL_ONLY_TWEAK_IDS, RETIRED_TWEAK_IDS } from "../shared/preset-builder";
import { NATIVE_TWEAK_ID_SET } from "../shared/native-tweak-ids";
import { TWEAK_REGISTRY } from "../client/src/lib/tweak-registry";
import { buildSafeWindowsCommandOverride } from "../server/windows-tweak-commands";
import { buildSingleTweakPowerShell } from "../server/native-script-delivery";
import { getTweakUndoEntry } from "../server/tweak-undo-map";
import { isPermanentSkipMessage } from "../client/src/lib/not-applicable-tweaks";

const defender = buildSafeWindowsCommandOverride("CodDefenderExclusion");
assert.ok(defender);
assert.match(defender, /requiredCmdlets.*Add-MpPreference.*Get-MpPreference.*Remove-MpPreference/);
assert.match(defender, /Get-Command -Name/);
assert.match(defender, /Add-MpPreference.*Get-MpPreference.*Remove-MpPreference/s);
assert.match(defender, /did not report the exclusion after adding it/);
assert.match(defender, /Newly added exclusions were rolled back/);
assert.match(defender, /\[SKIP\] Microsoft Defender is unavailable or removed/);
assert.match(defender, /No exclusion was changed/);
assert.match(defender, /Defender exclusions were not fully verified/);

// 5.2.211: every "skipped" outcome of the rebuilt Call of Duty Defender exclusion and of the
// new low-RAM memory compression tweak must be one the app treats as permanently not for this
// PC, so the tweak leaves the Opti Gods score instead of staying "missing".
function skippedOutcomes(script: string): string[] {
  const written = Array.from(script.matchAll(/^\s*Write-(?:Host|Output) (["'])(\[SKIP\].*)\1\s*$/gm), match => match[2]);
  const thrown = Array.from(script.matchAll(/throw "(Not for this system:[^"]*)"/g), match => `[SKIP] ${match[1]}`);
  return [...written, ...thrown];
}
// The native runner reports a skip as: "Skipped: <the [SKIP] line> No success was recorded."
const asReported = (line: string) => `Skipped: ${line.replace("$restored", "The previous SysMain service setting was restored.")} No success was recorded.`;

const defenderSkips = skippedOutcomes(defender);
assert.equal(defenderSkips.length, 5, "Defender exclusion: four Defender-unavailable outcomes and the game-not-found outcome");
assert.match(defender, /Call of Duty was found at \$foundText/);
assert.match(defender, /libraryfolders\.vdf/);
assert.match(defender, /Battle\.net\\Agent\\product\.db/);
assert.match(defender, /\.GamingRoot/);
assert.match(defender, /function Test-CodFolder/);
// Opti Gods never installs, enables or re-enables an antivirus.
assert.doesNotMatch(defender, /Set-MpPreference|Start-Service|Set-Service|DisableRealtimeMonitoring|sc(\.exe)? (config|start)/i);

const lowRam = buildSafeWindowsCommandOverride("MemLowRamCompression");
assert.ok(lowRam);
const lowRamSkips = skippedOutcomes(lowRam);
assert.equal(lowRamSkips.length, 6, "low-RAM compression: five Windows-cannot-do-this outcomes and the 32 GB+ outcome");
for (const line of [...defenderSkips, ...lowRamSkips]) {
  assert.ok(isPermanentSkipMessage(asReported(line)), `this skip must leave the score for good: ${line}`);
}
assert.match(lowRam, /if \(\$ramGB -ge 32\) \{ throw "Not for this system:/);
assert.match(lowRam, /Set-Service -Name 'SysMain' -StartupType Automatic/);
assert.match(lowRam, /Enable-MMAgent -MemoryCompression/);
assert.doesNotMatch(lowRam, /Disable-MMAgent/);
assert.ok(isPermanentSkipMessage(asReported("[SKIP] This network adapter does not have this setting; Windows did not change it. No success was recorded.")), "unsupported LSO must leave the score instead of remaining a failure");
assert.match(lowRam, /HKCU:\\Software\\OptiGods\\MemoryUndo/);
// The result is read back from Windows, and a refused change puts the service back.
assert.match(lowRam, /Windows did not keep the change/);
assert.match(lowRam, /function Restore-SysMain/);
const lowRamUndo = getTweakUndoEntry("MemLowRamCompression")?.commands.join("\n") ?? "";
assert.match(lowRamUndo, /HKCU:\\Software\\OptiGods\\MemoryUndo/);
assert.match(lowRamUndo, /No saved setting was found for this tweak, so nothing was changed/);
assert.match(lowRamUndo, /Set-Service -Name 'SysMain' -StartupType \$type/);
assert.ok(TWEAK_REGISTRY.some(tweak => tweak.id === "MemLowRamCompression" && tweak.safety === "safe"));

// The installer carries exactly the scripts built here (a stale bundle would ship the old tweak).
const bundledScripts = JSON.parse(readFileSync(new URL("../src-tauri/resources/native-tweak-scripts.json", import.meta.url), "utf8")) as Record<string, string>;
for (const id of ["CodDefenderExclusion", "MemLowRamCompression"]) {
  assert.equal(bundledScripts[id], buildSingleTweakPowerShell(id, buildSafeWindowsCommandOverride(id)), `${id}: run scripts/sync-reviewed-native-scripts.ts`);
}

// Presets: under 32 GB the new tweak is included and nothing that switches compression or SysMain off is.
const compressionOffIds = [
  "DisableMemoryCompression", "MemDisableCompression", "FiveMDisableMemCompression", "DisableMMAgentMemoryCompression",
  "MemDisableSuperfetch", "ServiceSysMain", "ProcSvc_SysMain", "IGpu_DisableSysMain",
];
const retiredSysMainPrefetchIds = [
  "DisablePrefetch", "MemDisableSuperfetch", "ServiceSysMain", "ProcSvc_SysMain", "IGpu_DisableSysMain",
];
const sixteenGbPc = { gpuVendor: "nvidia", gpuName: "GeForce RTX 5060", cpuBrand: "intel", cpuLabel: "Core i5-14400F", cpuCores: 10, osVersion: "win11" } as const;
const sixteenGbPreset = buildSafePreset({ ...sixteenGbPc, ramGB: 16 }, "fps", ["DisableMemoryCompression", "MemDisableCompression"]);
assert.ok(sixteenGbPreset.core.includes("MemLowRamCompression"), "a 16 GB PC gets the low-RAM compression tweak");
for (const id of compressionOffIds) {
  assert.ok(!sixteenGbPreset.core.includes(id) && !sixteenGbPreset.expert.includes(id), `${id} is not for a 16 GB PC`);
}
for (const id of ["DisableMemoryCompression", "MemDisableCompression"]) {
  assert.match(sixteenGbPreset.blocked.find(row => row.id === id)?.reason ?? "", /^Not for this PC — it has 16 GB of RAM/, `${id} must say why it is left out`);
}
for (const id of retiredSysMainPrefetchIds) {
  assert.ok(!sixteenGbPreset.core.includes(id) && !sixteenGbPreset.expert.includes(id), `${id} stays retired on a 16 GB PC`);
}
const thirtyTwoGbPreset = buildSafePreset({ ...sixteenGbPc, ramGB: 32 }, "fps");
assert.ok(!thirtyTwoGbPreset.core.includes("MemLowRamCompression"), "32 GB and more: the low-RAM tweak is left out");
for (const id of retiredSysMainPrefetchIds) {
  assert.ok(!thirtyTwoGbPreset.core.includes(id) && !thirtyTwoGbPreset.expert.includes(id), `${id} stays retired at 32 GB too`);
}
assert.ok(RETIRED_TWEAK_IDS.has("DisablePrefetch"), "Prefetch changes are retired");
assert.ok(!NATIVE_TWEAK_ID_SET.has("DisablePrefetch"), "the Windows executor no longer accepts the retired Prefetch action");
for (const id of retiredSysMainPrefetchIds) {
  assert.ok(RETIRED_TWEAK_IDS.has(id), `${id} is globally retired`);
}
const retiredOptInPreset = buildSafePreset({ ...sixteenGbPc, ramGB: 32 }, "fps", retiredSysMainPrefetchIds);
for (const id of retiredSysMainPrefetchIds) {
  assert.ok(!retiredOptInPreset.core.includes(id) && !retiredOptInPreset.expert.includes(id), `${id} cannot be restored through explicit opt-in`);
  assert.match(retiredOptInPreset.blocked.find(row => row.id === id)?.reason ?? "", /^retired/);
}
const routesSource = readFileSync(new URL("../server/routes.ts", import.meta.url), "utf8");
for (const id of retiredSysMainPrefetchIds) {
  assert.doesNotMatch(routesSource, new RegExp(`^\\s*${id}:`, "m"), `${id} has no generated PowerShell action`);
}
assert.doesNotMatch(routesSource.match(/ProcSvc_ApplyAll:\s*`([^`]*)`/)?.[1] ?? "", /SysMain/, "Apply All must leave SysMain unchanged");
const processOptimizerServices = routesSource.match(/\$allServices\s*=\s*@\(([\s\S]*?)\n\)/)?.[1] ?? "";
assert.doesNotMatch(processOptimizerServices, /SysMain/, "the process optimizer must not stop or change SysMain");
const largePageHeapAction = routesSource.match(/RegistryLargePageHeap:\s*`([^`]*)`/)?.[1] ?? "";
assert.doesNotMatch(largePageHeapAction, /PrefetchParameters|EnablePrefetcher|EnableSuperfetch/, "the cache-hint action must not write Prefetch settings");
const unknownRamPreset = buildSafePreset(sixteenGbPc, "fps");
assert.ok(!unknownRamPreset.core.includes("MemLowRamCompression"), "RAM size unknown: the low-RAM tweak is left out");
for (const dnsId of ["NetDNSGoogle", "NetDNSQuad9"]) {
  assert.ok(!unknownRamPreset.core.includes(dnsId) && !unknownRamPreset.expert.includes(dnsId), `${dnsId} remains a manual DNS choice`);
}

const ryzen = buildSafeWindowsCommandOverride("FiveM3500PerfPlan");
    assert.ok(ryzen);
    // The 3500 action now creates/selects the verified custom Opti Gods plan,
    // rather than silently swapping the user back to a stock plan.
    assert.equal(ryzen, buildSafeWindowsCommandOverride("SetHighPerformancePlan"));
    assert.match(ryzen, /Opti Gods|OptiGods/);
    assert.match(ryzen, /\/setactive \$plan/);
    assert.match(ryzen, /\/getactivescheme/);
    assert.match(ryzen, /\/duplicatescheme \$source/);
    assert.doesNotMatch(ryzen, /\/duplicatescheme \$template \$plan/);
    assert.match(ryzen, /could not create and identify/);
    assert.match(ryzen, /did not verify the Opti Gods Power Plan as active/);
    assert.doesNotMatch(ryzen, /\[SKIP\].*return/);

    const intel = buildSafeWindowsCommandOverride("IntelOldGenPowerOpt");
    assert.ok(intel);
    assert.match(intel, /PROCTHROTTLEMIN/);
    assert.match(intel, /SCHEME_CURRENT/);
    assert.doesNotMatch(intel, /PERFBOOSTMODE|PERFBOOSTPOL|8c5e7fda|893dee8e|bc5038f7/);

    const codPlan = buildSafeWindowsCommandOverride("Cod3500PowerPlan");
    assert.ok(codPlan);
    assert.match(codPlan, /SCHEME_CURRENT/);
    assert.doesNotMatch(codPlan, /8c5e7fda|893dee8e|bc5038f7/);
    // Windows translates the powercfg labels, so the current value is read by position, not by English text.
    for (const command of [intel, codPlan]) {
      assert.doesNotMatch(command, /Current AC Power Setting Index/);
      assert.match(command, /function Get-OgAcValue/);
    }
    // An Undo that restores nothing stops with an error instead of printing "Undo complete".
    for (const id of ["IntelOldGenPowerOpt", "Cod3500PowerPlan", "CpuIdleMin100", "CpuBoostModeAggressive", "AmdCpuPowerPinMax", "AmdCpuCStatePolicy", "CpuEppPerformance", "CpuFastRampUp", "CpuActiveCooling"]) {
      const undo = getTweakUndoEntry(id)?.commands.join("\n") ?? "";
      assert.match(undo, /\[NOT UNDONE\]/, id + " undo must say when nothing was restored");
      assert.match(undo, /throw 'Nothing was undone/, id + " undo must stop when nothing was restored");
    }

    const nvidia = buildSafeWindowsCommandOverride("EnableNvidiaMSIPro");
    assert.ok(nvidia);
    const adapterGuard = nvidia.indexOf("if ($nvidia.Count -ne 1)");
    const firstRegistryWrite = nvidia.indexOf("Set-ItemProperty");
    assert.ok(adapterGuard >= 0 && firstRegistryWrite > adapterGuard);
    assert.match(nvidia, /exactly one active PCI NVIDIA display adapter/);
    assert.ok(nvidia.includes("PCI\\\\VEN_10DE&"), "MSI target must be one physical PCI NVIDIA adapter");
    assert.match(nvidia, /No registry values were changed/);
    assert.doesNotMatch(nvidia, /if ($active.Count -ne 1)/);
    assert.equal(buildSafeWindowsCommandOverride("CodDirectXQueue"), undefined);

    const searchIndexer = buildSafeWindowsCommandOverride("DisableSearchIndexing");
assert.ok(searchIndexer);
assert.match(searchIndexer, /Set-Service -Name 'WSearch' -StartupType Disabled -ErrorAction Stop/);
assert.match(searchIndexer, /Stop-Service -Name 'WSearch' -Force -ErrorAction Stop/);
assert.match(searchIndexer, /wait for the service to settle and try again/);
assert.match(searchIndexer, /unsupported startup mode/);
assert.match(searchIndexer, /StartMode -ne 'Disabled'/);
assert.match(searchIndexer, /Original WSearch startup mode and state were restored/);
assert.match(searchIndexer, /Not for this system: Windows Search \(WSearch\) is not installed/);
assert.ok(NATIVE_TWEAK_ID_SET.has("DisableSearchIndexing"));
assert.ok(MANUAL_ONLY_TWEAK_IDS.has("DisableSearchIndexing"));
assert.equal(TWEAK_REGISTRY.find(tweak => tweak.id === "DisableSearchIndexing")?.safety, "aggressive");
const autoPreset = buildSafePreset({ gpuVendor: "unknown" }, "balanced");
assert.ok(!autoPreset.core.includes("DisableSearchIndexing"));
assert.ok(!autoPreset.expert.includes("DisableSearchIndexing"));
const nvidiaAutoPreset = buildSafePreset(
  { gpuVendor: "nvidia", gpuName: "GeForce RTX 3060", cpuBrand: "amd", cpuLabel: "Ryzen 5 3500", cpuCores: 6 },
  "balanced",
);
const nvidiaAutoIds = [...nvidiaAutoPreset.core, ...nvidiaAutoPreset.expert];
for (const id of ["NvidiaDisableOverlay", "NvidiaDisableShadowPlay", "FiveMFixNvidiaOverlay"]) {
  assert.ok(!nvidiaAutoIds.includes(id), `${id} should never be in an automatic NVIDIA preset`);
}
const optedPreset = buildSafePreset({ gpuVendor: "unknown" }, "balanced", ["DisableSearchIndexing"]);
assert.ok(!optedPreset.core.includes("DisableSearchIndexing"));
assert.ok(!optedPreset.expert.includes("DisableSearchIndexing"));
assert.ok(optedPreset.blocked.some(row => row.id === "DisableSearchIndexing"));

const hagsIds = [
  "CodDisableHAGS",
  "FiveM1060DisableHAGS",
  "FiveM1650DisableHAGS",
  "FiveM1650HAGSOffPack",
  "EnableHAGS",
  "FiveM5060EnableHAGS",
  "IGpu_DisableHAGSForIGpu",
  "Lap_DisableHAGS",
];
const hagsPreset = buildSafePreset(
  {
    gpuVendor: "nvidia",
    gpuName: "GTX 1650 SUPER",
    cpuBrand: "amd",
    cpuLabel: "Ryzen 5 3500",
    cpuCores: 6,
    ramGB: 32,
    osVersion: "win10",
  },
  "fps",
  hagsIds,
);
for (const id of hagsIds) {
  assert.ok(MANUAL_ONLY_TWEAK_IDS.has(id), `${id} must be manual-only`);
  assert.ok(!hagsPreset.core.includes(id), `${id} must not be auto-applied`);
  assert.ok(!hagsPreset.expert.includes(id), `${id} must not be auto-applied as an expert tweak`);
}

const nativeSafe = readFileSync(new URL("../src-tauri/src/commands/desktop_safe_overrides.rs", import.meta.url), "utf8");
assert.match(nativeSafe, /Get-PnpDevice -PresentOnly -Class Display/);
assert.match(nativeSafe, /physical.Count -ne 1/);
assert.match(nativeSafe, /MSISupported -Value 1/);
assert.match(nativeSafe, /DevicePriority -Value 3/);
assert.match(nativeSafe, /existing Disabled setting was preserved/);
assert.match(nativeSafe, /Disk Cleanup is already open/);
assert.doesNotMatch(nativeSafe, /sagerun|Temporary Internet Files/);
assert.match(nativeSafe, /server-cache','server-cache-priv/);
assert.doesNotMatch(nativeSafe, /Remove-Item.*DigitalEntitlements|Remove-Item.*Social Club|FiveM\.app\\cache\\\*/);
assert.match(nativeSafe, /cached logins were not deleted/);
for (const id of ["WinTitusDiskCleanup", "FiveMCacheClear", "FiveMFixProductId", "OpenMsiUtilityPro"]) {
  assert.ok(MANUAL_ONLY_TWEAK_IDS.has(id), `${id} must stay out of automatic batches`);
}
console.log("Windows command source-guard checks passed.");