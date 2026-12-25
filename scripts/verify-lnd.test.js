const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { verifyAndroid } = require("./verify-lnd");

test("check cached libraries, version and build source against the manifest", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "blixt-lnd-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const version = "0.0.24";
  const lnd = { repository: "owner/lnd", ref: "a".repeat(40), tag: "cgo-v0.22.0-beta-r1" };
  const archive = "sha256:" + "b".repeat(64);
  const files = {};
  const libs = path.join(root, "android/src/main/jniLibs");
  for (const abi of ["arm64-v8a", "armeabi-v7a", "x86", "x86_64"]) {
    fs.mkdirSync(path.join(libs, abi), { recursive: true });
    fs.writeFileSync(path.join(libs, abi, "liblnd.so"), abi);
    files[abi + "/liblnd.so"] = "sha256:" + createHash("sha256").update(abi).digest("hex");
  }
  const manifest = {
    version,
    revision: "c".repeat(40),
    lnd,
    assets: { "liblnd-android.zip": archive },
    builds: { android: { source: { ...lnd }, archive, files } },
  };
  const save = () => fs.writeFileSync(path.join(root, "artifacts.json"), JSON.stringify(manifest));
  save();
  assert.deepEqual(verifyAndroid(root, version), {
    revision: manifest.revision,
    lnd,
    archive,
    files,
  });
  assert.throws(() => verifyAndroid(root, "0.0.25"), /manifest/);
  manifest.builds.android.source.ref = "d".repeat(40);
  save();
  assert.throws(() => verifyAndroid(root, version), /manifest/);
  manifest.builds.android.source.ref = lnd.ref;
  save();
  const file = path.join(libs, "x86", "liblnd.so");
  fs.writeFileSync(file, "old build");
  assert.throws(() => verifyAndroid(root, version), /checksum/);
  fs.unlinkSync(file);
  assert.throws(() => verifyAndroid(root, version), /ENOENT/);
});
