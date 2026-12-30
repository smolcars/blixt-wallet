import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";

// Requires the rebuilt Windows app and Metro on 8081. Tests only a unique
// synthetic key, removes it in finally, and never returns existing secrets.
const targets = await fetch("http://localhost:8081/json/list").then((r) => r.json());
const target = targets.find(
  (entry) => entry.appId?.startsWith("BlixtWallet_") && entry.webSocketDebuggerUrl,
);
assert(target, "Start the rebuilt Windows app with Metro first");
const socket = new WebSocket(target.webSocketDebuggerUrl, { origin: "http://localhost:8081" });
const pending = new Map();
let id = 0;
socket.addEventListener("message", (event) => {
  const response = JSON.parse(event.data);
  const callback = pending.get(response.id);
  if (callback) {
    pending.delete(response.id);
    response.error
      ? callback.reject(new Error("Inspector request failed"))
      : callback.resolve(response.result);
  }
});
const timeout = setTimeout(() => {
  console.error("Keystore runtime test timed out");
  socket.close();
  process.exitCode = 1;
}, 30000);

try {
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const evaluate = (expression) =>
    new Promise((resolve, reject) => {
      const requestId = ++id;
      pending.set(requestId, { resolve, reject });
      socket.send(
        JSON.stringify({
          id: requestId,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true },
        }),
      );
    });
  const key = `__synthetic_keystore_test_${randomUUID()}`;
  const started = await evaluate(`
    globalThis.__blixtKeystoreTest = null;
    (async () => {
      let api;
      let owned = false;
      let ok = false;
      let stage = "registration";
      const key = ${JSON.stringify(key)};
      try {
        const native = typeof globalThis.__turboModuleProxy === "function"
          ? globalThis.__turboModuleProxy("BlixtKeystore")
          : globalThis.nativeModuleProxy?.BlixtKeystore;
        if (!native) throw new Error();
        for (const name of ["getItem", "setItem", "removeItem"]) {
          if (typeof native[name] !== "function") throw new Error();
        }
        stage = "Windows facade resolution";
        const entry = [...globalThis.__r.getModules()].find(([id, module]) =>
          /[\\\\/]storage[\\\\/]keystore.windows.ts$/.test(module.verboseName || ""));
        if (!entry) throw new Error();
        api = globalThis.__r(entry[0]);
        stage = "missing key";
        if (await api.getItem(key) !== null) throw new Error();
        owned = true;
        stage = "native promise and Unicode roundtrip";
        await api.setItem(key, "synthetic-\\u00e5\\u6f22\\u5b57\\ud83d\\udd12");
        if (await native.getItem(key) !== "synthetic-\\u00e5\\u6f22\\u5b57\\ud83d\\udd12") throw new Error();
        stage = "overwrite and empty string";
        await api.setItem(key, "");
        if (await api.getItem(key) !== "") throw new Error();
        stage = "JSON wrapper";
        await api.setItemObject(key, ["synthetic", "seed"]);
        if (JSON.stringify(await api.getItemObject(key)) !== '["synthetic","seed"]') throw new Error();
        stage = "native rejection";
        let rejected = false;
        try { await native.setItem(key, "x".repeat(1024 * 1024)); }
        catch (error) { rejected = error.code === "E_BLIXT_KEYSTORE"; }
        if (!rejected) throw new Error();
        stage = "delete";
        await api.removeItem(key);
        if (await api.getItem(key) !== null) throw new Error();
        ok = true;
      } catch (_) {
        // Report only the test stage, never exception payloads or stored values.
      } finally {
        if (owned) {
          try { await api.removeItem(key); }
          catch (_) { ok = false; stage = "synthetic-key cleanup"; }
        }
        globalThis.__blixtKeystoreTest = { ok, stage };
      }
    })();
    "started";
  `);
  assert(
    !started.exceptionDetails,
    `Could not start runtime test: ${started.exceptionDetails?.text ?? ""} ${started.exceptionDetails?.exception?.description ?? ""}`,
  );
  let report;
  for (let attempt = 0; attempt < 150; attempt++) {
    report = (await evaluate("globalThis.__blixtKeystoreTest")).result?.value;
    if (report) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(report?.ok, `Keystore runtime test failed at ${report?.stage ?? "timeout"}`);
  console.log(
    "PASS: native registration, Windows facade, read/write/delete, Unicode, empty values, JSON helpers and native promise rejection; synthetic key removed",
  );
} finally {
  clearTimeout(timeout);
  socket.close();
}
