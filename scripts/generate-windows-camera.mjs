import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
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
    "windows/camera/src/NativeBlixtCamera.ts",
    "windows/camera/src/BlixtCameraPreviewNativeComponent.ts",
  ],
  { cwd: root, stdio: "inherit" },
);
