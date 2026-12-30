import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";

const output = process.argv[2];
if (!output) throw Error("Expected fixture output directory");
fs.mkdirSync(output, { recursive: true });
const samples = [
  ["bitcoin", "bitcoin:bc1qtestonly00000000000000000000000000000000?amount=0.001"],
  ["lnurl", "LNURL1DP68GURN8GHJ7MRWW4EXCTN0D3SKCCNE9E3K7MF0D3H82UNVWQHH"],
  ["pubkey", "02" + "0123456789abcdef".repeat(4)],
  ["dense", "lnbc1" + "qwertyuiopasdfghjklzxcvbnm0123456789".repeat(55)],
];
for (const [name, value] of samples) {
  const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
  const scale = name === "dense" ? 4 : 7;
  const width = (qr.modules.size + 8) * scale;
  const stride = width * 4 + 16; // Exercise non-contiguous rows.
  for (const transform of ["normal", "mirror", "rotate"]) {
    const pixels = Buffer.alloc(stride * width, 255);
    for (let y = 0; y < width; ++y)
      for (let x = 0; x < width; ++x) {
        const sx = transform === "mirror" ? width - 1 - x : transform === "rotate" ? y : x;
        const sy = transform === "rotate" ? width - 1 - x : y;
        const qx = Math.floor(sx / scale) - 4;
        const qy = Math.floor(sy / scale) - 4;
        const dark =
          qx >= 0 &&
          qy >= 0 &&
          qx < qr.modules.size &&
          qy < qr.modules.size &&
          qr.modules.get(qy, qx);
        pixels.fill(dark ? 0 : 255, y * stride + x * 4, y * stride + x * 4 + 3);
      }
    const expected = Buffer.from(value);
    const header = Buffer.alloc(16);
    [width, width, stride, expected.length].forEach((number, i) =>
      header.writeUInt32LE(number, i * 4),
    );
    fs.writeFileSync(
      path.join(output, `${name}-${transform}.bin`),
      Buffer.concat([header, expected, pixels]),
    );
  }
}
