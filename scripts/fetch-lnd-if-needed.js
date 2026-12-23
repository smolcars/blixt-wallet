const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const repoRoot = path.resolve(__dirname, "..");
const packageJson = require(path.join(repoRoot, "package.json"));
const turboLndRoot = path.join(repoRoot, "node_modules", "react-native-turbo-lnd");
const turboLndPackagePath = path.join(turboLndRoot, "package.json");
const turboLndFetchPath = path.join(turboLndRoot, "fetch-lnd.js");
const markerPath = path.join(repoRoot, ".react-native-turbo-lnd-version");

// The downloader can exit successfully after warning that extraction failed.
// Check both ABIs used by the Android run scripts and the iOS framework.
function missingArtifacts() {
  return [
    "android/src/main/jniLibs/arm64-v8a/liblnd.so",
    "android/src/main/jniLibs/x86_64/liblnd.so",
    "ios/Lndmobile.xcframework/Info.plist",
    "ios/Lndmobile.xcframework/ios-arm64/liblnd.a",
    "ios/Lndmobile.xcframework/ios-arm64_x86_64-simulator/liblnd.a",
  ].filter((file) => {
    const stat = fs.statSync(path.join(turboLndRoot, file), { throwIfNoEntry: false });
    return !stat?.isFile() || stat.size === 0;
  });
}

try {
  if (!fs.existsSync(turboLndPackagePath) || !fs.existsSync(turboLndFetchPath)) {
    console.warn(
      "[postinstall] react-native-turbo-lnd is not available yet; skipping LND binary fetch.",
    );
    process.exit(0);
  }

  const declaredDependency = packageJson.dependencies?.["react-native-turbo-lnd"] ?? "";
  if (declaredDependency.startsWith("file:")) {
    console.log(
      `[postinstall] react-native-turbo-lnd is using a local path (${declaredDependency}); skipping binary fetch.`,
    );
    process.exit(0);
  }

  const { version: installedVersion } = JSON.parse(fs.readFileSync(turboLndPackagePath, "utf8"));
  if (!installedVersion) {
    console.warn(
      "[postinstall] Unable to read react-native-turbo-lnd version; skipping LND binary fetch.",
    );
    process.exit(0);
  }

  const markerVersion = fs.existsSync(markerPath) ? fs.readFileSync(markerPath, "utf8").trim() : "";
  if (markerVersion === installedVersion && missingArtifacts().length === 0) {
    console.log(
      `[postinstall] LND binaries already prepared for react-native-turbo-lnd@${installedVersion}.`,
    );
    process.exit(0);
  }

  console.log(
    `[postinstall] Fetching LND binaries (react-native-turbo-lnd ${markerVersion || "none"} -> ${installedVersion}).`,
  );
  const env = { ...process.env };
  if (process.platform === "win32") {
    // The downloader runs powershell.exe. Let it find its own Expand-Archive
    // instead of inheriting PowerShell 7 modules built for a different .NET runtime.
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === "psmodulepath") delete env[key];
    }
  }
  const result = spawnSync(process.execPath, [turboLndFetchPath], {
    cwd: repoRoot,
    env,
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`react-native-turbo-lnd fetch script failed with exit code ${result.status}`);
  }

  const missing = missingArtifacts();
  if (missing.length) {
    throw new Error(`Missing LND files after download: ${missing.join(", ")}`);
  }
  fs.writeFileSync(markerPath, installedVersion, "utf8");
  console.log(`[postinstall] Saved LND marker for react-native-turbo-lnd@${installedVersion}.`);
} catch (error) {
  console.error(`[postinstall] ${error.message}`);
  process.exit(1);
}
