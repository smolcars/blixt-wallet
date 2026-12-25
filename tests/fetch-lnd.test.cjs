const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("postinstall caches a successful LND download by version", (t) => {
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
  write(fetch, "process.exit(1);");
  assert.equal(install().status, 1);
  assert.equal(fs.existsSync(marker), false);

  write(fetch, 'if (process.platform === "win32" && process.env.PSModulePath) process.exit(1);');
  const downloaded = install();
  assert.equal(downloaded.status, 0, downloaded.stderr);
  assert.equal(fs.readFileSync(marker, "utf8"), "1.0.0");

  write(fetch, "throw new Error('unexpected second download');");
  const cached = install();
  assert.equal(cached.status, 0, cached.stderr);
});
