const fs = require("fs");
const path = require("path");
const { verifyAndroid } = require("./verify-lnd");
const { spawnSync } = require("child_process");

const repoRoot = path.resolve(__dirname, "..");
const packageJson = require(path.join(repoRoot, "package.json"));
const turboLndRoot = path.join(repoRoot, "node_modules", "react-native-turbo-lnd");
const turboLndPackagePath = path.join(turboLndRoot, "package.json");
const turboLndFetchPath = path.join(turboLndRoot, "fetch-lnd.js");
const markerPath = path.join(repoRoot, ".react-native-turbo-lnd-version");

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
  if (markerVersion === installedVersion) {
    try {
      verifyAndroid(turboLndRoot, installedVersion);
      if (fs.existsSync(path.join(turboLndRoot, "ios/Lndmobile.xcframework/Info.plist"))) {
        console.log(`[postinstall] Verified Turbo LND Android libraries for ${installedVersion}.`);
        process.exit(0);
      }
    } catch (error) {
      console.warn("[postinstall] Replacing missing or stale libraries.", error.message);
    }
  }

  console.log(
    `[postinstall] Fetching LND binaries (react-native-turbo-lnd ${markerVersion || "none"} -> ${installedVersion}).`,
  );
  // The 0.0.23 extractor uses Windows PowerShell. Inheriting PowerShell 7’s
  // module path can make Expand-Archive silently fail.
  const env = { ...process.env };
  if (process.platform === "win32") delete env.PSModulePath;
  const result = spawnSync(process.execPath, [turboLndFetchPath], {
    env,
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`react-native-turbo-lnd fetch script failed with exit code ${result.status}`);
  }

  verifyAndroid(turboLndRoot, installedVersion);
  fs.writeFileSync(markerPath, installedVersion, "utf8");
  console.log(`[postinstall] Saved LND marker for react-native-turbo-lnd@${installedVersion}.`);
} catch (error) {
  console.error(`[postinstall] ${error.message}`);
  process.exit(1);
}
