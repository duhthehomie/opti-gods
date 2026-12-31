// Scripts downloaded from the website must never set a CPU priority of 4 (Realtime).
// Builds the real script (the function the download routes call) for every tweak and every NVIDIA preset and checks
// every statement that writes CpuPriorityClass. Until 5.2.214 the script header wrote 4 for a list of games on PCs
// with 6 or more cores; the header now only removes that value where it is still 4.
// Run: npx tsx scripts/test-script-priority.ts
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildScript } from "../server/routes";

let passed = 0;
const failed: string[] = [];
function test(name: string, run: () => void) {
  try { run(); passed++; console.log(`  ok    ${name}`); }
  catch (e) { failed.push(name); console.log(`  FAIL  ${name}\n        ${String((e as Error)?.message ?? e).split("\n").join("\n        ")}`); }
}

// IFEO PerfOptions values: 1 Idle, 2 Normal, 3 High, 5 Below normal, 6 Above normal. 4 is Realtime.
const ALLOWED = new Set([1, 2, 3, 5, 6]);
const NAME = "CpuPriorityClass";
const WRITE_VERB = /\b(Set-ItemProperty|New-ItemProperty|reg(\.exe)?\s+add)\b/i;

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? tsFiles(p) : p.endsWith(".ts") ? [p] : []; });
}
// Every tweak ID that could have a command: every object key in the server and shared sources (buildScript skips IDs without a command).
const sources = ["server", "shared"].flatMap(d => tsFiles(join(process.cwd(), d))).map(p => readFileSync(p, "utf8"));
const ids = [...new Set(sources.flatMap(s => [...s.matchAll(/^\s*["']?([A-Za-z][A-Za-z0-9_]*)["']?\s*:/gm)].map(m => m[1])))];
const routes = readFileSync(join(process.cwd(), "server", "routes.ts"), "utf8");
const presets: (string | undefined)[] = [undefined, ...new Set([...routes.matchAll(/nvidiaPreset === "([^"]+)"/g)].map(m => m[1]))];

/** The script cut into its header (with the NVIDIA preset) and one part per tweak. */
function blocks(script: string): { id: string; text: string }[] {
  return script.split(/^(?=Write-Host "\[>>\] )/m).map((text, i) => ({ id: i === 0 ? "script header" : (/^Write-Host "\[>>\] ([^."]+)/.exec(text)?.[1] ?? "?"), text }));
}

interface Write { value: string; statement: string }
/** Every place the text writes CpuPriorityClass, with the value written (a number or a $variable). */
function priorityWrites(script: string): Write[] {
  const writes: Write[] = [];
  for (let i = script.indexOf(NAME); i >= 0; i = script.indexOf(NAME, i + NAME.length)) {
    const after = script.slice(i + NAME.length, i + NAME.length + 200).split("\n")[0];
    const from = Math.max(script.lastIndexOf("\n", i), script.lastIndexOf(";", i), script.lastIndexOf("{", i)) + 1;
    const ends = [script.indexOf("\n", i), script.indexOf(";", i), script.indexOf("}", i)].filter(n => n >= 0);
    const statement = script.slice(from, ends.length ? Math.min(...ends) : script.length).trim();
    const direct = /^['"]?\s+(?:-Value\s+)?(\$?[A-Za-z0-9_]+)/.exec(after)                      // 'CpuPriorityClass' 3  or  'CpuPriorityClass' -Value $x
      ?? /^['"]?\s*;\s*Kind\s*=\s*'DWord'\s*;\s*Value\s*=\s*(\$?[A-Za-z0-9_]+)/.exec(after)     // @{Name='CpuPriorityClass';Kind='DWord';Value=6}
      ?? /^["']?\s+\/t\s+REG_DWORD\s+\/d\s+(\$?[A-Za-z0-9_]+)/i.exec(after)                      // reg add ... /v CpuPriorityClass /t REG_DWORD /d 3
      ?? /^['"]?\s*=\s*(\$?[A-Za-z0-9_]+)/.exec(after);                                          // CpuPriorityClass = 3
    if (direct) { writes.push({ value: direct[1], statement }); continue; }
    if (!WRITE_VERB.test(statement)) continue;   // a read, a removal or plain text
    const later = /-Value\s+(\$?[A-Za-z0-9_]+)/.exec(statement.slice(statement.indexOf(NAME)));
    assert.ok(later, `a write of ${NAME} in a form this test does not know: ${statement}`);
    writes.push({ value: later[1], statement });
  }
  return writes;
}

/** Fails if any write in this part of the script can be a value outside ALLOWED. Returns how many numeric or variable writes it saw. */
function check(text: string, label: string): number {
  let seen = 0;
  for (const w of priorityWrites(text)) {
    if (/^(\d+|0x[0-9a-f]+)$/i.test(w.value)) { seen++; assert.ok(ALLOWED.has(Number(w.value)), `${label}: writes ${NAME} ${w.value}: ${w.statement}`); continue; }
    if (!w.value.startsWith("$")) {   // a word: fine in a message, not in a write
      assert.ok(!WRITE_VERB.test(w.statement), `${label}: ${NAME} written with "${w.value}": ${w.statement}`);
      continue;
    }
    seen++;
    // A variable: every value it is given in this part of the script must be allowed.
    const name = w.value.slice(1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const given = [...text.matchAll(new RegExp(`\\$${name}(?![A-Za-z0-9_])\\s*=(?!=)\\s*([^;\\n]+)`, "g"))].map(m => m[1].trim());
    assert.ok(given.length > 0, `${label}: ${w.value} is written to ${NAME} but never given a value: ${w.statement}`);
    for (const rhs of given) {
      const branch = /^if\s*\([^{}]*\)\s*\{\s*(\d+)\s*\}\s*else\s*\{\s*(\d+)\s*\}/.exec(rhs);
      const plain = /^(\d+)[\s})]*$/.exec(rhs);
      const values = branch ? [Number(branch[1]), Number(branch[2])] : plain ? [Number(plain[1])] : null;
      assert.ok(values, `${label}: ${w.value} gets a value this test cannot read: ${rhs}`);
      for (const v of values) assert.ok(ALLOWED.has(v), `${label}: ${w.value} can be ${v} and is written to ${NAME}: ${rhs}`);
    }
  }
  return seen;
}

console.log(`CPU priority in downloaded scripts (${ids.length} candidate IDs, presets: ${presets.map(p => p ?? "none").join(", ")})`);
const all = presets.map(p => buildScript(ids, p));
test("the old priority block is gone from the source and from every script", () => {
  assert.equal(routes.includes("PRIORITY_CLASS"), false);
  for (const s of all) assert.equal(s.includes("PRIORITY_CLASS"), false);
});
test("a script with no tweaks selected writes no CPU priority", () => {
  for (const p of presets) assert.deepEqual(priorityWrites(buildScript([], p)), [], `preset ${p ?? "none"}`);
});
test("with every tweak selected, no statement can write 4 (Realtime)", () => {
  for (const [n, s] of all.entries()) {
    let seen = 0;
    for (const b of blocks(s)) seen += check(b.text, `${b.id}, preset ${presets[n] ?? "none"}`);
    assert.ok(seen >= 10, `only ${seen} priority writes found: this test no longer sees the game priority tweaks`);
  }
});
test("the checker itself catches a 4, a variable that can be 4, and an unknown write form", () => {
  assert.throws(() => check(`Set-ItemProperty $p 'CpuPriorityClass' 4 -Type DWord -Force`, "x"), /writes CpuPriorityClass 4/);
  assert.throws(() => check(`Set-ItemProperty -Path $p -Name 'CpuPriorityClass' -Type DWord -Value 4`, "x"), /writes CpuPriorityClass 4/);
  assert.throws(() => check(`reg add "HKLM\\x\\PerfOptions" /v CpuPriorityClass /t REG_DWORD /d 4 /f`, "x"), /writes CpuPriorityClass 4/);
  assert.throws(() => check(`$_pri=if($_c -ge 6){4}else{3}; Set-ItemProperty $p 'CpuPriorityClass' $_pri`, "x"), /can be 4/);
  assert.throws(() => check(`Set-ItemProperty $p 'CpuPriorityClass' $PRIORITY_CLASS -Type DWord`, "x"), /never given a value/);
  assert.throws(() => check(`$v = Get-Thing; Set-ItemProperty $p 'CpuPriorityClass' $v`, "x"), /cannot read/);
  assert.equal(check(`$_pri=if($_c -ge 6){3}else{6}; Set-ItemProperty $p 'CpuPriorityClass' -Value $_pri -Type DWord -Force`, "x"), 1);
});
test("the header removes the value only where it is 4, and creates or sets nothing", () => {
  const script = buildScript([]);
  const lines = script.split("\n");
  const at = lines.findIndex(l => l.includes(`.${NAME} -eq 4)) {`));
  assert.ok(at >= 0, "the clean-up is missing");
  assert.match(lines[at], /^\s*if \(\(Test-Path \$_p\) -and \(\(Get-ItemProperty \$_p -Name 'CpuPriorityClass' -EA SilentlyContinue\)\.CpuPriorityClass -eq 4\)\) \{$/);
  assert.match(lines[at + 1], /^\s*Remove-ItemProperty \$_p -Name 'CpuPriorityClass' -Force -EA SilentlyContinue$/);
  const from = script.indexOf("# Earlier Opti Gods website scripts"), to = script.indexOf("\n", script.indexOf("[FIX] Removed"));
  assert.ok(from >= 0 && to > from);
  const cleanup = script.slice(from, to);
  assert.equal(cleanup.split("Remove-ItemProperty").length - 1, 1, "one removal");
  assert.equal(/Set-ItemProperty|New-ItemProperty|New-Item\b/.test(cleanup), false, "the clean-up must not create or set anything");
});
test("the header's braces and brackets are balanced", () => {
  const s = buildScript([]);
  const section = s.slice(s.indexOf("# --- Smart Hardware Detection ---"), s.indexOf("\n", s.indexOf("[FIX] Removed")));
  const code = section.split("\n").filter(l => !l.trim().startsWith("#")).join("\n").replace(/'[^'\n]*'/g, "''").replace(/"[^"\n]*"/g, '""');
  for (const [open, close] of [["{", "}"], ["(", ")"]]) assert.equal(code.split(open).length, code.split(close).length, `${open} and ${close}`);
});

console.log(`\n${passed} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
