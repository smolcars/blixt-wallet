import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

// Run on a fresh Debug launch, before Continue. Uses only synthetic directories
// under out/ and a loopback HTTP server. Never opens the wallet's real graph.
// Optional argument: a synthetic Bolt graph fixture for download/merge testing.
// Cancellation is last: liblnd's cancellation context lasts for this process.
const output = fileURLToPath(new URL("../out/", import.meta.url));
await fs.mkdir(output, { recursive: true });
const root = await fs.mkdtemp(path.join(output, "speedloader-runtime-"));
const graph = process.argv[2] ? await fs.readFile(process.argv[2]) : null;
const requests = [];
const server = http.createServer((req, res) => {
  requests.push(req.url);
  if (req.url.startsWith("/cancel/")) return; // Wait for native cancellation.
  if (req.url.startsWith("/error/")) return res.end("malformed-checksum\n");
  if (req.url.endsWith("MD5SUMS")) {
    const hash = req.url.startsWith("/merge/")
      ? createHash("md5").update(graph).digest("hex")
      : "00000000000000000000000000000000";
    return res.end(`${hash}  graph-001d.db\n`);
  }
  res.end(req.url.startsWith("/merge/") ? graph : Buffer.from("synthetic graph bytes"));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const service = `http://127.0.0.1:${server.address().port}`;
const targets = await fetch("http://localhost:8081/json/list").then((r) => r.json());
const target = targets.find((t) => t.appId?.startsWith("BlixtWallet_") && t.webSocketDebuggerUrl);
assert(target, "Launch the Windows Debug app with Metro first");
const socket = new WebSocket(target.webSocketDebuggerUrl, { origin: "http://localhost:8081" });
let nextId = 0;
const pending = new Map();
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
  console.error("Speedloader runtime test timed out");
  process.exit(1);
}, 60000);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const evaluate = async (expression) => {
  const response = await new Promise((resolve, reject) => {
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
  assert(!response.exceptionDetails, JSON.stringify(response.exceptionDetails));
  return response.result?.value;
};
const directories = async (name) => {
  const cache = path.join(root, name, "cache");
  const files = path.join(root, name, "files");
  await fs.mkdir(cache, { recursive: true });
  await fs.mkdir(files, { recursive: true });
  return [cache, files];
};
const start = async (name, dirs, resultKey = "__speedloaderResult") => {
  const args = JSON.stringify([`${service}/${name}`, ...dirs]);
  await evaluate(`globalThis.${resultKey} = null;
    globalThis.__speedloaderTest.gossipSync(...${args}).then(
      value => globalThis.${resultKey} = {value},
      error => globalThis.${resultKey} = {error:error.message}); undefined;`);
};
const wait = async (resultKey = "__speedloaderResult") => {
  for (let i = 0; i < 160; ++i) {
    const result = await evaluate(`globalThis.${resultKey}`);
    if (result) return result;
    await delay(100);
  }
  throw Error(`No native callback for ${resultKey}`);
};

try {
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  for (let i = 0; i < 100; ++i) {
    if (await evaluate("typeof globalThis.__r === 'function' && !!globalThis.__r.getModules"))
      break;
    await delay(250);
  }
  await evaluate(String.raw`
    const getModule = path => {
      const entry = [...__r.getModules()].find(([id,m]) =>
        (m.verboseName || "").replace(/\\/g,"/").endsWith(path));
      if (!entry) throw Error("Missing shared module: " + path);
      return __r(entry[0]).default;
    };
    if (getModule("src/turbomodules/NativeLndmobileTools.ts").getStatus() !== 0)
      throw Error("Use a fresh launch before starting LND");
    globalThis.__speedloaderTest = getModule("src/turbomodules/NativeSpeedloader.ts");
    if (typeof __speedloaderTest.gossipSync !== "function" ||
        typeof __speedloaderTest.cancelGossipSync !== "function") throw Error("Missing native methods");
    __speedloaderTest.cancelGossipSync(); // Idle cancellation must not poison future syncs.
    undefined;
  `);

  const report = { root };
  const skipDirs = await directories("skip");
  await fs.writeFile(path.join(skipDirs[0], "lastrun"), "");
  await start("skip", skipDirs);
  report.skip = await wait();
  assert.equal(report.skip.value, "skip_time_constraint");
  assert.equal(requests.length, 0);

  await start("error", await directories("error"));
  report.error = await wait();
  assert.match(report.error.error, /unexpected_checksum_line_fmt/);

  const checksumDirs = await directories("checksum");
  await start("checksum", checksumDirs);
  report.checksum = await wait();
  assert.equal(report.checksum.value, "skip_checksum_failed");
  assert(requests.some((url) => url === "/checksum/mainnet/graph/graph-001d.db"));
  // liblnd can leave the rejected cache file on Windows (it removes it before
  // closing its handle), but must never merge it into the destination graph.
  assert.equal(await fs.stat(path.join(checksumDirs[1], "data")).catch(() => null), null);

  if (graph) {
    const mergeDirs = await directories("merge");
    await start("merge", mergeDirs);
    report.merge = await wait();
    assert.match(report.merge.value, /done_commit_err=<nil>/);
    assert(
      (await fs.stat(path.join(mergeDirs[1], "data", "graph", "mainnet", "channel.db"))).size > 0,
    );
  }

  await start("cancel", await directories("cancel"));
  for (let i = 0; i < 100 && !requests.some((url) => url.startsWith("/cancel/")); ++i)
    await delay(50);
  assert(
    requests.some((url) => url.startsWith("/cancel/")),
    "Native HTTP request never started",
  );
  await start("duplicate", await directories("duplicate"), "__speedloaderDuplicate");
  report.duplicate = await wait("__speedloaderDuplicate");
  assert.equal(report.duplicate.error, "Gossip sync is already running");
  await evaluate("__speedloaderTest.cancelGossipSync(); undefined;");
  report.cancel = await wait();
  assert.equal(report.cancel.error, "Gossip sync cancelled by user");
  assert.equal(
    requests.some((url) => url.startsWith("/duplicate/")),
    false,
  );
  await delay(300); // Let the terminal native callback release its request.
  assert.equal((await evaluate("globalThis.__speedloaderResult")).error, report.cancel.error);
  await start("after-cancel", await directories("after-cancel"));
  report.afterCancel = await wait();
  assert.equal(report.afterCancel.error, "context canceled");
  assert.equal(
    requests.some((url) => url.startsWith("/after-cancel/")),
    false,
  );
  report.requests = requests;
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearTimeout(timeout);
  socket.close();
  server.closeAllConnections();
  server.close();
}
