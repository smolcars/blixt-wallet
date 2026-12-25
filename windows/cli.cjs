require("../scripts/sync-windows-package.cjs").sync(true);
process.argv = [
  ...process.argv.slice(0, 2),
  ...require("../scripts/windows-variant.cjs").cliArgs(process.argv.slice(2)),
];
process.chdir(__dirname);
require("./node_modules/@react-native-community/cli/build/bin.js");
