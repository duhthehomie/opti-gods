import { readFileSync, writeFileSync } from "node:fs";
import { buildSingleTweakPowerShell } from "../server/native-script-delivery";
import { buildNativeBatchCommandFix } from "../server/native-batch-command-fixes";
import { buildSafeWindowsCommandOverride } from "../server/windows-tweak-commands";
import { PRO_VALIDATION_COMMANDS } from "../server/pro-validation-commands";
import { CPU_POWER_TWEAKS, buildCpuPowerCommand } from "../server/cpu-power-tweaks";
import { RETIRED_CPU_TWEAK_IDS } from "../shared/cpu-topology";
import ts from "typescript";

// Fixed reviewed scope. Use the same checked runtime as authenticated server
// delivery; every bundled action still requires live native Pro authorization.
const file = new URL("../src-tauri/resources/native-tweak-scripts.json", import.meta.url);
const scripts = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
const RETIRED_CPU_BUNDLE_IDS = Array.from(RETIRED_CPU_TWEAK_IDS);
const additions = ["DisableCoreParking", "Win11ParkingCoreOverride", "Win11ProcessorIdleMin", "su_chrome", "FiveMSteamOverlayOff", "Win11Widgets", "ProcSvc_cbdhsvc", "ProcSvc_OneSyncSvc", "ProcSvc_ApplyAll", "WinTitusAdobeBlock", "WinTitusEdgeRemove", "WinTitusServicesManual", "CodDefenderExclusion",
  // 5.2.214: the three FiveM power-plan buttons run one CPU-neutral plan step.
  "FiveM3500PerfPlan", "FiveM5600PowerPlan", "FiveMIntel14PowerPlan",
  // 5.2.214: the two processor-state tweaks now save the earlier values for Undo.
  "IntelOldGenPowerOpt", "Cod3500PowerPlan",
  // 5.2.214: CPU tweaks retired by the audit. Bundled so an older website can never serve their old commands to this build.
  ...RETIRED_CPU_BUNDLE_IDS,
  // 5.2.214: network audit. These adapter settings now pick physical adapters, read the value back and report an
  // adapter whose driver lacks the setting. Bundled so an older website can never serve the earlier unchecked commands.
  "NetRSSQueues", "FiveMEnableRSS", "NetDisableLargeSendOffload", "FiveMDisableLSO", "CodDisableLSO", "NetInterruptModeration", "NetAdapterPowerSave", "Lap_Net_WiFiPerfMode"];
const routes = ts.createSourceFile("routes.ts", readFileSync(new URL("../server/routes.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const originalCommands = new Map<string, string>();
function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "TWEAK_COMMANDS" && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
    for (const property of node.initializer.properties) {
      if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && ts.isNoSubstitutionTemplateLiteral(property.initializer)) {
        originalCommands.set(property.name.text, property.initializer.text);
      }
    }
  }
  ts.forEachChild(node, visit);
}
visit(routes);
for (const id of additions) {
  const command = originalCommands.get(id);
  if (!command) throw new Error(`Missing reviewed source command: ${id}`);
  const corrected = buildSafeWindowsCommandOverride(id) ?? buildNativeBatchCommandFix(id, command);
  if (!corrected) throw new Error(`Missing logged command correction: ${id}`);
  scripts[id] = buildSingleTweakPowerShell(id, corrected);
}
// RSS Tuning stores the checked RSS step itself, so it has no logged correction. Bundle the same step the two RSS
// aliases above run, so all three stay identical.
{
  const command = buildNativeBatchCommandFix("NetRSSQueues", originalCommands.get("NetRSSQueues") ?? "");
  if (!command) throw new Error("Missing checked RSS command.");
  scripts.NetRSSTuning = buildSingleTweakPowerShell("NetRSSTuning", command);
}
// The CPU power-setting tweaks are bundled: each saves the previous value and
// reads the new one back from powercfg before success. 5.2.214 adds boost mode
// and the two processor-state tweaks, which the live website still serves unchecked.
for (const id of Object.keys(CPU_POWER_TWEAKS)) {
  const command = buildCpuPowerCommand(id);
  if (!command) throw new Error(`Missing CPU power command: ${id}`);
  scripts[id] = buildSingleTweakPowerShell(id, command);
}
// 5.2.211: the under-32 GB memory compression tweak is new, so the live website
// does not serve it yet. It is bundled and reads the service and setting back.
{
  const command = buildSafeWindowsCommandOverride("MemLowRamCompression");
  if (!command) throw new Error("Missing low-RAM memory compression command.");
  scripts.MemLowRamCompression = buildSingleTweakPowerShell("MemLowRamCompression", command);
}
// Keep the exact build-time allowlist aligned; never weaken or bypass it.
// Cache refresh is individually reviewed and still requires live Pro authorization.
// Bundle it so an older website cannot reintroduce the obsolete all-locked error.
scripts.DirectXFiveMCacheRefresh = buildSingleTweakPowerShell(
  "DirectXFiveMCacheRefresh",
  PRO_VALIDATION_COMMANDS.DirectXFiveMCacheRefresh,
);
const buildSource = readFileSync(new URL("../src-tauri/build.rs", import.meta.url), "utf8");
const requiredLine = buildSource.match(/^\$required = @\(([^)\r\n]+)\)$/m);
if (!requiredLine) throw new Error("Missing build-time reviewed script allowlist.");
const requiredIds = [...requiredLine[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
const missing = requiredIds.filter(id => !(id in scripts));
const unexpected = Object.keys(scripts).filter(id => !requiredIds.includes(id));
if (new Set(requiredIds).size !== requiredIds.length || missing.length || unexpected.length) {
  throw new Error(`Reviewed bundle scope mismatch: missing [${missing}], unexpected [${unexpected}].`);
}
for (const [id, script] of Object.entries(scripts)) {
  if (!script.includes("__OG_RESULT:APPLIED") || !script.includes("__OG_RESULT:SKIPPED")) {
    throw new Error(`Missing checked terminal markers for ${id}.`);
  }
}
writeFileSync(file, JSON.stringify(scripts, null, 2) + "\n");
console.log(`Preserved the original reviewed resources and generated ${additions.length} logged corrections; ${Object.keys(scripts).length} total. No Windows build started.`);
