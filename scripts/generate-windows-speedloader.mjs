import { execFileSync } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// Use RNW's C++ JSI codegen, as react-native-turbo-sqlite does. Only the
// Speedloader spec is needed by this shared C++ target.
const require = createRequire(new URL("../windows/package.json", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));
const output = process.argv[2];
if (!output) throw Error("Usage: node scripts/generate-windows-speedloader.mjs <output-directory>");
execFileSync(
  process.execPath,
  [
    require.resolve("@react-native-windows/codegen/bin.js"),
    "--libraryName",
    "BlixtTurboModules",
    "--outputDirectory",
    path.resolve(output),
    "--modulesCxx",
    "--file",
    path.join(root, "src/turbomodules/NativeSpeedloader.ts"),
  ],
  { cwd: root, stdio: "inherit" },
);
