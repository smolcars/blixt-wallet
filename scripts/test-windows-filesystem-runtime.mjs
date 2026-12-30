import assert from "node:assert/strict";
import fs from "node:fs/promises";
import WebSocket from "ws";

// Run against a Debug app with Metro. Exercises the public package API with
// synthetic files in the app's temporary directory; never opens wallet files.
const targets = await fetch("http://localhost:8081/json/list").then((r) => r.json());
const target = targets.find((t) => t.appId?.startsWith("BlixtWallet_") && t.webSocketDebuggerUrl);
assert(target, "Launch the Windows Debug app with Metro first");
const socket = new WebSocket(target.webSocketDebuggerUrl, { origin: "http://localhost:8081" });
const pending = new Map();
let nextId = 0;
socket.on("message", (data) => {
  const message = JSON.parse(data);
  const callback = pending.get(message.id);
  if (!callback) return;
  pending.delete(message.id);
  if (message.error) callback.reject(Error(message.error.message));
  else callback.resolve(message.result);
});
const timeout = setTimeout(() => {
  console.error("Filesystem runtime check timed out");
  process.exit(1);
}, 60000);
const evaluate = async (expression) => {
  const result = await new Promise((resolve, reject) => {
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
  assert(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
  return result.result?.value;
};
try {
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  await evaluate(String.raw`
    globalThis.__filesystemReport = null;
    (async () => {
      let root;
      let rnfs;
      let step = 'module lookup';
      try {
        const entry = [...__r.getModules()].find(([id, m]) =>
          /@dr\.pogodin\/react-native-fs\/(src|lib\/module)\/index\.(ts|js)$/.test(
            (m.verboseName || '').replace(/\\/g, '/')));
        if (!entry) throw Error('Filesystem JS module not found');
        rnfs = __r(entry[0]);
        root = rnfs.TemporaryDirectoryPath.replace(/\\/g, '/') +
          '/blixt-rnfs-test-' + Date.now() + '-' + Math.random().toString(16).slice(2);
        step = 'mkdir';
        await rnfs.mkdir(root);
        const check = (condition, message) => { if (!condition) throw Error(message); };
        const text = 'Blixt — åäö 日本語 ⚡';
        step = 'UTF-8';
        await rnfs.writeFile(root + '/unicode.txt', text, 'utf8');
        check(await rnfs.readFile(root + '/unicode.txt', 'utf8') === text, 'UTF-8 round trip');
        step = 'append';
        await rnfs.appendFile(root + '/unicode.txt', '\nappended', 'utf8');
        check(await rnfs.readFile(root + '/unicode.txt', 'utf8') === text + '\nappended', 'Append');
        step = 'binary';
        await rnfs.writeFile(root + '/binary.bin', 'AAECf4D+/w==', 'base64');
        check(await rnfs.readFile(root + '/binary.bin', 'base64') === 'AAECf4D+/w==', 'Binary round trip');
        step = 'partial read';
        check(await rnfs.read(root + '/binary.bin', 3, 2, 'base64') === 'An+A', 'Partial read');
        step = 'partial write';
        await rnfs.write(root + '/binary.bin', '/w==', 1, 'base64');
        check(await rnfs.readFile(root + '/binary.bin', 'base64') === 'AP8Cf4D+/w==', 'Partial write');
        step = 'empty write';
        await rnfs.writeFile(root + '/empty', '', 'base64');
        step = 'empty read';
        check(await rnfs.readFile(root + '/empty', 'base64') === '', 'Empty round trip');
        step = 'empty append/write';
        await rnfs.appendFile(root + '/binary.bin', '', 'base64');
        await rnfs.write(root + '/binary.bin', '', 0, 'base64');
        check(await rnfs.readFile(root + '/binary.bin', 'base64') === 'AP8Cf4D+/w==', 'Empty writes preserve existing bytes');
        step = 'copy/move';
        await rnfs.copyFile(root + '/binary.bin', root + '/copy.bin');
        await rnfs.moveFile(root + '/copy.bin', root + '/moved.bin');
        check(await rnfs.exists(root + '/moved.bin'), 'Move destination');
        check(!(await rnfs.exists(root + '/copy.bin')), 'Move source');
        step = 'stat/list';
        const stat = await rnfs.stat(root + '/moved.bin');
        check(stat.isFile() && Number(stat.size) === 7, 'Stat');
        const listed = await rnfs.readDir(root);
        check(listed.some(item => item.name === 'moved.bin' && item.isFile()), 'Directory listing');
        let rejected = false;
        try { await rnfs.readFile(root + '/missing', 'base64'); }
        catch { rejected = true; }
        check(rejected, 'Missing file must reject');
        globalThis.__filesystemReport = { root, text: text + '\nappended' };
      } catch (error) {
        if (root && rnfs) { try { await rnfs.unlink(root); } catch {} }
        globalThis.__filesystemReport = { error: step + ': ' + (error?.message || JSON.stringify(error) || String(error)) };
      }
    })(); undefined;
  `);
  let report;
  for (let i = 0; i < 200; ++i) {
    report = await evaluate("globalThis.__filesystemReport");
    if (report) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert(report && !report.error, report?.error ?? "No filesystem result");
  // Confirm that writes reached the disk, not a JS memory shim.
  try {
    assert.equal(await fs.readFile(report.root + "/unicode.txt", "utf8"), report.text);
    assert.deepEqual(
      await fs.readFile(report.root + "/moved.bin"),
      Buffer.from([0, 255, 2, 127, 128, 254, 255]),
    );
  } finally {
    await evaluate(String.raw`
      globalThis.__filesystemCleaned = false;
      const moduleEntry = [...__r.getModules()].find(([id, m]) =>
        /@dr\.pogodin\/react-native-fs\/(src|lib\/module)\/index\.(ts|js)$/.test(
          (m.verboseName || '').replace(/\\/g, '/')));
      __r(moduleEntry[0]).unlink(__filesystemReport.root).then(
        () => { globalThis.__filesystemCleaned = true; }); undefined;
    `);
    for (let i = 0; i < 100; ++i) {
      if (await evaluate("globalThis.__filesystemCleaned")) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(await evaluate("globalThis.__filesystemCleaned"), true);
    await assert.rejects(fs.stat(report.root), { code: "ENOENT" });
  }
  console.log(
    "PASS: public RNFS API, UTF-8/binary/empty files, append, partial I/O, copy/move, stat/list, rejection, disk persistence, cleanup",
  );
} finally {
  clearTimeout(timeout);
  socket.close();
}
