import { readFileSync, writeFileSync } from "node:fs";

// ICO supports embedded PNGs: reuse the existing Blixt artwork byte-for-byte.
const root = new URL("../", import.meta.url);
const sizes = [16, 32, 64, 128, 256];
const entries = sizes.map((size) => {
  const name = size === 64 ? "icon_32x32@2x.png" : `icon_${size}x${size}.png`;
  return readFileSync(
    new URL(`macos/BlixtWallet/Assets.xcassets/AppIcon.appiconset/${name}`, root),
  );
});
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
writeFileSync(
  new URL("windows/BlixtWallet/BlixtTray.ico", root),
  Buffer.concat([header, ...entries]),
);
