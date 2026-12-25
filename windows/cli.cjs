require("../scripts/sync-windows-package.cjs").sync(true);
process.chdir(__dirname);
require("./node_modules/@react-native-community/cli/build/bin.js");
