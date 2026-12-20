import assert from "node:assert/strict";
import { getCompatibilitySkipMessage } from "../client/src/lib/tweak-run-outcome";
import { isPermanentSkipMessage } from "../client/src/lib/not-applicable-tweaks";

const cacheError = "PowerShell error: [ERROR] OG-CACHE-GAME_RUNNING | Close FiveM/GTA first: FiveM_b3889_GTAProcess";
const modeError = "[ERROR] OG-GAMEMODE-GAME_RUNNING | Close FiveM first: FiveM_b3889_GTAProcess";
for (const error of [cacheError, modeError]) {
  const skip = getCompatibilitySkipMessage(undefined, error);
  assert.equal(skip, "[SKIP] Close FiveM/GTA before running this action; no files or settings were changed.");
  assert.equal(isPermanentSkipMessage(skip), false, "A game-running skip must remain retryable after the game closes");
}
assert.equal(
  isPermanentSkipMessage("[SKIP] Windows protects the Widgets policy on this build; no policy change was made."),
  true,
  "A protected Windows policy must be excluded from this PC's score",
);
assert.equal(
  isPermanentSkipMessage("[SKIP] Windows AppX deployment service is disabled or unavailable; no app package changes were made."),
  true,
  "A disabled AppX service must be excluded from this PC's score without claiming package removal",
);
assert.equal(
  isPermanentSkipMessage("[SKIP] Not for this system: Call of Duty installation folder was not found on the available drives."),
  true,
  "A missing COD folder must be skipped and excluded from this PC's score",
);
console.log("PASS: game-running actions stay retryable; protected Widgets policy is a permanent not-applicable skip.");
