import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import WebSocket from "ws";

// This closes the running Debug app. Use a fresh launch for each mode:
//   stopped: before initializing LND
//   locked: start LND using the existing config, without unlocking the wallet
//   running: initialize the app normally, wait for RPC readiness, then close
// Uses the existing wallet through normal LND startup and shutdown.
const mode = process.argv[2] ?? "running";
assert(["stopped", "locked", "running"].includes(mode));
const targets = await fetch("http://localhost:8081/json/list").then((r) => r.json());
const target = targets.find((t) => t.appId?.startsWith("BlixtWallet_") && t.webSocketDebuggerUrl);
assert(target, "Launch the Windows Debug app with Metro first");
const socket = new WebSocket(target.webSocketDebuggerUrl, { origin: "http://localhost:8081" });
const pending = new Map();
let nextId = 0;
socket.on("message", (data) => {
  const message = JSON.parse(data);
  const callback = pending.get(message.id);
  if (callback) {
    pending.delete(message.id);
    message.error
      ? callback.reject(Error(message.error.message))
      : callback.resolve(message.result);
  }
});
const timeout = setTimeout(() => {
  console.error("Shutdown runtime test timed out; the app has not been force-closed");
  process.exit(1);
}, 90000);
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

try {
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  const started = await evaluate(`globalThis.__windowShutdownTest = null; (async () => {
    try {
      const getModule = path => {
        const entry = [...globalThis.__r.getModules()].find(([id,m]) =>
          (m.verboseName || "").replace(/\\\\/g,"/").endsWith(path));
        if (!entry) throw Error("Missing module: " + path);
        return globalThis.__r(entry[0]);
      };
      const native = name => typeof globalThis.__turboModuleProxy === "function"
        ? globalThis.__turboModuleProxy(name) : globalThis.nativeModuleProxy?.[name];
      if (!native("WindowsLifecycle")) throw Error("WindowsLifecycle module missing");
      const status = getModule("src/turbomodules/NativeLndmobileTools.ts").default;
      const tools = native("BlixtTools");
      const root = await tools.getAppFolderPath();
      const store = getModule("src/state/store.ts").default;
      const mode = ${JSON.stringify(mode)};
      if (mode === "running") {
        if (!store.getState().appReady) await store.getActions().initializeApp();
        for (let i = 0; i < 240 && !store.getState().lightning.rpcReady; ++i) {
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        if (!store.getState().lightning.rpcReady) throw Error("LND RPC never became ready");
      } else if (mode === "locked") {
        if (status.getStatus() !== 0 || store.getState().appReady) throw Error("Use a fresh app launch for locked mode");
        const lndPaths = ["src/index.ts", "lib/module/index.js", "lib/commonjs/index.js"];
        const lndEntry = [...globalThis.__r.getModules()].find(([id,m]) =>
          lndPaths.some(path => (m.verboseName || "").replace(/\\\\/g,"/")
            .endsWith("react-native-turbo-lnd/" + path)));
        if (!lndEntry) throw Error("TurboLnd JS module missing");
        const lnd = globalThis.__r(lndEntry[0]);
        await lnd.start("--logging.console.disable --lnddir=" + root + "lnd/");
        let state;
        for (let i = 0; i < 120; ++i) {
          state = await lnd.getState({});
          if (state.state === 1) break;
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        if (state.state !== 1) throw Error("Expected LOCKED wallet state; got " + state.state);
      }
      globalThis.__windowShutdownTest = {status:status.getStatus(), root};
    } catch (error) { globalThis.__windowShutdownTest = {error:error.message}; }
  })();`);
  assert(!started.exceptionDetails, JSON.stringify(started.exceptionDetails));
  let report;
  for (let i = 0; i < 260; ++i) {
    report = (await evaluate("globalThis.__windowShutdownTest")).result?.value;
    if (report) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(report && !report.error, report?.error ?? "No startup result");
  assert.equal(report.status, mode === "stopped" ? 0 : 1);
  const logPath = report.root + "blixt.log";
  const offset = (await fs.stat(logPath).catch(() => ({ size: 0 }))).size;
  socket.close();

  await promisify(execFile)("pwsh.exe", [
    "-NoProfile",
    "-Command",
    `
    $ErrorActionPreference = "Stop"
    $apps = @(Get-Process -Name BlixtWallet -ErrorAction Stop)
    if ($apps.Count -ne 1) { throw "Expected exactly one BlixtWallet process" }
    if (-not $apps[0].CloseMainWindow()) { throw "Could not request window closing" }
    if (-not $apps[0].WaitForExit(45000)) { throw "App is still running after 45 seconds; not forcing exit" }
  `,
  ]);
  const file = await fs.open(logPath, "r");
  let appended;
  try {
    const length = (await file.stat()).size - offset;
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, offset);
    appended = buffer.toString("utf8");
  } finally {
    await file.close();
  }
  const events = appended.split(/\r?\n/).filter((line) => line.includes("/WindowShutdown:"));
  if (mode === "running") {
    assert(
      events.some((line) => line.includes("requesting stopDaemon")),
      "Close never requested StopDaemon",
    );
    assert(
      events.some((line) => line.includes("getStatus=0; closing window")),
      "Exit did not observe status zero",
    );
  } else {
    assert(
      events.some((line) => line.includes("Allowing window close")),
      "Expected immediate closing",
    );
    assert(
      !events.some((line) => line.includes("requesting stopDaemon")),
      "Unexpected StopDaemon request",
    );
  }
  console.log(
    JSON.stringify({ mode, initialStatus: report.status, exited: true, events }, null, 2),
  );
} finally {
  clearTimeout(timeout);
  socket.close();
}
