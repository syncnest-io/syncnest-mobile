#!/usr/bin/env node
"use strict";

/**
 * Xcode 27 removed Simulator.app and replaced it with DeviceHub.app
 * (bundle id "com.apple.dt.Devices", URL scheme "devices://").
 *
 * Expo SDK 52 (@expo/cli 0.22.x) still hard-codes Simulator.app, so
 * `expo start --ios` fails with:
 *
 *   Can't determine id of Simulator app; the Simulator is most likely not
 *   installed on this machine. Run `sudo xcode-select -s /Applications/Xcode.app`
 *
 * This postinstall script teaches the installed Expo CLI to talk to Device Hub.
 * It only rewrites the exact @expo/cli build files it knows about, is
 * idempotent, and leaves everything untouched if the code no longer matches
 * (for example after upgrading to an Expo CLI that supports Device Hub
 * natively).
 */

const fs = require("fs");
const path = require("path");

const MARKER = "xcode27-devicehub-patch";

const cliBuild = path.join(__dirname, "..", "node_modules", "@expo", "cli", "build", "src");

const targets = [
  {
    name: "@expo/cli SimulatorAppPrerequisite.js",
    file: path.join(cliBuild, "start", "doctor", "apple", "SimulatorAppPrerequisite.js"),
    patch: patchSimulatorAppPrerequisite,
  },
  {
    name: "@expo/cli ensureSimulatorAppRunning.js",
    file: path.join(cliBuild, "start", "platforms", "ios", "ensureSimulatorAppRunning.js"),
    patch: patchEnsureSimulatorAppRunning,
  },
  {
    name: "@expo/cli AppleDeviceManager.js",
    file: path.join(cliBuild, "start", "platforms", "ios", "AppleDeviceManager.js"),
    patch: patchAppleDeviceManager,
  },
];

function replaceOnce(source, search, replacement, label) {
  const index = source.indexOf(search);
  if (index === -1) {
    throw new Error(`pattern not found (${label})`);
  }
  if (source.indexOf(search, index + 1) !== -1) {
    throw new Error(`pattern found more than once (${label})`);
  }
  return source.slice(0, index) + replacement + source.slice(index + search.length);
}

function patchSimulatorAppPrerequisite(source) {
  let out = replaceOnce(
    source,
    [
      "async function getSimulatorAppIdAsync() {",
      "    try {",
      '        return (await (0, _osascript().execAsync)(\'id of app "Simulator"\')).trim();',
      "    } catch  {",
      "    // This error may occur in CI where the users intends to install just the simulators but no Xcode.",
      "    }",
      "    return null;",
      "}",
    ].join("\n"),
    [
      "async function getSimulatorAppIdAsync() {",
      "    try {",
      '        return (await (0, _osascript().execAsync)(\'id of app "Simulator"\')).trim();',
      "    } catch  {",
      "    // This error may occur in CI where the users intends to install just the simulators but no Xcode.",
      "    }",
      "    try {",
      "        // xcode27-devicehub-patch: Xcode 27 replaced Simulator.app with DeviceHub.app.",
      '        return (await (0, _osascript().execAsync)(\'id of app id "com.apple.dt.Devices"\')).trim();',
      "    } catch  {",
      "    }",
      "    return null;",
      "}",
    ].join("\n"),
    "getSimulatorAppIdAsync"
  );

  out = replaceOnce(
    out,
    'if (result !== "com.apple.iphonesimulator" && result !== "com.apple.CoreSimulator.SimulatorTrampoline") {',
    'if (result !== "com.apple.iphonesimulator" && result !== "com.apple.CoreSimulator.SimulatorTrampoline" && result !== "com.apple.dt.Devices") {',
    "accepted simulator app ids"
  );

  return out;
}

function patchEnsureSimulatorAppRunning(source) {
  let out = replaceOnce(
    source,
    [
      "    if (await isSimulatorAppRunningAsync()) {",
      "        return;",
      "    }",
    ].join("\n"),
    [
      "    if (await isSimulatorAppRunningAsync()) {",
      "        // xcode27-devicehub-patch: focus the requested device in Device Hub.",
      "        if (getDeviceHubAppPath()) {",
      "            await openSimulatorAppAsync(device);",
      "        }",
      "        return;",
      "    }",
    ].join("\n"),
    "ensureSimulatorAppRunningAsync early return"
  );

  out = replaceOnce(
    out,
    '        const zeroMeansNo = (await _osascript().execAsync(\'tell app "System Events" to count processes whose name is "Simulator"\')).trim();',
    [
      "        // xcode27-devicehub-patch: Device Hub runs as com.apple.dt.Devices.",
      '        const zeroMeansNo = (await _osascript().execAsync(\'tell app "System Events" to (count processes whose name is "Simulator") + (count processes whose bundle identifier is "com.apple.dt.Devices")\')).trim();',
    ].join("\n"),
    "isSimulatorAppRunningAsync process check"
  );

  out = replaceOnce(
    out,
    [
      "async function openSimulatorAppAsync(device) {",
      "    const args = [",
      '        "-a",',
      '        "Simulator"',
      "    ];",
      "    if (device.udid) {",
      "        // This has no effect if the app is already running.",
      '        args.push("--args", "-CurrentDeviceUDID", device.udid);',
      "    }",
      '    await (0, _spawnAsync().default)("open", args);',
      "}",
    ].join("\n"),
    [
      "async function openSimulatorAppAsync(device) {",
      "    // xcode27-devicehub-patch: Xcode 27 replaced Simulator.app with DeviceHub.app.",
      "    if (getDeviceHubAppPath()) {",
      "        if (device.udid) {",
      '            // "devices://device/open?id=<UDID>" opens/focuses the device in Device Hub.',
      '            await (0, _spawnAsync().default)("open", [`devices://device/open?id=${device.udid}`]);',
      "        } else {",
      '            await (0, _spawnAsync().default)("open", ["-b", "com.apple.dt.Devices"]);',
      "        }",
      "        return;",
      "    }",
      "    const args = [",
      '        "-a",',
      '        "Simulator"',
      "    ];",
      "    if (device.udid) {",
      "        // This has no effect if the app is already running.",
      '        args.push("--args", "-CurrentDeviceUDID", device.udid);',
      "    }",
      '    await (0, _spawnAsync().default)("open", args);',
      "}",
      "function getDeviceHubAppPath() {",
      "    // xcode27-devicehub-patch: resolve DeviceHub.app next to the selected Xcode.",
      "    try {",
      '        const developerDir = require("child_process").execSync("xcode-select -p", {',
      '            encoding: "utf8",',
      "            stdio: [",
      '                "ignore",',
      '                "pipe",',
      '                "ignore"',
      "            ]",
      "        }).trim();",
      '        const deviceHubApp = require("path").join(developerDir, "..", "Applications", "DeviceHub.app");',
      '        if (require("fs").existsSync(deviceHubApp)) {',
      "            return deviceHubApp;",
      "        }",
      "    } catch  {",
      "    }",
      "    return null;",
      "}",
    ].join("\n"),
    "openSimulatorAppAsync"
  );

  return out;
}

function patchAppleDeviceManager(source) {
  return replaceOnce(
    source,
    '        await _osascript().execAsync(`tell application "Simulator" to activate`);',
    [
      "        // xcode27-devicehub-patch: Xcode 27 replaced Simulator.app with DeviceHub.app.",
      "        try {",
      '            await _osascript().execAsync(`tell application "Simulator" to activate`);',
      "        } catch  {",
      '            await _osascript().execAsync(`tell application id "com.apple.dt.Devices" to activate`);',
      "        }",
    ].join("\n"),
    "activateWindowAsync"
  );
}

let patched = 0;
let failed = 0;

for (const target of targets) {
  if (!fs.existsSync(target.file)) {
    console.log(`[device-hub-patch] skipped ${target.name}: @expo/cli is not installed`);
    continue;
  }
  const source = fs.readFileSync(target.file, "utf8");
  if (source.includes(MARKER)) {
    console.log(`[device-hub-patch] already patched: ${target.name}`);
    continue;
  }
  let next;
  try {
    next = target.patch(source);
  } catch (error) {
    failed += 1;
    console.warn(`[device-hub-patch] could not patch ${target.name}: ${error.message}`);
    continue;
  }
  if (next === source) {
    console.warn(`[device-hub-patch] no changes made to ${target.name}`);
    continue;
  }
  fs.writeFileSync(target.file, next);
  patched += 1;
  console.log(`[device-hub-patch] patched: ${target.name}`);
}

if (patched === 0 && failed === 0) {
  console.log("[device-hub-patch] nothing to do");
}
