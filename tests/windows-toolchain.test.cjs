const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { generate, sync } = require("../scripts/sync-windows-package.cjs");
const root = require("../package.json");
const overrides = require("../windows/dependency-overrides.json");

test("Windows inherits shared dependencies while isolating RNW versions", () => {
  sync(true);
  const next = structuredClone(root);
  next.dependencies.react = "test-shared-update";
  next.dependencies["react-native"] = "test-mobile-update";
  const generated = generate(next, overrides);
  assert.equal(generated.dependencies.react, "test-shared-update");
  assert.equal(generated.dependencies["react-native"], overrides.dependencies["react-native"]);
  assert.equal(root.dependencies["react-native-windows"], undefined);
});

test("Windows reuses shared fallbacks and excludes other installed runtimes", () => {
  const metro = require("../windows/metro.config");
  const blocked = (p) => metro.resolver.blockList.some((rule) => rule.test(path.resolve(p)));
  assert(blocked("node_modules/react/index.js"));
  assert(blocked("macos/node_modules/react/index.js"));
  assert(!blocked("windows/node_modules/react/index.js"));
  assert(!blocked("windows/camera/src/BlixtCameraPreviewNativeComponent.ts"));
  assert(blocked("windows/BlixtWallet/x64/Debug/generated.js"));
  for (const [name, file] of Object.entries({
    "@notifee/react-native": "notifee-react-native.js",
    "react-native-keyboard-controller": "react-native-keyboard-controller.js",
    "react-native-permissions": "react-native-permissions.js",
    "react-native-nitro-tor": "react-native-nitro-tor.js",
    "@react-native-documents/picker": "react-native-documents-picker.js",
    "@react-native-community/geolocation": "react-native-geolocation.js",
    "react-native-maps": "react-native-maps.js",
  })) {
    const result = metro.resolver.resolveRequest(
      { originModulePath: path.resolve("src/App.tsx") },
      name,
      "windows",
    );
    assert.equal(result.filePath, path.resolve("src/shims", file));
  }
});

test("Babel uses Windows tooling without changing mobile resolution", () => {
  const babel = require("@babel/core");
  for (const platform of ["windows", "android", "windows", "ios"]) {
    const config = babel.loadPartialConfig({
      filename: path.resolve("src/App.tsx"),
      caller: { name: "metro", platform },
    });
    const expected =
      platform === "windows"
        ? "../windows/node_modules/@react-native/babel-preset"
        : "@react-native/babel-preset";
    assert.equal(config.options.presets[0].file.resolved, require.resolve(expected));
  }
});
