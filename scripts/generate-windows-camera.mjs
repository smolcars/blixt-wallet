import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../windows/package.json", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));
if (!process.argv[2]) throw Error("Expected camera codegen output directory");
execFileSync(
  process.execPath,
  [
    require.resolve("@react-native-windows/codegen/bin.js"),
    "--libraryName",
    "BlixtCameraSpec",
    "--namespace",
    "BlixtCameraCodegen",
    "--outputDirectory",
    path.resolve(process.argv[2]),
    "--modulesWindows",
    "--componentsWindows",
    "--files",
    "src/turbomodules/NativeBlixtCamera.ts",
    "windows/camera/src/BlixtCameraPreviewNativeComponent.ts",
  ],
  { cwd: root, stdio: "inherit" },
);
