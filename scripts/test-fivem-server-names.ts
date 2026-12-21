import assert from "node:assert/strict";
import {
  isDefaultFiveMServerTitle, rememberServerName, resolveFiveMServerName, savedFiveMServerNameKey, serverNamePicks, sharedKeyServerNames,
} from "../client/src/lib/fivem-server-names";

// A default or missing window title cannot tell servers apart.
for (const title of ["default FXServer", "  Default fxserver ", "FXServer, but unconfigured", "My new FXServer!", "", null, undefined]) {
  assert.equal(isDefaultFiveMServerTitle(title), true, `default title: ${String(title)}`);
  assert.equal(savedFiveMServerNameKey(title), null, `no saved key for: ${String(title)}`);
}
assert.equal(isDefaultFiveMServerTitle("Palms RP | Serious RP - 18+"), false);
assert.equal(savedFiveMServerNameKey(" Palms RP | Serious RP - 18+ "), "title:palms rp | serious rp - 18+");

const palmsConnection = "CitizenFX_log_2026-12-21T101500.log@4096:00000000deadbeef";
const otherConnection = "CitizenFX_log_2026-12-21T101500.log@90000:00000000feedface";
const palms = { connection: palmsConnection, name: "Palms RP" };
// Names an earlier version saved under keys shared by every such server.
const oldShared = { "title:default fxserver": "Old shared name", "fivem:unidentified": "Unidentified name" };

// The reported bug: two servers that both show "default FXServer".
const onPalms = resolveFiveMServerName({ onServer: true, title: "default FXServer", connectionId: palmsConnection, savedNames: oldShared, connectionName: palms });
assert.deepEqual(onPalms, { name: "Palms RP", source: "connection", rename: "connection", savedKey: null });
const onOther = resolveFiveMServerName({ onServer: true, title: "default FXServer", connectionId: otherConnection, savedNames: oldShared, connectionName: palms });
assert.deepEqual(onOther, { name: "default FXServer", source: "fivem_window", rename: "connection", savedKey: null },
  "A name given on one connection must not show on another connection with the same default title");

// FiveM started connecting again or the log shows no connection: the name is not shown and cannot be given.
const unconfirmed = resolveFiveMServerName({ onServer: true, title: "default FXServer", connectionId: null, savedNames: oldShared, connectionName: palms });
assert.deepEqual(unconfirmed, { name: "default FXServer", source: "fivem_window", rename: "unavailable", savedKey: null });

// No title at all behaves like a default title.
const untitled = resolveFiveMServerName({ onServer: true, title: null, connectionId: palmsConnection, savedNames: {}, connectionName: palms });
assert.deepEqual(untitled, { name: "Palms RP", source: "connection", rename: "connection", savedKey: null });
assert.deepEqual(
  resolveFiveMServerName({ onServer: true, title: null, connectionId: otherConnection, savedNames: {}, connectionName: palms }),
  { name: null, source: null, rename: "connection", savedKey: null },
);

// A server that shows a name of its own keeps the saved name, and never uses the connection name.
const savedNames = { "title:palms rp | serious rp": "Palms", ...oldShared };
const named = resolveFiveMServerName({ onServer: true, title: "Palms RP | Serious RP", connectionId: otherConnection, savedNames, connectionName: palms });
assert.deepEqual(named, { name: "Palms", source: "saved", rename: "saved", savedKey: "title:palms rp | serious rp" });
const ownTitle = resolveFiveMServerName({ onServer: true, title: "Another RP", connectionId: palmsConnection, savedNames, connectionName: palms });
assert.deepEqual(ownTitle, { name: "Another RP", source: "fivem_window", rename: "saved", savedKey: "title:another rp" },
  "A connection name belongs to default-title servers only");
// Saved names work without a confirmed connection, because the title itself names the server.
assert.equal(resolveFiveMServerName({ onServer: true, title: "Palms RP | Serious RP", connectionId: null, savedNames, connectionName: null }).name, "Palms");
// Object keys such as "constructor" are not saved names.
assert.equal(resolveFiveMServerName({ onServer: true, title: "constructor", connectionId: null, savedNames: {}, connectionName: null }).source, "fivem_window");

// Not on a server: nothing to show or rename.
assert.deepEqual(
  resolveFiveMServerName({ onServer: false, title: "default FXServer", connectionId: palmsConnection, savedNames, connectionName: palms }),
  { name: null, source: null, rename: "unavailable", savedKey: null },
);

// Earlier names are offered as picks only.
assert.deepEqual(sharedKeyServerNames(savedNames), ["Old shared name", "Unidentified name"]);
assert.deepEqual(rememberServerName(["Palms RP", "Other"], " other "), ["other", "Palms RP"]);
assert.deepEqual(rememberServerName(["a", "b", "c", "d", "e", "f"], "g"), ["g", "a", "b", "c", "d", "e"]);
assert.deepEqual(rememberServerName(["a"], "  "), ["a"]);
assert.deepEqual(serverNamePicks(["Palms RP", "old shared NAME"], savedNames), ["Palms RP", "old shared NAME", "Unidentified name"]);
assert.deepEqual(serverNamePicks(["1", "2", "3", "4", "5"], {}), ["1", "2", "3", "4"]);

console.log("PASS: a FiveM server name never carries over to another connection that shows the same default title.");
