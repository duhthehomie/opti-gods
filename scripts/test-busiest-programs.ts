// The FiveM profile's "busiest other programs" list: averages over every reading,
// counts a program as zero in readings where it was not listed, merges names
// that differ only in upper and lower case.
import assert from "node:assert/strict";
import { busiestProgramsAcrossSamples } from "../client/src/lib/busiest-programs";

assert.deepEqual(busiestProgramsAcrossSamples([]), []);

const samples = [
  { other_programs: [{ name: "chrome.exe", cores: 2 }, { name: "dwm.exe", cores: 0.4 }] },
  { other_programs: [{ name: "Chrome.exe", cores: 1 }, { name: "Discord.exe", cores: 0.5 }] },
  { other_programs: [] },
  { other_programs: [{ name: "chrome.exe", cores: 3 }, { name: "quiet.exe", cores: 0.1 }, { name: "", cores: 9 }, { name: "bad.exe", cores: Number.NaN }] },
];
assert.deepEqual(busiestProgramsAcrossSamples(samples), [
  { name: "chrome.exe", average_cores: 1.5 },
  { name: "Discord.exe", average_cores: 0.13 },
  { name: "dwm.exe", average_cores: 0.1 },
]);
assert.deepEqual(busiestProgramsAcrossSamples(samples, 1), [{ name: "chrome.exe", average_cores: 1.5 }]);

// Readings from an app older than 5.2.211 carry no program list.
assert.deepEqual(busiestProgramsAcrossSamples([{ other_programs: [] }, { other_programs: [] }]), []);

console.log("PASS: busiest other programs are averaged over all readings, merged by name, and tiny or unnamed entries are left out.");
