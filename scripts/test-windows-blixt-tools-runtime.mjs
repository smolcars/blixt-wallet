import assert from "node:assert/strict";
import fs from "node:fs";
import WebSocket from "ws";

// Run after `bun run windows`, with Metro listening on its normal port.
const targets = await fetch("http://localhost:8081/json/list").then((response) => response.json());
const target = targets.find(
  (entry) => entry.appId?.startsWith("BlixtWallet_") && entry.webSocketDebuggerUrl,
);
assert(target, "Start the Windows app with Metro before running the runtime checks");

const spec = fs.readFileSync(
  new URL("../src/turbomodules/NativeBlixtTools.ts", import.meta.url),
  "utf8",
);
const methods = [...spec.matchAll(/^  (\w+)\(/gm)].map((match) => match[1]);
const socket = new WebSocket(target.webSocketDebuggerUrl, { origin: "http://localhost:8081" });
let nextId = 0;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  const callback = pending.get(message.id);
  if (callback) {
    pending.delete(message.id);
    message.error
      ? callback.reject(new Error(JSON.stringify(message.error)))
      : callback.resolve(message.result);
  }
});
const timeout = setTimeout(() => {
  console.error("Runtime check timed out");
  socket.close();
  process.exit(1);
}, 30000);

try {
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", (event) => reject(event.error ?? new Error(event.message)), {
      once: true,
    });
  });
  const evaluate = (expression) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(
        JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true },
        }),
      );
    });

  // Hermes inspector versions differ in awaitPromise support, so expose only a
  // non-sensitive result and read it once the native promises have settled.
  const started = await evaluate(String.raw`
    globalThis.__blixtToolsRuntimeCheck = null;
    (async () => {
      try {
        const native = typeof globalThis.__turboModuleProxy === "function"
          ? globalThis.__turboModuleProxy("BlixtTools")
          : globalThis.nativeModuleProxy?.BlixtTools;
        if (!native) throw new Error("Native BlixtTools is not registered");
        for (const name of ${JSON.stringify(methods)}) {
          if (typeof native[name] !== "function") throw new Error("Missing method: " + name);
        }
        if (typeof native.onLndLog !== "function") throw new Error("Missing event emitter");
        const subscription = native.onLndLog(() => {});
        subscription.remove();
        const encoded = await native.generateSecureRandomAsBase64(32);
        if (encoded.length !== 44 || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) {
          throw new Error("Invalid 32-byte base64 result");
        }
        if (await native.generateSecureRandomAsBase64(0) !== "") throw new Error("Invalid zero-byte result");
        for (const length of [-1, 1.5, 1048577]) {
          let rejected = false;
          try { await native.generateSecureRandomAsBase64(length); }
          catch (error) { rejected = error.code === "E_BLIXT_TOOLS"; }
          if (!rejected) throw new Error("Invalid RNG request did not reject correctly");
        }
        let unsupported = false;
        try { await native.copyLndLog(); }
        catch (error) { unsupported = error.code === "E_NOT_SUPPORTED"; }
        if (!unsupported) throw new Error("Missing unsupported-operation rejection");
        const root = await native.getAppFolderPath();
        const files = await native.getFilesDir();
        const cache = await native.getCacheDir();
        if (!/^[A-Za-z]:\//.test(root) || !root.endsWith("/")) throw new Error("Invalid app directory");
        if (files !== root + "lnd/") throw new Error("LND directory mismatch");
        if (await native.getIntentStringData() !== null) throw new Error("Invalid nullable return");
        if (await native.observeLndLogFile() !== true) throw new Error("Live log observer did not start");
        if (await native.observeLndLogFile() !== true) throw new Error("Live log observer is not idempotent");
        native.log("i", "BlixtToolsTest", "Native module runtime verification");
        const logs = await native.saveLogs();
        const listed = await native.getInternalFiles();
        if (typeof listed[logs] !== "number") throw new Error("Log missing from native file listing");
        globalThis.__blixtToolsRuntimeCheck = {
          ok: true, root, files, cache, logs,
          registeredMethods: ${methods.length}, randomBytes: 32,
          flavor: native.getFlavor(), debug: native.getDebug()
        };
      } catch (error) {
        globalThis.__blixtToolsRuntimeCheck = { ok: false, error: String(error), stack: error.stack };
      }
    })();
    "started";
  `);
  assert(!started.exceptionDetails, JSON.stringify(started.exceptionDetails));
  let report;
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await evaluate("globalThis.__blixtToolsRuntimeCheck");
    report = response.result?.value;
    if (report) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(report?.ok, report ? JSON.stringify(report) : "Native promises did not settle");
  assert(fs.statSync(report.root).isDirectory());
  assert(fs.statSync(report.files).isDirectory());
  assert(fs.statSync(report.cache).isDirectory());
  assert(fs.statSync(report.root + "LocalDatabase").isDirectory());
  assert(fs.readFileSync(report.logs, "utf8").includes("Native module runtime verification"));
  console.log(JSON.stringify(report, null, 2));
  console.log(
    "PASS: native registration, event subscription, RNG, promise rejection, paths, persisted logging",
  );
} finally {
  clearTimeout(timeout);
  socket.close();
}
