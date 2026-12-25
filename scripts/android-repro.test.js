const { afterEach, beforeEach, test } = require("bun:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join } = require("node:path");
const { crc32, deflateRawSync } = require("node:zlib");
const { createHash } = require("node:crypto");
const { AndroidArchive } = require("./android-archive");
const {
  APK,
  BUNDLE,
  MANIFEST,
  payload,
  checkRelease,
  compareBuilds,
  compareReleases,
  copyCandidates,
  sign,
  unsignedHash,
} = require("./android-repro");

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(join(os.tmpdir(), "blixt-test-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

// Small ZIP fixtures, including duplicate names, APK blocks and padding that
// general-purpose ZIP writers don't expose.
function zip(path, files, { compressed = false, block, padding = 0 } = {}) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [filename, value] of files) {
    const name = Buffer.from(filename);
    const bytes = Buffer.from(value);
    const body = compressed ? deflateRawSync(bytes) : bytes;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(compressed ? 8 : 0, 8);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, body);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += header.length + name.length + body.length;
  }
  if (block !== undefined) {
    const size = Buffer.alloc(8);
    size.writeBigUInt64LE(BigInt(24 + block.length));
    const gap = Buffer.alloc((4096 - (offset % 4096)) % 4096, padding);
    local.push(gap, size, Buffer.from(block), size, Buffer.from("APK Sig Block 42"));
    offset += gap.length + 32 + block.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(path, Buffer.concat([...local, directory, end]));
  return path;
}

const entries = [
  ["classes.dex", "code"],
  ["resources.arsc", "res"],
];
const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function release(name, { reversed = false, changeBundle = false } = {}) {
  const dir = join(tmp, name);
  fs.mkdirSync(dir);
  const apk = zip(join(dir, APK), reversed ? [...entries].reverse() : entries);
  const aab = zip(join(dir, BUNDLE), [["base/dex/classes.dex", changeBundle ? "other" : "code"]]);
  fs.writeFileSync(
    join(dir, MANIFEST),
    JSON.stringify({
      wallet: "abc",
      unsigned: { [APK]: hash(apk), [BUNDLE]: hash(aab) },
      payload: payload(new AndroidArchive(apk)),
      bundlePayload: payload(new AndroidArchive(aab)),
    }),
  );
  return dir;
}

test("payload ignores order, compression and JAR signatures", () => {
  const a = zip(join(tmp, "a.apk"), [...entries, ["META-INF/KEY.RSA", "sig"]]);
  const b = zip(
    join(tmp, "b.apk"),
    [...entries].reverse().concat([["META-INF/MANIFEST.MF", "m"]]),
    { compressed: true },
  );
  compareBuilds(a, b);
});

test("report added, missing and changed entries including non-signature metadata", () => {
  const a = zip(join(tmp, "a.apk"), [
    ["classes.dex", "a"],
    ["META-INF/services/x", "x"],
  ]);
  const b = zip(join(tmp, "b.apk"), [
    ["classes.dex", "b"],
    ["lib/x.so", "x"],
  ]);
  assert.throws(() => compareBuilds(a, b), /META-INF\/services\/x\nclasses\.dex\nlib\/x\.so/);
});

test("reject empty payloads, duplicate entries and corrupt files", () => {
  const path = join(tmp, APK);
  assert.throws(() => payload(new AndroidArchive(zip(path, [["META-INF/CERT.SF", "s"]]))), /Empty/);
  assert.throws(() => new AndroidArchive(zip(path, [...entries, ...entries])), /Duplicate/);
  const file = fs.readFileSync(zip(path, entries));
  file[30 + "classes.dex".length] ^= 1;
  fs.writeFileSync(path, file);
  assert.throws(() => payload(new AndroidArchive(path)), /checksum/);
  fs.truncateSync(path, file.length - 1);
  assert.throws(() => new AndroidArchive(path), /central directory/);
});

test("strict APK comparison accepts only signing differences", () => {
  const unsigned = zip(join(tmp, "unsigned.apk"), entries);
  const first = zip(join(tmp, "first.apk"), entries, { block: "aa" });
  const second = zip(join(tmp, "second.apk"), entries, { block: "bb" });
  compareBuilds(first, second, true);
  compareBuilds(unsigned, first, true);
  assert.throws(() => compareBuilds(unsigned, unsigned, true), /signing block/);
  const altered = zip(join(tmp, "altered.apk"), entries, { block: "aa", padding: 1 });
  assert.throws(() => compareBuilds(first, altered, true), /outside the signing block/);
  assert.throws(() => compareBuilds(altered, unsigned, true), /differs from the unsigned ZIP/);
  const reordered = zip(join(tmp, "order.apk"), [...entries].reverse());
  assert.throws(() => compareBuilds(first, reordered, true), /differs from the unsigned ZIP/);
});

test("release gate requires identical APK, AAB and manifest bytes", () => {
  const first = release("first");
  const second = release("second");
  compareReleases(first, second, "abc");
  assert.throws(
    () => compareReleases(first, release("order", { reversed: true }), "abc"),
    /Byte mismatch.*apk/,
  );
  assert.throws(
    () => compareReleases(first, release("different", { changeBundle: true }), "abc"),
    /base\/dex\/classes.dex/,
  );
  fs.appendFileSync(join(second, MANIFEST), "\n");
  assert.throws(() => compareReleases(first, second, "abc"), /Byte mismatch.*manifest/);
});

test("copy only the fixed filenames from an Actions ZIP or extracted directory", () => {
  const folder = release("release");
  const files = [APK, BUNDLE, MANIFEST].map((name) => [name, fs.readFileSync(join(folder, name))]);
  const handoff = zip(join(tmp, "verified.zip"), files, { compressed: true });
  for (const [source, target] of [
    [handoff, "zip"],
    [folder, "directory"],
  ]) {
    const dir = join(tmp, target);
    fs.mkdirSync(dir);
    copyCandidates(source, dir);
    compareReleases(folder, dir, "abc");
  }
  const dir = join(tmp, "refuse");
  fs.mkdirSync(dir);
  zip(handoff, files.slice(1));
  assert.throws(() => copyCandidates(handoff, dir), /three files/);
  zip(handoff, [...files, ["../escape", "bad"]]);
  assert.throws(() => copyCandidates(handoff, dir), /three files/);
  zip(handoff, [...files, files[0]]);
  assert.throws(() => copyCandidates(handoff, dir), /Duplicate/);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.ok(!fs.existsSync(join(tmp, "escape")));
});

test("reject a wrong revision, manifest digest, or modified artifact before signing", () => {
  const directory = release("release");
  const checksum = hash(join(directory, MANIFEST));
  checkRelease(directory, "abc", checksum.toUpperCase());
  assert.throws(() => checkRelease(directory, "old", checksum), /revision/);
  assert.throws(() => checkRelease(directory, "abc", "0".repeat(64)), /Manifest SHA-256/);
  zip(join(directory, BUNDLE), [["base/dex/classes.dex", "changed"]]);
  assert.throws(() => checkRelease(directory, "abc", checksum), /differs from the manifest/);
});

test("reject signed APKs and bundles before signing", () => {
  const jar = zip(join(tmp, BUNDLE), [["META-INF/KEY.SF", "sig"]]);
  assert.throws(() => unsignedHash(jar), /JAR signature/);
  assert.throws(
    () => unsignedHash(zip(join(tmp, APK), entries, { block: "sig" })),
    /APK signing block/,
  );
});

test("compare APK to manifest, and require matching metadata for two manifests", () => {
  const dir = release("release");
  const a = join(dir, MANIFEST);
  const b = join(tmp, MANIFEST);
  const manifest = JSON.parse(fs.readFileSync(a, "utf8"));
  fs.writeFileSync(b, JSON.stringify({ ...manifest, wallet: "other" }));
  compareBuilds(join(dir, APK), a);
  assert.throws(() => compareBuilds(a, b), /metadata/);
  assert.throws(() => compareBuilds(a, join(dir, APK), true), /two APKs/);
});

test("sign requires the verified digest, a new destination and complete upload credentials", () => {
  const out = join(tmp, "signed");
  const args = { alias: "app", keystore: "test" };
  assert.throws(() => sign(tmp, out, args), /--manifest-sha256/);
  assert.throws(() => sign(tmp, tmp, args), /new directory/);
  assert.throws(
    () => sign(tmp, out, { ...args, "manifest-sha256": "a".repeat(64), "upload-alias": "play" }),
    /both --upload/,
  );
});
