// Network audit (5.2.214). Keeps the tweak catalogue, the recommendation lists and the script text in line with
// shared/network-tweak-facts.ts:
//   * every network tweak has a documented protocol, layer, effect and a way to check that effect;
//   * a tweak without a measured effect on game traffic is a manual choice: no recommendation, preset or list adds it;
//   * no row and no script message promises lower ping, and none quotes a millisecond or percentage figure;
//   * DNS rows say they are about name lookups, the QoS row says it depends on the router;
//   * adapter settings (RSS, Large Send Offload, interrupt moderation, ...) are checked on the hardware, read back,
//     reported when the driver lacks them, and have an undo.
// Run: npx tsx scripts/test-network-claims.ts
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { buildScript } from "../server/routes";
import { buildNativeBatchCommandFix } from "../server/native-batch-command-fixes";
import { getTweakUndoEntry } from "../server/tweak-undo-map";
import { freeUndoCommand } from "../server/free-tweak-undo";
import { NETWORK_TWEAK_FACTS, NETWORK_TWEAK_FACT_BY_ID, MANUAL_ONLY_NETWORK_TWEAK_IDS } from "../shared/network-tweak-facts";
import { MANUAL_ONLY_TWEAK_IDS } from "../shared/manual-only-tweak-ids";
import { RETIRED_TWEAK_IDS } from "../shared/retired-tweak-ids";
import { buildSafePreset, FORBIDDEN_AUTO_TWEAKS, type PresetGoal, type PresetHardware } from "../shared/preset-builder";
import { TWEAK_REGISTRY } from "../client/src/lib/tweak-registry";
import { computeSmartRecs } from "../client/src/lib/smart-recommendations";
import { classifyGpu, type GpuEntry, type HardwareInfo } from "../client/src/hooks/use-hardware-info";
import type { OsInfo } from "../client/src/hooks/use-os-detection";

let passed = 0;
const failed: string[] = [];
function test(name: string, run: () => void) {
  try { run(); passed++; console.log(`  ok    ${name}`); }
  catch (e) { failed.push(name); console.log(`  FAIL  ${name}\n        ${String((e as Error)?.message ?? e).split("\n").join("\n        ")}`); }
}
/** Collects every problem instead of stopping at the first, so one run shows the whole list. */
function noProblems(problems: string[]) {
  assert.equal(problems.length, 0, `${problems.length} problem(s):\n${problems.slice(0, 40).join("\n")}`);
}

const ROOT = process.cwd();
const MANUAL = MANUAL_ONLY_NETWORK_TWEAK_IDS;
const FORBIDDEN = new Set<string>(FORBIDDEN_AUTO_TWEAKS as readonly string[]);
/** A network tweak that nothing automatic may add: manual-only, or already blocked from automatic sets. */
const notAutomatic = (id: string) => MANUAL.has(id) || (NETWORK_TWEAK_FACT_BY_ID.has(id) && FORBIDDEN.has(id));

// ── Promise wording ──────────────────────────────────────────────────────────
const PROMISE = /\b(lower|lowers|lowered|reduce|reduces|reduced|reducing|improve|improves|improved|improving|better|faster|eliminate|eliminates|fix|fixes|boost|boosts|boosted|optimi[sz]e[sd]?|stabili[sz]e[sd]?|smoother)\b/i;
const TOPIC = /\b(ping|input delay|input lag|latency|jitter|packet loss|desync|rubber[- ]?banding|lag|rtt)\b/i;
const NEGATION = /\b(not|no|never|cannot|nothing|neither|nor|without)\b|n't\b/i;
const MILLISECONDS = /\b\d+(\.\d+)?\s?(ms|[µμ]s)\b/i;
const PERCENT = /\b[1-9]\d*(\.\d+)?\s?%/;

/** Problems in a piece of user-facing text: a figure, or a promise about ping/latency that is not negated. */
function claimProblems(text: string, where: string): string[] {
  const problems: string[] = [];
  for (const sentence of text.split(/(?<=[.!?;])\s+|\n/)) {
    const s = sentence.trim();
    if (!s) continue;
    if (MILLISECONDS.test(s)) problems.push(`${where}: quotes a millisecond figure: ${s.slice(0, 160)}`);
    if (PERCENT.test(s)) problems.push(`${where}: quotes a percentage: ${s.slice(0, 160)}`);
    if (PROMISE.test(s) && TOPIC.test(s) && !NEGATION.test(s)) problems.push(`${where}: promises a ping or latency gain: ${s.slice(0, 160)}`);
  }
  return problems;
}

// ── Script text per tweak (the same function the download routes call) ───────
function sourceFiles(dir: string, exts: string[]): string[] {
  return readdirSync(dir).flatMap(f => {
    if (f === "node_modules" || f === "generated") return [];
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sourceFiles(p, exts) : exts.some(e => p.endsWith(e)) ? [p] : [];
  });
}
const serverAndShared = ["server", "shared"].flatMap(d => sourceFiles(join(ROOT, d), [".ts"])).map(p => readFileSync(p, "utf8"));
const candidateIds = [...new Set([
  ...serverAndShared.flatMap(s => [...s.matchAll(/^\s*["']?([A-Za-z][A-Za-z0-9_]*)["']?\s*:/gm)].map(m => m[1])),
  ...NETWORK_TWEAK_FACTS.map(f => f.id),
  ...TWEAK_REGISTRY.map(t => t.id),
])];
/** One part of the script per tweak that has a command: the wrapper plus the command text. */
const scriptBlocks = new Map<string, string>();
{
  const script = buildScript(candidateIds);
  const end = script.indexOf("TWEAKS APPLIED");
  for (const part of (end > 0 ? script.slice(0, end) : script).split(/^(?=Write-Host "\[>>\] )/m).slice(1)) {
    const id = /^Write-Host "\[>>\] ([A-Za-z0-9_]+)\.\.\."/.exec(part)?.[1];
    if (id) scriptBlocks.set(id, part);
  }
}
/** The command text inside a block, without the shared wrapper lines. */
function commandOf(id: string): string | undefined {
  const block = scriptBlocks.get(id);
  if (!block) return undefined;
  const from = block.indexOf("$ogOutput = @(& {");
  const to = block.lastIndexOf("} 6>&1)");
  return from >= 0 && to > from ? block.slice(from + "$ogOutput = @(& {".length, to) : block;
}

// ── Hardware used for the recommendation runs ────────────────────────────────
const win11: OsInfo = { os: "Windows 11 Pro", displayName: "Windows 11 Pro (23H2)", isWindows: true, isWindows11: true, isWindows10: false, build: "22631", loading: false };
const win10: OsInfo = { os: "Windows 10 Pro", displayName: "Windows 10 Pro (22H2)", isWindows: true, isWindows11: false, isWindows10: true, build: "19045", loading: false };
function makeHw(gpuNames: string[], overrides: Partial<HardwareInfo> = {}): HardwareInfo {
  const gpus: GpuEntry[] = gpuNames.map(classifyGpu);
  const primary = gpus.find(g => !g.isIntegrated) ?? gpus[0];
  const amdGpus = gpus.filter(g => g.vendor === "amd");
  const isNvidia = gpus.some(g => g.vendor === "nvidia");
  const hasDiscreteGpu = gpus.some(g => !g.isIntegrated && g.vendor !== "unknown");
  const hasIntegratedGpu = gpus.some(g => g.isIntegrated);
  return {
    cpuCores: 16, cpuPhysicalCores: 8, cpuLabel: "Test CPU", ramGB: 32, ramLabel: "32 GB", ramNote: "test",
    gpuName: primary?.name || "Unknown", gpuVendor: primary?.vendor || "", gpus,
    isNvidia, isAMD: amdGpus.length > 0, isAmd: amdGpus.length > 0, isIntel: gpus.some(g => g.vendor === "intel"),
    nvidiaIsLowEnd: false, nvidiaIsRTX: isNvidia,
    isAmdGpu: amdGpus.some(g => !g.isIntegrated), isAmdApu: amdGpus.some(g => g.isIntegrated),
    hasDiscreteGpu, hasIntegratedGpu, isHybridGpu: hasDiscreteGpu && hasIntegratedGpu,
    cpuBrand: "intel", isRyzen: false, isIntelCore: true, cpuGeneration: 12,
    isLaptop: false, resolution: "1920x1080", loading: false, scanned: true,
    ...overrides,
  } as HardwareInfo;
}
const ryzen = { cpuBrand: "amd", isRyzen: true, isIntelCore: false } as Partial<HardwareInfo>;
const smartRigs: { label: string; hw: HardwareInfo }[] = [
  { label: "RTX desktop, 32 GB", hw: makeHw(["NVIDIA GeForce RTX 3070"]) },
  { label: "GTX 1650 Super + Ryzen 5 3500", hw: makeHw(["NVIDIA GeForce GTX 1650 SUPER"], { ...ryzen, cpuCores: 6, cpuPhysicalCores: 6, cpuLabel: "AMD Ryzen 5 3500", nvidiaIsLowEnd: true, nvidiaIsRTX: false }) },
  { label: "RTX 5060 + i5-14400F, 16 GB", hw: makeHw(["NVIDIA GeForce RTX 5060"], { cpuCores: 16, cpuPhysicalCores: 10, cpuLabel: "Intel Core i5-14400F", cpuGeneration: 14, ramGB: 16, ramLabel: "16 GB" }) },
  { label: "Radeon desktop", hw: makeHw(["AMD Radeon RX 6700 XT"], { ...ryzen, cpuLabel: "AMD Ryzen 7 5800X" }) },
  { label: "Intel Arc desktop", hw: makeHw(["Intel(R) Arc(TM) A750 Graphics"]) },
  { label: "Vega 8 desktop, 8 GB", hw: makeHw(["AMD Radeon(TM) Vega 8 Graphics"], { ...ryzen, cpuCores: 4, cpuPhysicalCores: 4, cpuLabel: "AMD Ryzen 3 2200G", ramGB: 8, ramLabel: "8 GB" }) },
  { label: "Intel laptop, 8 GB", hw: makeHw(["Intel(R) UHD Graphics"], { isLaptop: true, cpuCores: 8, cpuPhysicalCores: 4, ramGB: 8, ramLabel: "8 GB" }) },
  { label: "Hybrid laptop (Iris Xe + RTX 3050)", hw: makeHw(["Intel(R) Iris(R) Xe Graphics", "NVIDIA GeForce RTX 3050 Laptop GPU"], { isLaptop: true, ramGB: 16, ramLabel: "16 GB" }) },
  { label: "AMD laptop (Radeon 680M)", hw: makeHw(["AMD Radeon(TM) 680M"], { ...ryzen, isLaptop: true, cpuLabel: "AMD Ryzen 7 6800H", ramGB: 16, ramLabel: "16 GB" }) },
];
const presetRigs: { label: string; hw: PresetHardware }[] = [
  { label: "RTX desktop", hw: { gpuVendor: "nvidia", gpuName: "RTX 3070", cpuBrand: "amd", cpuLabel: "Ryzen 5 5600X", cpuCores: 12, ramGB: 32, osVersion: "win11", isLaptop: false, hasDiscreteGpu: true } },
  { label: "GTX 1650 Super", hw: { gpuVendor: "nvidia", gpuName: "GTX 1650 SUPER", cpuBrand: "amd", cpuLabel: "Ryzen 5 3500", cpuCores: 6, ramGB: 32, osVersion: "win10", isLaptop: false, hasDiscreteGpu: true } },
  { label: "Radeon desktop", hw: { gpuVendor: "amd", gpuName: "RX 6700 XT", cpuBrand: "amd", cpuLabel: "Ryzen 7 5800X", cpuCores: 16, ramGB: 16, osVersion: "win11", isLaptop: false, hasDiscreteGpu: true } },
  { label: "Intel laptop", hw: { gpuVendor: "intel", gpuName: "UHD 770", cpuBrand: "intel", cpuLabel: "i5-1240P", cpuCores: 16, ramGB: 8, osVersion: "win11", isLaptop: true, hasDiscreteGpu: false } },
  { label: "NVIDIA laptop", hw: { gpuVendor: "nvidia", gpuName: "RTX 3050 Laptop GPU", cpuBrand: "intel", cpuLabel: "i7-12700H", cpuCores: 20, ramGB: 16, osVersion: "win10", isLaptop: true, hasDiscreteGpu: true } },
] as { label: string; hw: PresetHardware }[];
const GOALS: PresetGoal[] = ["balanced", "fps", "latency", "stability"];

// ── String-ID lists in the source ────────────────────────────────────────────
/** Every array literal that holds only quoted strings, with the name it is assigned to. Hand-written: no regular expression runs over a whole file. */
function stringArrays(src: string): { name: string; at: number; ids: string[] }[] {
  const out: { name: string; at: number; ids: string[] }[] = [];
  let i = 0;
  while (i < src.length) {
    if (src[i] !== "[") { i++; continue; }
    let j = i + 1, ok = true;
    const ids: string[] = [];
    while (j < src.length) {
      const c = src[j];
      if (c === " " || c === "\t" || c === "\r" || c === "\n" || c === ",") j++;
      else if (c === "/" && src[j + 1] === "/") { const k = src.indexOf("\n", j); j = k < 0 ? src.length : k; }
      else if (c === '"' || c === "'") {
        const k = src.indexOf(c, j + 1);
        if (k < 0 || src.slice(j, k).includes("\n")) { ok = false; break; }
        ids.push(src.slice(j + 1, k)); j = k + 1;
      }
      else if (c === "]") break;
      else { ok = false; break; }
    }
    if (ok && j < src.length && ids.length) { out.push({ name: nameBefore(src, i), at: i, ids }); i = j + 1; }
    else i++;
  }
  return out;
}
/** The constant or property an array literal is assigned to, or "(anonymous)". */
function nameBefore(src: string, at: number): string {
  let head = src.slice(Math.max(0, at - 160), at).trimEnd();
  const setAt = head.lastIndexOf("new Set");
  if (setAt >= 0) {
    const rest = head.slice(setAt + "new Set".length);
    if (rest === "(" || (rest.startsWith("<") && rest.endsWith(">(") && !rest.includes("\n"))) head = head.slice(0, setAt).trimEnd();
  }
  if (!head.endsWith("=") && !head.endsWith(":")) return "(anonymous)";
  head = head.slice(0, -1).trimEnd();
  const line = head.slice(head.lastIndexOf("\n") + 1);
  const typed = line.lastIndexOf(":");          // NAME: ReadonlySet<string> =
  const left = (typed >= 0 ? line.slice(0, typed) : line).trimEnd();
  let start = left.length;
  while (start > 0 && /[A-Za-z0-9_]/.test(left[start - 1])) start--;
  return left.slice(start) || "(anonymous)";
}
/** Lists that describe the catalogue (what exists, what the app is able to run), not what gets switched on. */
const CATALOGUE_LISTS: { file: RegExp; name: RegExp; why: string }[] = [
  { file: /^client\/src\/pages\/[a-z0-9-]+\.tsx$/, name: /^ALL_[A-Z0-9_]+_IDS$/, why: "every toggle a page shows; used for counts" },
  { file: /^client\/src\/pages\/registry\.tsx$/, name: /^\(anonymous\)$/, why: "the rows one section of the Registry page shows" },
  { file: /^client\/src\/lib\/smart-recommendations\.ts$/, name: /^CATCH_ALL_EXCLUDED$/, why: "IDs the catch-all sweep must skip" },
  { file: /^shared\/native-tweak-ids\.ts$/, name: /^(NATIVE_TWEAK_IDS|FREE_EXTRA_TWEAK_IDS)$/, why: "what the Windows app can run and what the free allowance accepts" },
  { file: /^shared\/preset-builder\.ts$/, name: /^FORBIDDEN_AUTO_TWEAKS$/, why: "IDs blocked from automatic sets" },
  { file: /^shared\/network-tweak-facts\.ts$/, name: /^ALREADY_FORBIDDEN$/, why: "IDs blocked from automatic sets" },
  { file: /^server\/tweak-undo-map\.ts$/, name: /^\(anonymous\)$/, why: "pairs of IDs that share one undo" },
];

// ── Settings that count as a network write ───────────────────────────────────
const NETWORK_WRITES = [
  "NetworkThrottlingIndex", "TcpAckFrequency", "TCPNoDelay", "TcpDelAckTicks", "Tcp1323Opts", "TcpTimestampOpt",
  "netsh int tcp set", "netsh interface tcp set", "netsh int ip set", "netsh int ipv4 set", "netsh interface ipv4 set",
  "Set-NetTCPSetting", "Set-NetOffloadGlobalSetting", "Set-NetIPInterface",
  "Set-DnsClientServerAddress", "MaxCacheTtl", "MaxNegativeCacheTtl",
  "Set-NetAdapterRss", "Enable-NetAdapterRss", "Disable-NetAdapterRss", "Set-NetAdapterAdvancedProperty",
  "Disable-NetAdapterLso", "Set-NetAdapterLso", "Disable-NetAdapterPowerManagement",
  "DefaultReceiveWindow", "DefaultSendWindow", "NonBestEffortLimit", "New-NetQosPolicy", "netsh qos",
  "teredo", "DisabledComponents", "PnPCapabilities", "DisablePeerToPeer", "Services\\Ndu",
].map(s => s.toLowerCase());
/**
 * Commands that touch one of those settings without being a network tweak of their own. Each needs a reason.
 * A new entry here is a decision, not a formality: the default answer for a new network write is a fact entry.
 */
const NETWORK_WRITE_EXEMPT: Record<string, string> = {
  game_cs2: "runs the same checked per-adapter step as ActiveAdapterTcpLatency (active physical adapter, backup, readback), which is documented",
};

console.log(`Network claims (${NETWORK_TWEAK_FACTS.length} documented tweaks, ${MANUAL.size} manual-only, ${scriptBlocks.size} commands in the script)`);

test("every documented tweak names its protocol, layer, change, effect and a way to check it", () => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const f of NETWORK_TWEAK_FACTS) {
    if (seen.has(f.id)) problems.push(`${f.id}: listed twice`);
    seen.add(f.id);
    for (const key of ["protocol", "layer", "changes", "canAffect", "check", "title", "plainEnglish", "description"] as const) {
      if (!f[key] || f[key].trim().length < 3) problems.push(`${f.id}: ${key} is empty`);
    }
    if (f.check.trim().length < 30) problems.push(`${f.id}: the check is too short to follow: ${f.check}`);
  }
  noProblems(problems);
  assert.ok(NETWORK_TWEAK_FACTS.length >= 40, "the fact list shrank");
});

test("every network row in the catalogue is documented, and its text is the documented text", () => {
  // Rows filed under "network" that change storage, memory or interrupt settings, not the network.
  const notNetwork = new Set(["RegistryNTFSOptimize", "RegistryIOPageLock", "RegistryDPCLatency", "RegistryLargePageHeap"]);
  const problems: string[] = [];
  let matched = 0;
  for (const row of TWEAK_REGISTRY) {
    const fact = NETWORK_TWEAK_FACT_BY_ID.get(row.id);
    if (!fact) {
      if (row.category === "network" && !notNetwork.has(row.id)) problems.push(`${row.id}: a network row with no entry in shared/network-tweak-facts.ts`);
      continue;
    }
    matched++;
    if (row.title !== undefined && row.title !== fact.title) problems.push(`${row.id}: title differs: ${row.title}`);
    if (row.plainEnglish !== fact.plainEnglish) problems.push(`${row.id}: plain-English text differs: ${row.plainEnglish}`);
    if (row.description !== undefined && row.description !== fact.description) problems.push(`${row.id}: description differs: ${row.description.slice(0, 120)}`);
  }
  noProblems(problems);
  assert.ok(matched >= 35, `only ${matched} documented tweaks were found in the catalogue`);
});

test("no documented text quotes a figure or promises lower ping", () => {
  const problems: string[] = [];
  for (const f of NETWORK_TWEAK_FACTS) {
    for (const key of ["title", "plainEnglish", "description", "canAffect", "check"] as const) problems.push(...claimProblems(f[key], `${f.id} ${key}`));
  }
  for (const row of TWEAK_REGISTRY) {
    if (row.category !== "network" && !NETWORK_TWEAK_FACT_BY_ID.has(row.id)) continue;
    for (const text of [row.title, row.plainEnglish, row.description, row.warning]) if (text) problems.push(...claimProblems(text, `catalogue row ${row.id}`));
  }
  noProblems(problems);
});

test("no script message for a network tweak quotes a figure or promises lower ping", () => {
  const problems: string[] = [];
  let checked = 0;
  for (const f of NETWORK_TWEAK_FACTS) {
    const command = commandOf(f.id);
    if (!command) continue;
    checked++;
    // Only quoted text reaches the user; the code around it is not a claim.
    for (const m of command.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)) problems.push(...claimProblems(m[1] ?? m[2] ?? "", `${f.id} script message`));
  }
  noProblems(problems);
  assert.ok(checked >= 35, `only ${checked} network tweaks have a command in the script`);
});

test("manual-only network tweaks are in the shared manual-only set and are not marked recommended", () => {
  const problems: string[] = [];
  for (const id of MANUAL) if (!MANUAL_ONLY_TWEAK_IDS.has(id)) problems.push(`${id}: missing from MANUAL_ONLY_TWEAK_IDS`);
  for (const row of TWEAK_REGISTRY) {
    if (!notAutomatic(row.id)) continue;
    if (row.recommended === true) problems.push(`${row.id}: recommended: true`);
    if (row.badge && /recommended/i.test(row.badge)) problems.push(`${row.id}: badge ${row.badge}`);
    if (row.impact === "HIGH") problems.push(`${row.id}: impact HIGH`);
  }
  for (const f of NETWORK_TWEAK_FACTS) {
    if (!f.recommended && !/manual choice/i.test(f.description)) problems.push(`${f.id}: the description does not say it is a manual choice`);
  }
  noProblems(problems);
  assert.ok(MANUAL.size >= 30, "the manual-only list shrank");
});

test("Smart Recommendations never add a manual-only network tweak, on any test PC", () => {
  const problems: string[] = [];
  for (const { label, hw } of smartRigs) for (const os of [win11, win10]) {
    const recs = computeSmartRecs(hw, os);
    assert.ok(recs.ids.size > 10, `${label}: only ${recs.ids.size} recommendations, the test PC is not being read`);
    for (const id of recs.ids) if (notAutomatic(id)) problems.push(`${label}, ${os.os}: recommends ${id}`);
  }
  noProblems(problems);
});

test("AI and admin presets never put a manual-only network tweak in the automatic set", () => {
  const problems: string[] = [];
  for (const { label, hw } of presetRigs) for (const goal of GOALS) {
    const preset = buildSafePreset(hw, goal);
    assert.ok(preset.core.length > 10, `${label}, ${goal}: only ${preset.core.length} tweaks in the preset`);
    for (const id of preset.core) if (notAutomatic(id)) problems.push(`${label}, ${goal}: core contains ${id}`);
    // Asking for one by name must not move it into the automatic set either.
    const asked = buildSafePreset(hw, goal, [...MANUAL]);
    for (const id of asked.core) if (notAutomatic(id)) problems.push(`${label}, ${goal}: opt-in moved ${id} into core`);
  }
  noProblems(problems);
});

test("no list in the source holds a manual-only network tweak, except lists that describe the catalogue", () => {
  const problems: string[] = [];
  let files = 0, lists = 0;
  for (const top of ["client/src", "shared", "server"]) for (const path of sourceFiles(join(ROOT, top), [".ts", ".tsx"])) {
    files++;
    const rel = relative(ROOT, path).split(sep).join("/");
    const src = readFileSync(path, "utf8");
    for (const list of stringArrays(src)) {
      lists++;
      const hits = list.ids.filter(notAutomatic);
      if (!hits.length) continue;
      if (CATALOGUE_LISTS.some(c => c.file.test(rel) && c.name.test(list.name))) continue;
      problems.push(`${rel}:${src.slice(0, list.at).split("\n").length} ${list.name}: ${hits.join(", ")}`);
    }
  }
  noProblems(problems);
  assert.ok(files > 100 && lists > 200, `the scan saw ${files} files and ${lists} lists`);
});

test("the list scanner itself finds a named list, a Set, a property and an inline list", () => {
  const src = [
    `export const PACK_IDS = ["A", "DisableNagle"];`,
    `const quick: ReadonlySet<string> = new Set(["B",`, `  // note`, `  'NetworkThrottling',`, `]);`,
    `const o = { recommended: ["C", "OptimizeTCP"], other: [1, 2] };`,
    `<Bar ids={["D", "NetRSSTuning"]} />`,
  ].join("\n");
  const found = stringArrays(src).map(l => `${l.name}=${l.ids.join("+")}`);
  assert.deepEqual(found, ["PACK_IDS=A+DisableNagle", "quick=B+NetworkThrottling", "recommended=C+OptimizeTCP", "(anonymous)=D+NetRSSTuning"]);
});

test("DNS rows are described as name lookups, the QoS mark as depending on the router", () => {
  const problems: string[] = [];
  let dns = 0;
  for (const f of NETWORK_TWEAK_FACTS) {
    if (!f.protocol.startsWith("DNS")) continue;
    dns++;
    const text = `${f.plainEnglish} ${f.description}`;
    if (!/\bnames?\b|\blookups?\b/i.test(text)) problems.push(`${f.id}: does not say DNS is about name lookups`);
    if (!/\bping\b/i.test(f.description) || !NEGATION.test(f.description)) problems.push(`${f.id}: does not say in-match ping stays the same`);
    if (!/Resolve-DnsName/.test(f.check)) problems.push(`${f.id}: the check does not time a name lookup`);
  }
  assert.ok(dns >= 5, `only ${dns} DNS tweaks found`);
  const qos = NETWORK_TWEAK_FACT_BY_ID.get("CodQoSPolicy");
  assert.ok(qos, "CodQoSPolicy is not documented");
  if (!/\brouter\b/i.test(qos.description)) problems.push("CodQoSPolicy: the description does not mention the router");
  if (!/\brouter\b/i.test(qos.canAffect) || !/\brouter\b/i.test(qos.check)) problems.push("CodQoSPolicy: the effect and the check must both mention the router");
  if (qos.recommended) problems.push("CodQoSPolicy: must be a manual choice");
  noProblems(problems);
});

test("adapter settings are checked on physical adapters, read back, reported when missing, and have an undo", () => {
  const problems: string[] = [];
  const adapter = NETWORK_TWEAK_FACTS.filter(f => f.adapterSetting);
  assert.ok(adapter.length >= 8, `only ${adapter.length} adapter settings documented`);
  const WRITE = /\b(Set-NetAdapterRss|Enable-NetAdapterRss|Disable-NetAdapterLso|Set-NetAdapterLso|Set-NetAdapterAdvancedProperty)\b/;
  const READ = /\b(Get-NetAdapterRss|Get-NetAdapterLso|Get-NetAdapterAdvancedProperty)\b/g;
  // The Windows app ships these checked commands itself, so an older website cannot hand it the earlier unchecked ones.
  // (The website copy has no app bundle.)
  const bundlePath = join(ROOT, "src-tauri", "resources", "native-tweak-scripts.json");
  const bundle = existsSync(join(ROOT, "scripts", "sync-reviewed-native-scripts.ts")) ? JSON.parse(readFileSync(bundlePath, "utf8")) as Record<string, string> : null;
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  for (const f of adapter) {
    const command = commandOf(f.id);
    if (!command) { problems.push(`${f.id}: no command in the script`); continue; }
    if (!/Get-NetAdapter\s+-Physical\b/.test(command)) problems.push(`${f.id}: does not pick physical adapters`);
    const write = WRITE.exec(command);
    if (!write) { problems.push(`${f.id}: no adapter write found`); continue; }
    const reads = [...command.matchAll(READ)].map(m => m.index ?? -1);
    if (!reads.some(at => at > write.index)) problems.push(`${f.id}: the setting is not read back after it is written`);
    if (!command.includes("[SKIP]")) problems.push(`${f.id}: an adapter without the setting is not reported with [SKIP]`);
    if (/-Name\s+['"]?\*['"]?(\s|$)/.test(command)) problems.push(`${f.id}: writes to every adapter by wildcard`);
    if (!getTweakUndoEntry(f.id) && !freeUndoCommand(f.id)) problems.push(`${f.id}: no undo`);
    if (!/read back/i.test(f.description) || !/skipped and reported/i.test(f.description)) problems.push(`${f.id}: the description does not say the setting is read back and that other adapters are skipped and reported`);
    if (bundle) {
      const inner = /FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(bundle[f.id] ?? "")?.[1];
      if (!inner) problems.push(`${f.id}: not in the app's bundled scripts (run scripts/sync-reviewed-native-scripts.ts)`);
      else if (squash(Buffer.from(inner, "base64").toString("utf8")) !== squash(command)) problems.push(`${f.id}: the bundled script differs from the checked command (run scripts/sync-reviewed-native-scripts.ts)`);
    }
  }
  noProblems(problems);
});

test("the two RSS aliases run the same checked step as RSS: 4 Receive Queues", () => {
  const queues = buildNativeBatchCommandFix("NetRSSQueues", "old");
  const fivem = buildNativeBatchCommandFix("FiveMEnableRSS", "old");
  assert.ok(queues && queues.includes("Get-NetAdapterRss"), "NetRSSQueues has no checked command");
  assert.equal(fivem, queues);
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  const tuning = commandOf("NetRSSTuning");
  assert.ok(tuning, "NetRSSTuning has no command");
  assert.equal(squash(tuning), squash(queues));
  assert.equal(squash(commandOf("NetRSSQueues") ?? ""), squash(queues));
  assert.equal(squash(commandOf("FiveMEnableRSS") ?? ""), squash(queues));
});

test("every command that writes a network setting is documented", () => {
  const problems: string[] = [];
  let writers = 0;
  for (const [id, block] of scriptBlocks) {
    const text = (commandOf(id) ?? block).toLowerCase();
    const hits = NETWORK_WRITES.filter(w => text.includes(w));
    // A message that talks about a socket buffer the command no longer writes is a stale promise.
    if (!NETWORK_TWEAK_FACT_BY_ID.has(id) && /net(work)? buffers?|socket buffers?/i.test(text)) problems.push(`${id}: its message mentions a socket buffer, which only the documented buffer tweaks may write`);
    if (!hits.length) continue;
    writers++;
    if (NETWORK_TWEAK_FACT_BY_ID.has(id) || NETWORK_WRITE_EXEMPT[id]) continue;
    problems.push(`${id}: writes ${hits.slice(0, 4).join(", ")} but has no entry in shared/network-tweak-facts.ts`);
  }
  for (const id of Object.keys(NETWORK_WRITE_EXEMPT)) if (!scriptBlocks.has(id)) problems.push(`${id}: exempt but has no command`);
  noProblems(problems);
  assert.ok(writers >= 30, `only ${writers} commands write a network setting: the scan is not seeing them`);
});

test("the script header and footer write no network setting", () => {
  const empty = buildScript([]).toLowerCase();
  assert.deepEqual(NETWORK_WRITES.filter(w => empty.includes(w)), []);
});

test("pages that build their own script write no network setting, except the reviewed manual ones", () => {
  const COMMANDS = [
    "netsh int tcp set", "netsh interface tcp set", "netsh int ip set", "netsh int ipv4 set", "netsh interface ipv4 set", "netsh qos",
    "Set-NetTCPSetting", "Set-NetOffloadGlobalSetting", "Set-NetIPInterface", "Set-DnsClientServerAddress",
    "Set-NetAdapterRss", "Enable-NetAdapterRss", "Disable-NetAdapterRss", "Set-NetAdapterAdvancedProperty",
    "Disable-NetAdapterLso", "Set-NetAdapterLso", "Disable-NetAdapterPowerManagement", "New-NetQosPolicy",
  ].map(s => s.toLowerCase());
  const WRITE_VERBS = ["set-itemproperty", "new-itemproperty", "reg add"];
  const VALUES = ["tcpackfrequency", "tcpnodelay", "tcpdelackticks", "tcp1323opts", "defaultreceivewindow", "defaultsendwindow", "networkthrottlingindex", "nonbesteffortlimit", "maxcachettl"];
  const REVIEWED: Record<string, string> = {
    "client/src/pages/game-detection.tsx": "FiveM Network Settings: manual toggles, all off by default",
    "client/src/pages/dpc-latency.tsx": "Network driver DPC card: physical adapters, each setting read back",
    "client/src/lib/tweak-registry.ts": "command previews shown in the admin audit; never run",
  };
  const problems: string[] = [];
  for (const path of sourceFiles(join(ROOT, "client", "src"), [".ts", ".tsx"])) {
    const rel = relative(ROOT, path).split(sep).join("/");
    if (REVIEWED[rel]) continue;
    readFileSync(path, "utf8").split("\n").forEach((raw, n) => {
      const line = raw.toLowerCase();
      const command = COMMANDS.find(c => line.includes(c));
      const value = WRITE_VERBS.some(v => line.includes(v)) ? VALUES.find(v => line.includes(v)) : undefined;
      if (command || value) problems.push(`${rel}:${n + 1} writes ${command ?? value}`);
    });
  }
  noProblems(problems);
  const settingsPage = join(ROOT, "client", "src", "pages", "game-detection.tsx");
  if (sourceFiles(join(ROOT, "client", "src", "pages"), [".tsx"]).includes(settingsPage)) {
    const src = readFileSync(settingsPage, "utf8");
    assert.ok(src.includes("useState({ routing: false, ctcp: false, buffers: false, stabilizer: false, dns: false })"), "the FiveM Network Settings toggles must start off");
    assert.equal(/Ping Optimizer/i.test(src), false, "the old Ping Optimizer name is back");
  }
});

test("the switched-off DPC bundle is retired: skipped by the script, never recommended, and labelled as retired", () => {
  const id = "RegistryDPCLatency";
  assert.ok(RETIRED_TWEAK_IDS.has(id), "missing from RETIRED_TWEAK_IDS");
  const command = commandOf(id) ?? "";
  assert.ok(command.includes("[SKIP]"), "the script must report it as skipped");
  assert.equal(/Set-ItemProperty|bcdedit|powercfg|reg(\.exe)?\s+add/i.test(command), false, "a retired action must not change anything");
  for (const { label, hw } of smartRigs) for (const os of [win11, win10]) assert.equal(computeSmartRecs(hw, os).ids.has(id), false, `${label}: still recommended`);
  for (const { label, hw } of presetRigs) for (const goal of GOALS) assert.equal(buildSafePreset(hw, goal).core.includes(id), false, `${label}, ${goal}: still in the preset`);
  const row = TWEAK_REGISTRY.find(t => t.id === id);
  assert.ok(row && /^Retired/.test(row.title ?? "") && /^Retired/.test(row.plainEnglish), "the catalogue row must say Retired");
  assert.ok(row.recommended !== true && row.impact !== "HIGH", "a retired row must not be recommended or high impact");
});

test("the claim checker itself catches a figure, a percentage and a promise, and accepts honest text", () => {
  assert.equal(claimProblems("Latency dropped from 18ms to 4 ms.", "x").length, 1);
  assert.equal(claimProblems("Targets DPC spikes from 100-500µs down to under 50µs.", "x").length, 1);
  assert.equal(claimProblems("Removes the Windows 10% UDP throttle.", "x").length, 1);
  assert.equal(claimProblems("Disables Nagle for lower ping.", "x").length, 1);
  assert.equal(claimProblems("Reduces packet loss on busy servers.", "x").length, 1);
  assert.equal(claimProblems("Optimized routing for better latency", "x").length, 1);
  assert.deepEqual(claimProblems("It does not lower ping. DNS only looks up names; in-match ping stays the same.", "x"), []);
  assert.deepEqual(claimProblems("It cannot lower ping on an idle connection; it can help only when your own uploads compete with the game.", "x"), []);
  assert.deepEqual(claimProblems("Sets the limit to 0% of the reserve and waits 10 packets per millisecond.", "x"), []);
});

console.log(`\n${passed} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
