import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);

function writeIcon(name, sizes, entries) {
  const header = Buffer.alloc(6 + entries.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  let offset = header.length;
  entries.forEach((png, index) => {
    const entry = 6 + index * 16;
    header[entry] = header[entry + 1] = sizes[index] % 256;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  writeFileSync(new URL(`windows/BlixtWallet/${name}.ico`, root), Buffer.concat([header, ...entries]));
}

// Reuse the existing app and tray artwork byte-for-byte.
const sizes = [16, 32, 64, 128, 256];
const entries = sizes.map((size) => {
  const name = size === 64 ? "icon_32x32@2x.png" : `icon_${size}x${size}.png`;
  return readFileSync(
    new URL(`macos/BlixtWallet/Assets.xcassets/AppIcon.appiconset/${name}`, root),
  );
});
writeIcon("BlixtTray", sizes, entries);
writeIcon("BlixtWallet", sizes, entries);

// ImageMagick is only needed to regenerate the checked-in assets.
const source = fileURLToPath(
  new URL("macos/BlixtWallet/Assets.xcassets/AppIcon.appiconset/icon_512x512@2x.png", root),
);
// Render the caption at its final pixel sizes, including 18px for 110% scaling.
const captionSizes = [16, 18, 20, 22, 24, 26, 28, 30, 32, 36, 40, 44, 48, 56, 64, 80];
writeIcon(
  "BlixtTitleBar",
  captionSizes,
  captionSizes.map((size) =>
    execFileSync("magick", [
      source, "-filter", "Lanczos", "-resize", `${size}x${size}`, "-strip", "PNG32:-",
    ]),
  ),
);

const images = new URL("windows/BlixtWallet.Package/Images/", root);
for (const [name, width, height, size] of [
  ["Square44x44Logo.scale-200.png", 88, 88, 88],
  ["Square150x150Logo.scale-200.png", 300, 300, 300],
  ["StoreLogo.png", 50, 50, 50],
  ["Wide310x150Logo.scale-200.png", 620, 300, 260],
  ["SplashScreen.scale-200.png", 1240, 600, 320],
  ["LockScreenLogo.scale-200.png", 48, 48, 48],
  ...[16, 24, 32, 48, 256].map((size) => [
    `Square44x44Logo.targetsize-${size}_altform-unplated.png`,
    size,
    size,
    size,
  ]),
]) {
  execFileSync("magick", [
    source,
    "-resize",
    `${size}x${size}`,
    "-background",
    "none",
    "-gravity",
    "center",
    "-extent",
    `${width}x${height}`,
    "-strip",
    fileURLToPath(new URL(name, images)),
  ]);
}
