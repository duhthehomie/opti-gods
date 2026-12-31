import assert from "node:assert/strict";
import { buildNativeBatchCommandFix, guardAppxDebloatCommand } from "../server/native-batch-command-fixes";
import { buildSingleTweakPowerShell } from "../server/native-script-delivery";
import { isPermanentSkipMessage } from "../client/src/lib/not-applicable-tweaks";
import { writeFileSync } from "node:fs";

const fix = (id: string, original = "") => {
  const command = buildNativeBatchCommandFix(id, original);
  assert(command, `No correction for ${id}`);
  return command;
};
assert(fix("ServiceFax").includes("Get-Service -Name $name -ErrorAction Ignore"));
assert(fix("ServiceFax").includes("None of the requested services are installed"));
assert(fix("ServiceFax").includes("$after.StartMode -ne 'Disabled'"));
assert(fix("ProcSvc_cbdhsvc", "Get-Service 'cbdhsvc_*' -EA SilentlyContinue").includes("'cbdhsvc_*'"));
assert(fix("ProcSvc_cbdhsvc", "Get-Service 'cbdhsvc_*'").includes("$serviceType -band 0x40"));
assert(fix("ProcSvc_OneSyncSvc", "Get-Service 'OneSyncSvc'").includes("Windows-managed per-user services"));
for (const id of ["DisableCoreParking", "Win11ParkingCoreOverride"]) {
  const command = fix(id);
  assert(command.includes("@('ValueMax',100)"));
  assert(command.includes("ACSettingIndex"));
  assert(command.includes("$LASTEXITCODE -ne 0"));
  assert(!command.includes("PROCIDLEMIN"));
}
assert(fix("Win11ProcessorIdleMin").includes("[SKIP]"));
assert(!fix("Win11ProcessorIdleMin").includes("/setacvalueindex"));
assert(fix("WinTitusEdgeRemove").includes("[SKIP]"));
assert(fix("WinTitusAdobeBlock").includes("[SKIP]"));
assert(fix("FiveMSteamOverlayOff").includes("Steam is not registered"));
assert(fix("su_chrome", "Write-Output 'fixture'").includes("New-Item -Path $policy"));
assert(fix("Win11Widgets").includes("AllowNewsAndInterests"));
assert(fix("Win11Widgets").includes("Windows protects the Widgets policy"));
assert(fix("Win11Widgets").includes("[SKIP] Windows protects"));
assert(!fix("Win11Widgets").includes("Remove-AppxPackage"));
const appxGuard = guardAppxDebloatCommand("DebloatOneDrive", "Remove-AppxPackage -ErrorAction Stop");
assert(appxGuard.includes("AppXSVC"));
assert(appxGuard.includes("AppReadiness"));
assert(appxGuard.includes("[SKIP] Windows AppX deployment service is disabled or unavailable"));
assert(appxGuard.endsWith("Remove-AppxPackage -ErrorAction Stop"));
assert.equal(guardAppxDebloatCommand("UnknownAction", "Remove-AppxPackage"), "Remove-AppxPackage");
assert(fix("PrivacyDiagFeedback").includes("Get-ItemPropertyValue"));
assert(fix("DisablePowerThrottlingAdv").includes("New-Item -Path $p"));
const updateServiceFix = fix("DisableAutoUpdate");
assert(updateServiceFix.includes("Get-CimInstance -ClassName Win32_Service -Filter \"Name='wuauserv'\""));
assert(updateServiceFix.includes("$verified.StartMode -ne 'Disabled'"));
assert(updateServiceFix.includes("$verified.State -ne 'Stopped'"));
assert(updateServiceFix.includes("manual-only"));
assert(updateServiceFix.includes("[SKIP] Windows Update service is not installed"));
for (const id of ["FiveMDisableLSO", "CodDisableLSO", "NetDisableLargeSendOffload"]) {
  const command = fix(id);
  assert(command.includes("Get-NetAdapter -Physical"));
  assert(command.includes("Get-NetAdapterLso -Name $adapter.Name -ErrorAction Ignore"));
  assert(command.includes("This network adapter does not have this setting"));
  assert(command.includes("Disable-NetAdapterLso -Name $adapter.Name -NoRestart"));
  assert(command.includes("No (?:matching )?MSFT_NetAdapterLsoSettingData objects found"));
  assert(command.includes("System Error 50") || command.includes("system error|error)\\s*50"));
  assert(command.includes("$afterFailure"));
  assert(command.includes("$unsupported += $adapter.Name"));
  assert(command.includes("LSO disable was not verified"));
  assert(command.includes("[OK] LSO is disabled and verified"));
  assert(command.includes("FullyQualifiedErrorId"));
  assert(command.includes("failed to set .*LSOV2IPv[46].*LSO"));
  assert(command.includes("Get-NetAdapterAdvancedProperty -Name $adapter.Name -AllProperties"));
  assert(command.includes("Set-NetAdapterAdvancedProperty -Name $adapter.Name -RegistryKeyword $keyword -RegistryValue 0"));
  assert(command.includes("Driver property $keyword did not read back as disabled"));
  assert(command.includes("$fallbackErrorText"));
  assert(command.includes("$fallbackErrorBaseline"));
  assert(command.includes("$rollbackVerified"));
  assert(command.includes("LSO is unsupported by the driver"));
  assert(command.includes("Restart Windows to activate the driver settings"));
}
const quad9 = fix("NetDNSQuad9");
assert(quad9.includes("-InterfaceIndex $adapter.ifIndex"));
assert(quad9.includes("Get-DnsClientServerAddress"));
assert(quad9.includes("did not read back"));
assert(!quad9.includes("-InterfaceAlias"));
assert(isPermanentSkipMessage("Skipped: [SKIP] This network adapter does not have this setting; Windows did not change it. No success was recorded."));
assert(quad9.includes("[SKIP] No active physical network adapter has a DNS client interface"));
assert(fix("NetTCPAutotuneAggressive").includes("set supplemental template=internet"));
assert(!fix("NetTCPAutotuneAggressive").includes("set global congestionprovider"));
assert(fix("DiscordClearCache").includes("Close Discord before"));
assert(fix("NvidiaTripleBufferOff").includes("[SKIP]"));
assert(fix("AmdCpuCapabilities").includes("[SKIP]"));
// Retired by the CPU audit: fixed core masks must skip and never set affinity,
// whatever the stored command was.
for (const id of ["FiveMi5CoreAffinity", "FiveM3500CoreAffinity", "FiveM5600CoreAffinity", "FortniteAffinityPhysical", "ProcAffinityFPS"]) {
  const retired = fix(id, "$p.ProcessorAffinity = 0xF; Write-Output '[OK]'");
  assert(retired.includes("[SKIP] Retired"), id + " must report that it is retired");
  assert(!retired.includes("ProcessorAffinity"), id + " must not set a core mask");
  assert(!retired.includes("[OK]"), id + " must not report success");
}
assert(fix("FiveM5060LowLatency", "Write-Output '[OK]'").includes("RTX\\s*5060"));
assert(fix("FiveM5060LowLatency", "Write-Output '[OK]'").includes("RTX\\s*5060\\s*Ti"));
assert(fix("NetDNSQuad9").includes("-InterfaceIndex $adapter.ifIndex"));
assert(fix("NetDNSQuad9").includes("Get-DnsClientServerAddress"));
assert(fix("NetDNSQuad9").includes("did not read back"));
assert(!fix("NetDNSQuad9").includes("-InterfaceAlias"));
assert.equal(buildNativeBatchCommandFix("UnknownId", "throw 'do not run'"), undefined);

const cases = [
  { name: "success", id: "FixtureSuccess", command: "Write-Output '[OK] fixture'", code: 0, marker: "APPLIED" },
  { name: "expected-missing-service", id: "FixtureProbe", command: "Get-Service -Name OptiGodsDefinitelyMissingFixtureService -EA SilentlyContinue | Out-Null; Write-Output '[OK] probe completed'", code: 0, marker: "APPLIED" },
  { name: "missing-registry-property", id: "FixtureRemove", command: "Remove-ItemProperty -LiteralPath 'HKCU:\\Software\\OptiGodsDefinitelyMissingFixture' -Name Missing -EA SilentlyContinue; Write-Output '[OK] already absent'", code: 0, marker: "APPLIED" },
  { name: "failed-write", id: "FixtureFailure", command: "Write-Error 'fixture write denied' -ErrorAction SilentlyContinue; Write-Output '[OK] must not hide the error'", code: 1, marker: "FAILED" },
  { name: "explicit-skip", id: "FixtureSkip", command: "Write-Output '[SKIP] prerequisite missing'; return", code: 2, marker: "SKIPPED" },
  { name: "skip-does-not-hide-write-error", id: "FixtureFailure", command: "Write-Output '[SKIP] prerequisite missing'; Write-Error 'fixture write denied' -EA SilentlyContinue", code: 1, marker: "FAILED" },
  { name: "native-exit-failure", id: "FixtureNative", command: "& cmd.exe /c 'exit 7'", code: 1, marker: "FAILED" },
  { name: "missing-startup-entry", id: "su_fixture", command: 'reg delete "HKCU\\Software\\OptiGodsDefinitelyMissingFixture" /v Missing /f 2>$null; Write-Output "[OK] already absent"', code: 0, marker: "APPLIED" },
  { name: "mutation-suppression-not-normalized", id: "FixtureFailure", command: "Set-ItemProperty -Path 'HKLM:\\OptiGodsDefinitelyMissingFixture' -Name Missing -Value 1 -EA SilentlyContinue; Write-Output '[OK] must fail'", code: 1, marker: "FAILED" },
  { name: "parser-does-not-edit-quoted-text", id: "FixtureQuote", command: "Write-Output 'Get-Service Missing -EA SilentlyContinue'", code: 0, marker: "APPLIED" },
];
if (process.argv.includes("--generate-windows-fixtures")) {
  writeFileSync("script/native-wrapper-fixtures.json", JSON.stringify(cases.map(({ command, id, ...test }) => ({
    ...test, script: buildSingleTweakPowerShell(id, command),
  })), null, 2) + "\n");
}
console.log("PASS: native batch command corrections preserve readback, skips, hardware targeting, no-restart networking, and mutation failures.");
