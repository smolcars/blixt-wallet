const fs = require("node:fs");
const path = require("node:path");
const chains = ["mainnet", "testnet", "regtest"];
const flavors = ["normal", "fakelnd"];
function variant(chain = "mainnet", flavor = "normal", configuration = "Debug") {
  if (
    !chains.includes(chain) ||
    !flavors.includes(flavor) ||
    !["Debug", "Release"].includes(configuration)
  ) {
    throw new Error("Invalid Windows variant: " + [chain, flavor, configuration].join("/"));
  }
  const suffix = [chain, flavor, configuration.toLowerCase()].join(".");
  const identity = suffix === "mainnet.normal.release" ? "BlixtWallet" : "BlixtWallet." + suffix;
  return {
    chain,
    flavor,
    configuration,
    identity,
    appId: "com.blixtwallet.windows." + suffix,
    title: [
      "Blixt Wallet",
      chain === "mainnet" ? "" : chain === "testnet" ? "Testnet" : "Regtest",
      configuration === "Debug" ? "Debug" : "",
      flavor === "fakelnd" ? "Fakelnd" : "",
    ].filter(Boolean).join(" "),
  };
}
function generate(chain, flavor, configuration, output) {
  const v = variant(chain, flavor, configuration);
  fs.mkdirSync(output, { recursive: true });
  const write = (name, text) => {
    const file = path.join(output, name);
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text)
      fs.writeFileSync(file, text);
  };
  write(
    "BlixtBuildConfig.g.h",
    "#pragma once\nnamespace Blixt::BuildConfig {\n" +
      Object.entries(v)
        .map(([key, value]) => "inline constexpr auto " + key + " = " + JSON.stringify(value) + ";")
        .join("\n") +
      "\n}\n",
  );
  const template = fs.readFileSync(
    path.join(__dirname, "../windows/BlixtWallet.Package/Package.appxmanifest"),
    "utf8",
  );
  write(
    "Package.appxmanifest",
    template
      .replace('Name="BlixtWallet"', 'Name="' + v.identity + '"')
      .replaceAll(
        "<DisplayName>BlixtWallet</DisplayName>",
        "<DisplayName>" + v.title + "</DisplayName>",
      )
      .replaceAll('DisplayName="BlixtWallet"', 'DisplayName="' + v.title + '"'),
  );
  return v;
}
function cliArgs(args) {
  if (args[0] !== "run-windows") return args;
  args = [...args];
  const propsIndex = args.findIndex(
    (value) => value === "--msbuildprops" || value.startsWith("--msbuildprops="),
  );
  let props = [];
  if (propsIndex >= 0) {
    const inline = args[propsIndex].startsWith("--msbuildprops=");
    const value = inline ? args[propsIndex].slice("--msbuildprops=".length) : args[propsIndex + 1];
    if (!value || value.startsWith("--")) throw new Error("--msbuildprops requires a value");
    props = value.split(",");
    args.splice(propsIndex, inline ? 1 : 2);
  }
  const values = Object.fromEntries(props.map((p) => p.split("=")));
  const v = variant(
    values.BlixtChain,
    values.BlixtFlavor,
    args.includes("--release") ? "Release" : "Debug",
  );
  values.BlixtChain = v.chain;
  values.BlixtFlavor = v.flavor;
  values.WindowsDeploymentRoot = path.resolve(__dirname, "../windows/variants", v.chain, v.flavor);
  return [
    ...args,
    "--msbuildprops",
    Object.entries(values)
      .map(([k, v]) => k + "=" + v)
      .join(","),
  ];
}
module.exports = { chains, flavors, variant, generate, cliArgs };
if (require.main === module) generate(...process.argv.slice(2));
