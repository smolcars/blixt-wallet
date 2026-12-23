const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("postinstall verifies LND artifacts even when the installed version is cached", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "blixt-fetch-lnd-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lnd = path.join(root, "node_modules/react-native-turbo-lnd");
  const script = path.join(root, "scripts/fetch-lnd-if-needed.js");
  const marker = path.join(root, ".react-native-turbo-lnd-version");
  const fetch = path.join(lnd, "fetch-lnd.js");
  function write(file, contents) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  const install = () =>
    spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PSModulePath: "incompatible PowerShell modules" },
    });

  write(script, fs.readFileSync(path.resolve(__dirname, "../scripts/fetch-lnd-if-needed.js")));
  write(path.join(root, "package.json"), "{}");
  write(path.join(lnd, "package.json"), JSON.stringify({ version: "1.0.0" }));
  write(path.join(lnd, "ios/Lndmobile.xcframework/Info.plist"), "plist");
  write(path.join(lnd, "android/src/main/jniLibs/arm64-v8a/liblnd.so"), "arm64");
  write(fetch, "// Simulate a downloader that reports success despite a missing file.");
  const incomplete = install();
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stderr, /x86_64\/liblnd\.so/);
  assert.match(incomplete.stderr, /ios-arm64\/liblnd\.a/);
  assert.match(incomplete.stderr, /ios-arm64_x86_64-simulator\/liblnd\.a/);
  assert.equal(fs.existsSync(marker), false);

  write(path.join(lnd, "android/src/main/jniLibs/x86_64/liblnd.so"), "x86_64");
  write(path.join(lnd, "ios/Lndmobile.xcframework/ios-arm64/liblnd.a"), "");
  write(marker, "1.0.0");
  write(
    fetch,
    `
    if (process.platform === "win32" && process.env.PSModulePath) process.exit(1);
    const fs = require("node:fs");
    for (const slice of ["ios-arm64", "ios-arm64_x86_64-simulator"]) {
      const dir = __dirname + "/ios/Lndmobile.xcframework/" + slice;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(dir + "/liblnd.a", slice);
    }
  `,
  );
  const repaired = install();
  assert.equal(repaired.status, 0, repaired.stderr);
  write(fetch, "throw new Error('unexpected second download');");
  const cached = install();
  assert.equal(cached.status, 0, cached.stderr);
});
