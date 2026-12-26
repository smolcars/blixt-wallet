const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");
const { resolve } = require("metro-resolver");

require("../scripts/sync-windows-package.cjs").sync(true);
const fs = require("fs");
const path = require("node:path");

// Metro's file map is case-sensitive even when the Windows filesystem is not.
const normalizePathDrive = (resolvedPath) => {
  if (process.platform === "win32" && resolvedPath.length >= 2 && resolvedPath[1] === ":") {
    return process.cwd()[0] + resolvedPath.slice(1);
  }
  return resolvedPath;
};

const rnwPath = normalizePathDrive(
  fs.realpathSync(path.resolve(require.resolve("react-native-windows/package.json"), "..")),
);
const rnviPath = normalizePathDrive(
  fs.realpathSync(path.resolve(require.resolve("react-native-vector-icons/package.json"), "..")),
);
const reanimatedWorkletsPaths = ["react-native-reanimated", "react-native-worklets"].map(
  (packageName) =>
    normalizePathDrive(
      fs.realpathSync(path.resolve(require.resolve(`${packageName}/package.json`), "..")),
    ),
);

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pathToRegExpSource = (absolutePath) =>
  absolutePath
    .split(/[/\\]+/)
    .map(escapeRegExp)
    .join("[\\\\/]");

const repoRoot = path.resolve(__dirname, "..");
const windowsPathRegExpSource = pathToRegExpSource(__dirname);
const rnwPathRegExpSource = pathToRegExpSource(rnwPath);
const isPathInside = (filePath, directoryPath) => {
  const relativePath = path.relative(directoryPath, filePath);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
};

//

/**
 * Metro configuration
 * https://facebook.github.io/metro/docs/configuration
 *
 * @type {import('metro-config').MetroConfig}
 */

const config = {
  projectRoot: repoRoot,
  //
  resolver: {
    nodeModulesPaths: [path.join(__dirname, "node_modules")],
    resolveRequest: (context, moduleName, platform) => {
      if (platform === "windows" && moduleName === "@notifee/react-native") {
        return {
          type: "sourceFile",
          filePath: path.join(repoRoot, "src/shims/notifee-react-native.js"),
        };
      }
      if (platform === "windows" && moduleName === "react-native-turbo-lnd") {
        return { type: "sourceFile", filePath: path.join(repoRoot, "src/shims/react-native-turbo-lnd.windows.js") };
      }
      if (platform === "windows" && moduleName === "blixt-turbo-lnd-native") {
        moduleName = "react-native-turbo-lnd";
      }
      if (
        !moduleName.startsWith(".") &&
        !path.isAbsolute(moduleName) &&
        (/^(react|react-native)(\/|$)/.test(moduleName) ||
          !isPathInside(context.originModulePath, path.join(__dirname, "node_modules")))
      ) {
        context = { ...context, originModulePath: path.join(__dirname, "__shared_source__.js") };
      }
      if (
        platform === "windows" &&
        moduleName.startsWith(".") &&
        context.originModulePath &&
        reanimatedWorkletsPaths.some((packagePath) =>
          isPathInside(normalizePathDrive(context.originModulePath), packagePath),
        )
      ) {
        return resolve(
          {
            ...context,
            preferNativePlatform: false,
            resolveRequest: null,
          },
          moduleName,
          platform,
        );
      }

      if (
        platform === "windows" &&
        (moduleName === "./create-icon-set" || moduleName === "./lib/create-icon-set") &&
        context.originModulePath &&
        isPathInside(context.originModulePath, rnviPath)
      ) {
        return {
          filePath: path.resolve(
            repoRoot,
            "src/shims/react-native-vector-icons-create-icon-set.windows.js",
          ),
          type: "sourceFile",
        };
      }

      if (platform === "windows" && moduleName === "react-native") {
        return resolve(
          {
            ...context,
            resolveRequest: null,
          },
          "react-native-windows",
          platform,
        );
      }

      if (platform === "windows" && moduleName.startsWith("react-native/")) {
        return resolve(
          {
            ...context,
            resolveRequest: null,
          },
          `react-native-windows/${moduleName.slice("react-native/".length)}`,
          platform,
        );
      }

      if (platform === "windows" && moduleName === "@react-native-clipboard/clipboard") {
        return {
          filePath: path.resolve(repoRoot, "src/shims/clipboard.windows.ts"),
          type: "sourceFile",
        };
      }

      if (platform === "windows" && moduleName === "@react-native-community/slider") {
        return {
          filePath: path.resolve(repoRoot, "src/shims/slider.windows.tsx"),
          type: "sourceFile",
        };
      }

      if (platform === "windows" && moduleName === "@react-native-community/geolocation") {
        return {
          filePath: path.resolve(repoRoot, "src/shims/react-native-geolocation.js"),
          type: "sourceFile",
        };
      }

      if (platform === "windows" && moduleName === "@react-native-documents/picker") {
        return {
          filePath: path.resolve(repoRoot, "src/shims/react-native-documents-picker.js"),
          type: "sourceFile",
        };
      }

      if (platform === "windows" && moduleName === "react-native-keyboard-controller") {
        return {
          filePath: path.resolve(repoRoot, "src/shims/react-native-keyboard-controller.js"),
          type: "sourceFile",
        };
      }

      if (platform === "windows" && moduleName === "react-native-permissions") {
        return {
          filePath: path.resolve(repoRoot, "src/shims/react-native-permissions.js"),
          type: "sourceFile",
        };
      }

      if (platform === "windows" && moduleName === "react-native-webview") {
        return {
          filePath: path.resolve(repoRoot, "src/shims/webview.windows.tsx"),
          type: "sourceFile",
        };
      }

      if (platform === "windows" && moduleName === "react-native-maps") {
        return {
          filePath: path.resolve(repoRoot, "src/shims/react-native-maps.js"),
          type: "sourceFile",
        };
      }

      if (platform === "windows" && moduleName === "react-native-nitro-tor") {
        return {
          filePath: path.resolve(repoRoot, "src/shims/react-native-nitro-tor.js"),
          type: "sourceFile",
        };
      }

      return resolve(
        {
          ...context,
          resolveRequest: null,
        },
        moduleName,
        platform,
      );
    },
    blockList: [
      new RegExp(`^${pathToRegExpSource(path.join(repoRoot, "node_modules"))}[\\\\/]`, "i"),
      new RegExp(`^${pathToRegExpSource(path.join(repoRoot, "macos/node_modules"))}[\\\\/]`, "i"),
      // This stops "npx @react-native-community/cli run-windows" from causing the metro server to crash if its already running
      // Camera's JS specs live alongside its native implementation, as on macOS.
      new RegExp(
        `^${windowsPathRegExpSource}[\\\\/](?!(?:camera|node_modules)(?:[\\\\/]|$)).+`,
        "i",
      ),
      // This prevents "npx @react-native-community/cli run-windows" from hitting: EBUSY: resource busy or locked, open msbuild.ProjectImports.zip or other files produced by msbuild
      new RegExp(`^${rnwPathRegExpSource}[\\\\/]build(?:[\\\\/].*)?$`, "i"),
      new RegExp(`^${rnwPathRegExpSource}[\\\\/]target(?:[\\\\/].*)?$`, "i"),
      /.*\.ProjectImports\.zip/i,
    ],
    unstable_enablePackageExports: true,
    //
  },
  transformer: {
    getTransformOptions: async () => ({
      transform: {
        experimentalImportSupport: false,
        inlineRequires: true,
      },
    }),
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
