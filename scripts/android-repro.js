// Bun CLI for release builds and offline signing. Only runtime built-ins and
// checked-in modules are needed on the signing machine.
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isDeepStrictEqual, parseArgs } = require("node:util");
const { AndroidArchive, compareContainers } = require("./android-archive");
const { verifyAndroid } = require("./verify-lnd");

const ROOT = path.resolve(__dirname, "..");
const APK = "blixt-mainnet-unsigned.apk";
const BUNDLE = "blixt-mainnet-unsigned.aab";
const MANIFEST = "manifest.json";
const FILES = [APK, BUNDLE, MANIFEST];
const SIGNATURE = /^META-INF\/(MANIFEST\.MF|[^/]+\.(SF|RSA|DSA|EC))$/i;
const HERMES_MAGIC = Buffer.from("c61fbc03c103191f", "hex");

function command(program, ...args) {
  return execFileSync(program, args, { cwd: ROOT, encoding: "utf8" }).trim();
}

function run(program, ...args) {
  // The signing tools prompt at the terminal. Never pass private key passwords.
  execFileSync(program, args, { stdio: "inherit" });
}

function withTempDir(parent, fn) {
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, "blixt-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function digest(bytes) {
  return "sha256:" + sha256(bytes);
}

function fileHash(file) {
  return sha256(fs.readFileSync(file));
}

function payload(archive) {
  const entries = Object.create(null);
  for (const name of archive.entries.keys()) {
    if (!name.endsWith("/") && !SIGNATURE.test(name)) entries[name] = digest(archive.read(name));
  }
  if (!Object.keys(entries).length) throw new Error("Empty Android payload");
  return entries;
}

function compare(first, second) {
  const keys = new Set([...Object.keys(first), ...Object.keys(second)]);
  const changed = [...keys].filter((key) => first[key] !== second[key]).sort();
  if (changed.length) throw new Error("Payload differences\n" + changed.join("\n"));
  console.log("All " + keys.size + " payload entries match.");
}

function readBuild(file) {
  if (!file.endsWith(".json")) {
    const archive = new AndroidArchive(file);
    return { entries: payload(archive), archive };
  }
  const { payload: entries, ...metadata } = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!entries || typeof entries !== "object" || !Object.keys(entries).length) {
    throw new Error("Missing Android payload");
  }
  return { entries, metadata };
}

function compareBuilds(first, second, strict = false) {
  const a = readBuild(first);
  const b = readBuild(second);
  compare(a.entries, b.entries);
  if (a.metadata && b.metadata && !isDeepStrictEqual(a.metadata, b.metadata)) {
    throw new Error("Build inputs or metadata differ");
  }
  if (strict) {
    if (!a.archive || !b.archive) throw new Error("--strict requires two APKs");
    compareContainers(a.archive, b.archive);
  }
}

function unsignedHash(file, archive = new AndroidArchive(file)) {
  for (const name of archive.entries.keys()) {
    if (SIGNATURE.test(name) && name.toUpperCase() !== "META-INF/MANIFEST.MF") {
      throw new Error("Found JAR signature in " + file);
    }
  }
  if (archive.hasSigningBlock()) throw new Error("Found APK signing block in " + file);
  return sha256(archive.bytes);
}

function checkRelease(dir, revision, expectedDigest) {
  const manifest = fs.readFileSync(path.join(dir, MANIFEST));
  if (expectedDigest !== undefined && sha256(manifest) !== expectedDigest.toLowerCase()) {
    throw new Error("Manifest SHA-256 differs from the verified CI job");
  }
  const data = JSON.parse(manifest.toString("utf8"));
  if (data.wallet !== revision) {
    throw new Error("Wrong wallet revision. Check out the exact commit that CI built.");
  }
  for (const name of [APK, BUNDLE]) {
    if (unsignedHash(path.join(dir, name)) !== data.unsigned?.[name]) {
      throw new Error(name + " differs from the manifest");
    }
  }
  return data;
}

function compareReleases(first, second, revision) {
  const a = checkRelease(first, revision);
  const b = checkRelease(second, revision);
  compare(a.payload, b.payload);
  compare(a.bundlePayload, b.bundlePayload);
  for (const name of FILES) {
    const left = fs.readFileSync(path.join(first, name));
    if (!left.equals(fs.readFileSync(path.join(second, name)))) {
      throw new Error("Byte mismatch in " + name);
    }
    console.log(sha256(left) + "  " + name);
  }
  console.log("Both unsigned files and the manifest match for " + revision);
}

function sourceRevision() {
  const revision = process.env.BLIXT_REVISION;
  if (revision && !/^[0-9a-f]{40}$/.test(revision)) throw new Error("Invalid source revision");
  // Docker starts with a Git index of the clean archive and no local commit.
  const changes = revision
    ? command("git", "diff", "--name-only") ||
      command("git", "ls-files", "--others", "--exclude-standard")
    : command("git", "status", "--porcelain", "--untracked-files=all");
  if (changes) throw new Error("Dirty wallet checkout\n" + changes);
  return revision || command("git", "rev-parse", "HEAD");
}

function nativeLibraries(entries, turbo, files, ndk) {
  const prebuilt = path.join(process.env.ANDROID_HOME, "ndk", ndk, "toolchains/llvm/prebuilt");
  const tool = process.platform === "win32" ? "llvm-strip.exe" : "llvm-strip";
  const tools = fs
    .readdirSync(prebuilt)
    .map((host) => path.join(prebuilt, host, "bin", tool))
    .filter(fs.existsSync);
  if (tools.length !== 1) throw new Error("Expected one llvm-strip in " + prebuilt);
  const libraries = {};
  withTempDir(os.tmpdir(), (dir) => {
    for (const [name, packaged] of Object.entries(entries)) {
      if (!/^lib\/[^/]+\/liblnd\.so$/.test(name)) continue;
      const relative = name.slice("lib/".length);
      const original = files[relative];
      if (!original) throw new Error("Unexpected LND library " + name);
      if (packaged !== original) {
        const input = path.join(turbo, "android/src/main/jniLibs", relative);
        const stripped = path.join(dir, "liblnd.so");
        run(tools[0], "--strip-unneeded", "-o", stripped, input);
        if (packaged !== "sha256:" + fileHash(stripped)) {
          throw new Error(name + " differs from the verified LND library");
        }
      }
      libraries[relative] = { original, packaged };
    }
  });
  if (!libraries["arm64-v8a/liblnd.so"]) throw new Error("Missing arm64 LND library");
  return libraries;
}

function record(apk, output, bundle) {
  const wallet = sourceRevision();
  const turbo = path.join(ROOT, "node_modules/react-native-turbo-lnd");
  const version = require("../package.json").dependencies["react-native-turbo-lnd"];
  const { revision, lnd, archive, files } = verifyAndroid(turbo, version);
  const gradle = fs.readFileSync(path.join(ROOT, "android/build.gradle"), "utf8");
  const ndk = gradle.match(/ndkVersion\s*=\s*"([^"]+)"/)?.[1];
  if (!ndk || !process.env.ANDROID_HOME) throw new Error("Missing NDK version or ANDROID_HOME");

  const app = new AndroidArchive(apk);
  const header = app.read("assets/index.android.bundle");
  if (header.length < 32 || !header.subarray(0, 8).equals(HERMES_MAGIC)) {
    throw new Error("Expected a Hermes bytecode bundle");
  }
  const entries = payload(app);
  const libraries = nativeLibraries(entries, turbo, files, ndk);
  const manifest = {
    wallet,
    lockfile: digest(fs.readFileSync(path.join(ROOT, "bun.lock"))),
    turboLnd: { version, revision },
    lnd,
    archive,
    tools: {
      node: command("node", "--version"),
      bun: command("bun", "--version"),
      java: command("java", "--version").split(/\r?\n/)[0],
      ndk,
      hermesCompiler: require("../node_modules/hermes-compiler/package.json").version,
      hermesBytecode: header.readUInt32LE(8),
    },
    metroInputSha1: header.toString("hex", 12, 32),
    libraries,
    payload: entries,
  };
  if (bundle) {
    const aab = new AndroidArchive(bundle);
    const r8 = JSON.parse(aab.read("BUNDLE-METADATA/com.android.tools/r8.json").toString("utf8"));
    if (r8.compilation?.buildTimeNs !== 0)
      throw new Error("R8 compilation time was not normalized in the AAB");
    manifest.unsigned = { [APK]: unsignedHash(apk, app), [BUNDLE]: unsignedHash(bundle, aab) };
    manifest.bundlePayload = payload(aab);
    for (const name of [
      "assets/index.android.bundle",
      ...Object.keys(libraries).map((f) => "lib/" + f),
    ]) {
      if (manifest.bundlePayload["base/" + name] !== entries[name]) {
        throw new Error("APK and AAB differ for " + name);
      }
    }
  }
  // Serialize object keys in a fixed order irrespective of ZIP entry order.
  const sorted = (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value;
  fs.writeFileSync(output, JSON.stringify(manifest, sorted, 2) + "\n");
}

function build(output) {
  if (fs.existsSync(output)) throw new Error("Choose a new output directory instead of " + output);
  if (command("git", "status", "--porcelain", "--untracked-files=all")) {
    throw new Error("Build from a clean checkout of the release commit");
  }
  const revision = command("git", "rev-parse", "HEAD");
  const git = ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "archive", "--format=tar"];
  withTempDir(os.tmpdir(), (dir) => {
    // Only the pinned tool versions enter the image. Feed committed source
    // through stdin so Docker sees no host mounts, caches or signing keys.
    const iid = path.join(dir, "image");
    const context = execFileSync(
      "git",
      [...git, revision, "Dockerfile", ".node-version", ".bun-version"],
      { cwd: ROOT },
    );
    execFileSync(
      "docker",
      ["build", "--platform", "linux/amd64", "--load", "--iidfile", iid, "-"],
      { input: context, stdio: ["pipe", "inherit", "inherit"] },
    );
    const archive = path.join(dir, "wallet.tar");
    execFileSync("git", [...git, "--output=" + archive, revision], { cwd: ROOT });
    const container = command(
      "docker",
      "create",
      "--platform",
      "linux/amd64",
      "-i",
      "-e",
      "BLIXT_REVISION=" + revision,
      fs.readFileSync(iid, "utf8").trim(),
    );
    try {
      execFileSync("docker", ["start", "-ai", container], {
        input: fs.readFileSync(archive),
        stdio: ["pipe", "inherit", "inherit"],
      });
      if (command("docker", "inspect", "-f", "{{.State.ExitCode}}", container) !== "0") {
        throw new Error("Android build failed");
      }
      fs.mkdirSync(output, { recursive: true });
      run("docker", "cp", container + ":/tmp/blixt-android/out/.", path.resolve(output));
    } finally {
      command("docker", "rm", "-f", container);
    }
  });
  checkRelease(output, revision);
  console.log("Unsigned mainnet artifacts for " + revision + " in " + output);
}

function copyCandidates(input, dir) {
  if (fs.statSync(input).isDirectory()) {
    for (const name of FILES) fs.copyFileSync(path.join(input, name), path.join(dir, name));
    return;
  }
  const zip = new AndroidArchive(input);
  if (zip.entries.size !== FILES.length || !FILES.every((name) => zip.entries.has(name))) {
    throw new Error("Expected the three files from verified-unsigned-mainnet.zip");
  }
  for (const name of FILES) fs.writeFileSync(path.join(dir, name), zip.read(name), { flag: "wx" });
}

function sign(input, output, options) {
  if (fs.existsSync(output))
    throw new Error("Choose a new directory for signed artifacts: " + output);
  const checksum = options["manifest-sha256"];
  if (!checksum || !options.keystore || !options.alias) {
    throw new Error("Signing requires --manifest-sha256, --keystore and --alias");
  }
  if (Boolean(options["upload-keystore"]) !== Boolean(options["upload-alias"])) {
    throw new Error("Specify both --upload-keystore and --upload-alias, or neither");
  }
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error("Set ANDROID_HOME to the Android SDK directory");
  const apksigner = path.join(sdk, "build-tools/36.0.0/lib/apksigner.jar");
  const signer = fs.realpathSync(options.keystore);
  const upload = options["upload-keystore"] ? fs.realpathSync(options["upload-keystore"]) : signer;
  const alias = options["upload-alias"] || options.alias;
  const revision = command("git", "rev-parse", "HEAD");

  // Verify private copies before opening either keystore. Publish the result
  // atomically only after both signatures and all payloads have been checked.
  withTempDir(path.dirname(path.resolve(output)), (dir) => {
    copyCandidates(input, dir);
    const data = checkRelease(dir, revision, checksum);
    const signed = path.join(dir, "signed");
    fs.mkdirSync(signed);
    const apk = path.join(signed, "blixt-wallet-mainnet.apk");
    const bundle = path.join(signed, "blixt-wallet-mainnet.aab");

    console.log("Signing APK for " + revision + " with alias " + options.alias);
    // API 24+ supports v2. Keep the existing 16 KiB alignment and ZIP layout.
    run(
      "java",
      "-jar",
      apksigner,
      "sign",
      "--ks",
      signer,
      "--ks-key-alias",
      options.alias,
      "--alignment-preserved",
      "true",
      "--v1-signing-enabled",
      "false",
      "--v4-signing-enabled",
      "false",
      "--out",
      apk,
      path.join(dir, APK),
    );
    run("java", "-jar", apksigner, "verify", "--verbose", "--print-certs", apk);
    const signedApk = new AndroidArchive(apk);
    compare(data.payload, payload(signedApk));
    compareContainers(signedApk, new AndroidArchive(path.join(dir, APK)));

    console.log("Signing Play bundle with alias " + alias);
    run("jarsigner", "-keystore", upload, "-signedjar", bundle, path.join(dir, BUNDLE), alias);
    // Verify against the chosen public certificate only. The temporary JKS
    // contains no private keys and needs no password from the user's keystore.
    const cert = path.join(dir, "upload.cer");
    const trust = [
      "-keystore",
      path.join(dir, "public.jks"),
      "-storetype",
      "JKS",
      "-storepass",
      "changeit",
    ];
    run("keytool", "-exportcert", "-keystore", upload, "-alias", alias, "-file", cert);
    run("keytool", "-importcert", "-noprompt", ...trust, "-alias", "upload", "-file", cert);
    run("jarsigner", "-verify", "-strict", ...trust, bundle, "upload");
    compare(data.bundlePayload, payload(new AndroidArchive(bundle)));
    const sums = [apk, bundle]
      .map((file) => fileHash(file) + "  " + path.basename(file) + "\n")
      .join("");
    fs.writeFileSync(path.join(signed, "SHA256SUMS"), sums);
    fs.renameSync(signed, output);
    console.log("Verified signed artifacts in " + output + "\n" + sums);
  });
}

const usage = `Usage: bun run android:release <command>
  build OUTPUT
  compare-unsigned FIRST_DIR SECOND_DIR
  sign ZIP_OR_DIR OUTPUT --manifest-sha256 HASH --keystore FILE --alias NAME
       [--upload-keystore FILE --upload-alias NAME]
  compare [--strict] FIRST SECOND
  record APK MANIFEST [--bundle AAB]`;

function main([action, ...args]) {
  if (!action || action === "--help" || args.includes("--help")) return console.log(usage);
  const string = { type: "string" };
  const flags = {
    sign: {
      "manifest-sha256": string,
      keystore: string,
      alias: string,
      "upload-keystore": string,
      "upload-alias": string,
    },
    compare: { strict: { type: "boolean" } },
    record: { bundle: string },
  };
  const { positionals, values } = parseArgs({
    args,
    options: flags[action] ?? {},
    allowPositionals: true,
  });
  if (positionals.length !== (action === "build" ? 1 : 2)) throw new Error(usage);
  const [first, second] = positionals;
  switch (action) {
    case "build":
      return build(first);
    case "compare-unsigned":
      return compareReleases(first, second, command("git", "rev-parse", "HEAD"));
    case "record":
      return record(first, second, values.bundle);
    case "sign":
      return sign(first, second, values);
    case "compare":
      return compareBuilds(first, second, values.strict);
    default:
      throw new Error(usage);
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  APK,
  BUNDLE,
  MANIFEST,
  payload,
  compareBuilds,
  compareReleases,
  checkRelease,
  copyCandidates,
  unsignedHash,
  sign,
};
