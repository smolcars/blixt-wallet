import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { transformSync } from "@babel/core";

const source = fs.readFileSync(new URL("../src/utils/restart-app.ts", import.meta.url), "utf8");
const { code: outputText } = transformSync(source, {
  filename: "restart-app.ts",
  babelrc: false,
  configFile: false,
  plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
});

function load(platform, electrobun = false) {
  const calls = { alerts: [], stop: 0, restart: 0 };
  const deps = {
    "../i18n/i18n": { i18n: { t: (key) => key } },
    "react-native-turbo-lnd": { stopDaemon: async () => calls.stop++ },
    "../i18n/i18n.constants": {
      namespaces: { settings: { settings: "settings" }, common: "common" },
    },
    "../turbomodules/NativeBlixtTools": { restartApp: () => calls.restart++ },
    "../turbomodules/NativeLndmobileTools": { getStatus: () => 0 },
    "./alert": { Alert: { alert: (...args) => calls.alerts.push(args) } },
    "./constants": { PLATFORM: platform, IS_ELECTROBUN: electrobun },
    ".": { timeout: async () => {} },
  };
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require: (name) => {
      assert(name in deps, `Unexpected dependency: ${name}`);
      return deps[name];
    },
    console,
  });
  return { api: exports, calls };
}

// Unsupported restarts must only notify: no daemon stop, JS reload or second
// prompt when acknowledging the notice (including explicit stop requests).
for (const platform of ["windows", "ios", "macos", "web"]) {
  for (const entry of ["restartApp", "restartAppOrNotify", "confirm", "acknowledge", "notice"]) {
    const { api, calls } = load(platform);
    if (entry.endsWith("App") || entry === "restartAppOrNotify") {
      await api[entry]({ stopDaemonFirst: true });
    } else {
      api.showRestartNeededAlert({ mode: entry, stopDaemonFirst: true });
    }
    assert.equal(calls.alerts.length, 1, `${platform}/${entry}: expected one notice`);
    assert.equal(calls.alerts[0][1], "bitcoinNetwork.restartDialog.msg");
    assert.equal(
      calls.alerts[0][2],
      undefined,
      `${platform}/${entry}: notice must not restart on OK`,
    );
    assert.equal(calls.stop, 0);
    assert.equal(calls.restart, 0);
  }
}

for (const [platform, electrobun] of [
  ["android", false],
  ["web", true],
]) {
  const { api, calls } = load(platform, electrobun);
  await api.restartAppOrNotify();
  assert.equal(calls.stop, 1);
  assert.equal(calls.restart, 1);
  assert.equal(calls.alerts.length, 0);
  await api.restartApp({ stopDaemonFirst: false });
  assert.equal(calls.stop, 1);
  assert.equal(calls.restart, 2);
}
console.log(
  "PASS: manual restart notices preserve daemon/runtime; Android and Electrobun retain restart behavior",
);
