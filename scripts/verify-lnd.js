const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const abis = ["arm64-v8a", "armeabi-v7a", "x86", "x86_64"];

function verifyAndroid(root, version) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "artifacts.json"), "utf8"));
  // 0.0.23 only published the ZIP checksum. Keep the verified member hashes
  // here until the wallet upgrades to a package that ships its own.
  const build = version === "0.0.23" ? require("./lnd-0.0.23.json") : manifest.builds?.android;
  if (
    manifest.version !== version ||
    !build?.archive ||
    (version !== "0.0.23" &&
      (!manifest.lnd?.ref ||
        !manifest.lnd.tag ||
        !manifest.revision ||
        build.source?.ref !== manifest.lnd.ref ||
        build.source?.tag !== manifest.lnd.tag ||
        build.source?.repository !== manifest.lnd.repository)) ||
    build.archive !== manifest.assets?.["liblnd-android.zip"]
  ) {
    throw new Error("Missing or inconsistent Turbo LND Android manifest");
  }

  for (const abi of abis) {
    const name = abi + "/liblnd.so";
    const file = path.join(root, "android/src/main/jniLibs", name);
    const digest = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    if (build.files?.[name] !== "sha256:" + digest) {
      throw new Error("Invalid Turbo LND checksum for " + name);
    }
  }
  const { revision, lnd } = version === "0.0.23" ? build : manifest;
  return { revision, lnd, archive: build.archive, files: build.files };
}

if (require.main === module) {
  const root = path.resolve(__dirname, "../node_modules/react-native-turbo-lnd");
  verifyAndroid(root, require("../package.json").dependencies["react-native-turbo-lnd"]);
}

module.exports = { verifyAndroid };
