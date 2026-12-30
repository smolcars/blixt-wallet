const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const test = require("node:test");

// Exercise the installed dependency patch, with synthetic build outputs.
const filename =
  require.resolve("../windows/node_modules/@react-native-windows/cli/lib-commonjs/utils/deploy.js");
const exportsForTest = {};
new Function(
  "require",
  "exports",
  "__dirname",
  fs.readFileSync(filename, "utf8") +
    "\nexports.lookup = { getAppxManifestPath, getAppPackage, getAppxRecipePath };",
)(createRequire(filename), exportsForTest, path.dirname(filename));

test("deployment discovers artifacts in conventional and isolated Windows packages", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "blixt deploy "));
  try {
    for (const isolated of [false, true, "variant"]) {
      for (const release of [false, true]) {
        const nativeRoot = path.join(fixture, isolated ? "desktop" : "windows");
        const configuration = release ? "Release" : "Debug";
        const deploymentRoot =
          isolated === "variant"
            ? path.join(nativeRoot, "variants", "regtest", "fakelnd")
            : nativeRoot;
        const output = path.join(
          deploymentRoot,
          "BlixtWallet.Package",
          "bin",
          "x64",
          configuration,
          isolated === "variant" ? "BlixtWallet.Package" : "",
        );
        const pkg = path.join(
          deploymentRoot,
          "BlixtWallet.Package",
          "AppPackages",
          `BlixtWallet_1.0_x64_${configuration}_Test`,
        );
        fs.mkdirSync(output, { recursive: true });
        fs.mkdirSync(pkg, { recursive: true });
        const manifest = path.join(output, "AppxManifest.xml");
        const recipe = path.join(output, "BlixtWallet.build.appxrecipe");
        fs.writeFileSync(manifest, "fixture");
        fs.writeFileSync(recipe, "fixture");
        const options = {
          root: isolated ? nativeRoot : fixture,
          arch: "x64",
          release,
          ...(isolated ? { windowsSourceDir: nativeRoot } : {}),
          ...(isolated === "variant"
            ? { msbuildprops: `WindowsDeploymentRoot=${deploymentRoot}` }
            : {}),
        };
        for (const [method, expected] of Object.entries({
          getAppxManifestPath: manifest,
          getAppPackage: pkg,
          getAppxRecipePath: recipe,
        })) {
          assert.equal(
            path.normalize(exportsForTest.lookup[method](options, "BlixtWallet")),
            expected,
          );
        }
      }
    }
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
