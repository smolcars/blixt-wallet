const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { chains, flavors, variant, generate, cliArgs } = require("../scripts/windows-variant.cjs");

test("all twelve Windows builds have matching native metadata and isolated identities", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blixt-variants-"));
  const identities = new Set();
  const appIds = new Set();
  const titles = {
    mainnet: ["Blixt Wallet Debug", "Blixt Wallet", "Blixt Wallet Debug Fakelnd", "Blixt Wallet Fakelnd"],
    testnet: ["Blixt Wallet Testnet Debug", "Blixt Wallet Testnet", "Blixt Wallet Testnet Debug Fakelnd", "Blixt Wallet Testnet Fakelnd"],
    regtest: ["Blixt Wallet Regtest Debug", "Blixt Wallet Regtest", "Blixt Wallet Regtest Debug Fakelnd", "Blixt Wallet Regtest Fakelnd"],
  };
  try {
    for (const chain of chains)
      for (const flavor of flavors)
        for (const configuration of ["Debug", "Release"]) {
          const v = generate(chain, flavor, configuration, dir);
          const expectedTitle = titles[chain][
            (flavor === "fakelnd" ? 2 : 0) + (configuration === "Release" ? 1 : 0)
          ];
          assert.equal(v.title, expectedTitle);
          identities.add(v.identity);
          appIds.add(v.appId);
          const header = fs.readFileSync(path.join(dir, "BlixtBuildConfig.g.h"), "utf8");
          assert(header.includes(`chain = "${chain}"`));
          assert(header.includes(`flavor = "${flavor}"`));
          assert(header.includes(`title = "${expectedTitle}"`));
          const manifest = fs.readFileSync(path.join(dir, "Package.appxmanifest"), "utf8");
          assert(manifest.includes(`<DisplayName>${expectedTitle}</DisplayName>`));
          assert(manifest.includes(`DisplayName="${expectedTitle}"`));
          assert(
            fs
              .readFileSync(path.join(dir, "Package.appxmanifest"), "utf8")
              .includes(`Name="${v.identity}"`),
          );
        }
    assert.equal(identities.size, 12);
    assert.equal(appIds.size, 12);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("invalid variants fail instead of silently selecting mainnet", () => {
  assert.throws(() => variant("typo", "normal"), /Invalid Windows variant/);
  assert.throws(() => variant("mainnet", "fake"), /Invalid Windows variant/);
});
test("build wrapper preserves options and directs deployment to the selected output", () => {
  const args = cliArgs([
    "run-windows",
    "--release",
    "--no-launch",
    "--msbuildprops",
    "BlixtChain=testnet,BlixtFlavor=fakelnd,Custom=1",
  ]);
  assert(args.includes("--release"));
  assert(args.includes("--no-launch"));
  const props = Object.fromEntries(
    args
      .at(-1)
      .split(",")
      .map((value) => value.split("=")),
  );
  assert.equal(props.Custom, "1");
  assert.equal(props.BlixtChain, "testnet");
  assert(props.WindowsDeploymentRoot.endsWith(path.join("variants", "testnet", "fakelnd")));
  assert.deepEqual(cliArgs(["start"]), ["start"]);
  assert(
    cliArgs(["run-windows", "--msbuildprops=BlixtChain=regtest"])
      .at(-1)
      .includes("BlixtChain=regtest"),
  );
  assert.throws(() => cliArgs(["run-windows", "--msbuildprops"]), /requires a value/);
});
test("fakeLND never loads the real backend and normal never loads the mock", () => {
  const code = fs.readFileSync(
    path.resolve(__dirname, "../src/shims/react-native-turbo-lnd.windows.js"),
    "utf8",
  );
  for (const flavor of flavors) {
    const calls = [];
    const module = {};
    new Function("require", "module", code)((name) => {
      if (name.includes("NativeBlixtTools")) return { default: { getFlavor: () => flavor } };
      calls.push(name);
      return { backend: name };
    }, module);
    assert.deepEqual(calls, [
      flavor === "fakelnd" ? "react-native-turbo-lnd/mock" : "blixt-turbo-lnd-native",
    ]);
    assert.equal(module.exports.backend, calls[0]);
  }
});
