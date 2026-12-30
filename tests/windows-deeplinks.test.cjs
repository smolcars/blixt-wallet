const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const babel = require("@babel/core");

function harness() {
  let listener,
    ready = false,
    queue = [],
    release;
  let polls = 0,
    subscriptions = 0;
  const nav = {
    isReady: () => ready,
    getRootState: () => ({ routeNames: ["Send"] }),
    getCurrentRoute: () => ({ name: "Overview" }),
  };
  const imports = {
    "react-native": {
      DeviceEventEmitter: {
        addListener: (_name, callback) => {
          subscriptions++;
          listener = callback;
          return {};
        },
      },
      TurboModuleRegistry: {
        getEnforcing: () => ({
          getPendingURLs: async () => {
            polls++;
            const batch = queue;
            queue = [];
            return batch;
          },
        }),
      },
    },
    "./navigation": { getNavigator: () => nav },
    "./index": {
      waitUntilTrue: async (predicate) => {
        if (!predicate())
          await new Promise((resolve) => {
            release = resolve;
          });
        assert(predicate());
      },
    },
  };
  const filename = "src/utils/windows-deeplinks.windows.ts";
  const { code } = babel.transformSync(fs.readFileSync(filename, "utf8"), {
    filename,
    babelrc: false,
    configFile: false,
    plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", code)(
    (name) => imports[name],
    module,
    module.exports,
  );
  return {
    start: module.exports.startWindowsDeeplinks,
    push: (url) => {
      queue.push(url);
      listener?.();
    },
    ready: () => {
      ready = true;
      release?.();
    },
    wake: () => listener(),
    counts: () => ({ polls, subscriptions }),
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("cold links wait for navigation and are consumed once, preserving URL text", async () => {
  const h = harness(),
    received = [];
  const url = "lnurlp://example.org/CaseSensitive?token=AbC";
  h.push(url);
  h.start(async (value) => received.push(value));
  h.start(async () => assert.fail("Duplicate subscription"));
  await settle();
  assert.equal(h.counts().polls, 0);
  h.ready();
  await settle();
  assert.deepEqual(received, [url]);
  h.wake();
  await settle();
  assert.deepEqual(received, [url]);
  assert.equal(h.counts().subscriptions, 1);
});

test("activation arriving during an asynchronous handler is drained in order", async () => {
  const h = harness(),
    received = [];
  let finish;
  h.ready();
  h.push("lightning:first");
  h.start(async (value) => {
    received.push(value);
    if (value === "lightning:first")
      await new Promise((resolve) => {
        finish = resolve;
      });
  });
  await settle();
  h.push("lightning:second");
  finish();
  await settle();
  assert.deepEqual(received, ["lightning:first", "lightning:second"]);
});

test("Windows protocol registrations match macOS", () => {
  const mac = fs
    .readFileSync("macos/BlixtWallet/Info.plist", "utf8")
    .split("<key>CFBundleURLSchemes</key>")[1]
    .split("</array>")[0];
  const expected = [...mac.matchAll(/<string>(.*?)<\/string>/g)].map((m) => m[1]).sort();
  const windows = fs.readFileSync("windows/BlixtWallet.Package/Package.appxmanifest", "utf8");
  assert.deepEqual(
    [...windows.matchAll(/<uap:Protocol Name="(.*?)"/g)].map((m) => m[1]).sort(),
    expected,
  );
});
