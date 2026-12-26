const path = require("path");
module.exports = {
  project: {
    windows: {
      sourceDir: ".",
      solutionFile: "BlixtWallet.sln",
      project: { projectFile: "BlixtWallet/BlixtWallet.vcxproj" },
    },
  },
  dependencies: {
    "@react-native-clipboard/clipboard": {
      platforms: {
        windows: null,
      },
    },
    "react-native-linear-gradient": {
      platforms: {
        windows: null,
      },
    },
    "react-native-permissions": {
      platforms: {
        windows: null,
      },
    },
    "@react-native-community/slider": {
      platforms: {
        windows: null,
      },
    },
    "react-native-screens": {
      platforms: {
        windows: null,
      },
    },
    "react-native-webview": {
      platforms: {
        windows: null,
      },
    },
  },
  assets: [path.resolve(__dirname, "../assets/fonts")],
};
