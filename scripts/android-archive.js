// Release tools must work in a clean checkout, including on the signing machine.
// Read the ZIP central directory, which also locates the APK signing block.
// Android uses stored/deflated entries. Never extract paths supplied by the ZIP.
const fs = require("node:fs");
const { crc32, inflateRawSync } = require("node:zlib");

const APK_MAGIC = Buffer.from("APK Sig Block 42");

function endOfDirectory(bytes) {
  // A classic ZIP ends with this 22-byte record and an optional 16-bit comment.
  const limit = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= limit; i--) {
    if (
      bytes.readUInt32LE(i) === 0x06054b50 &&
      i + 22 + bytes.readUInt16LE(i + 20) === bytes.length
    ) {
      return i;
    }
  }
  throw new Error("Missing ZIP end of central directory");
}

class AndroidArchive {
  constructor(file) {
    const bytes = fs.readFileSync(file);
    const end = endOfDirectory(bytes);
    const directory = bytes.readUInt32LE(end + 16);
    const count = bytes.readUInt16LE(end + 10);
    if (
      bytes.readUInt32LE(end + 4) !== 0 ||
      bytes.readUInt16LE(end + 8) !== count ||
      count === 0xffff ||
      directory + bytes.readUInt32LE(end + 12) !== end
    ) {
      throw new Error("Expected a single, non-ZIP64 Android archive");
    }

    this.bytes = bytes;
    this.end = end;
    this.directory = directory;
    this.entries = new Map();
    let pos = directory;
    for (let i = 0; i < count; i++) {
      if (pos + 46 > end || bytes.readUInt32LE(pos) !== 0x02014b50) {
        throw new Error("Invalid ZIP central directory");
      }
      const nameEnd = pos + 46 + bytes.readUInt16LE(pos + 28);
      const name = bytes.toString("utf8", pos + 46, nameEnd);
      if (this.entries.has(name)) throw new Error("Duplicate entry " + name);
      this.entries.set(name, pos);
      pos = nameEnd + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32);
    }
    if (pos !== end) throw new Error("Invalid ZIP directory size");
  }

  read(name) {
    const pos = this.entries.get(name);
    if (pos === undefined) throw new Error("Missing ZIP entry " + name);
    const b = this.bytes;
    const method = b.readUInt16LE(pos + 10);
    const offset = b.readUInt32LE(pos + 42);
    const size = b.readUInt32LE(pos + 24);
    if (
      b.readUInt16LE(pos + 8) & 1 ||
      ![0, 8].includes(method) ||
      offset + 30 > this.directory ||
      b.readUInt32LE(offset) !== 0x04034b50 ||
      b.readUInt16LE(offset + 8) !== method
    ) {
      throw new Error("Unsupported or invalid ZIP entry " + name);
    }
    // Sizes come from the directory, even for streamed ZIPs with data descriptors.
    const nameEnd = offset + 30 + b.readUInt16LE(offset + 26);
    const start = nameEnd + b.readUInt16LE(offset + 28);
    const end = start + b.readUInt32LE(pos + 20);
    if (end > this.directory || b.toString("utf8", offset + 30, nameEnd) !== name) {
      throw new Error("Invalid ZIP local header for " + name);
    }
    const raw = b.subarray(start, end);
    const data = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, size) });
    if (data.length !== size || crc32(data) !== b.readUInt32LE(pos + 16)) {
      throw new Error("Invalid ZIP length or checksum for " + name);
    }
    return data;
  }

  hasSigningBlock() {
    return (
      this.directory >= 16 &&
      this.bytes.subarray(this.directory - 16, this.directory).equals(APK_MAGIC)
    );
  }

  signingBlockStart() {
    if (this.directory < 32 || !this.hasSigningBlock()) {
      throw new Error("Missing APK signing block");
    }
    const size = Number(this.bytes.readBigUInt64LE(this.directory - 24));
    const start = this.directory - size - 8;
    if (size < 24 || start < 0 || Number(this.bytes.readBigUInt64LE(start)) !== size) {
      throw new Error("Invalid APK signing block sizes");
    }
    return start;
  }
}

// Verify the signature separately with apksigner. This checks ZIP bytes,
// including entry order, timestamps, alignment and the compressed streams.
function compareContainers(first, second) {
  const [signed, other] = first.hasSigningBlock() ? [first, second] : [second, first];
  const start = signed.signingBlockStart();
  if (other.hasSigningBlock()) {
    if (start !== other.signingBlockStart() || signed.directory !== other.directory) {
      throw new Error("APK signing block offsets differ");
    }
    if (
      !signed.bytes.subarray(0, start).equals(other.bytes.subarray(0, start)) ||
      !signed.bytes.subarray(signed.directory).equals(other.bytes.subarray(other.directory))
    ) {
      throw new Error("APK bytes outside the signing block differ");
    }
  } else {
    // apksigner pads to a 4 KiB boundary before the block. The directory
    // moves, so its offset in the ZIP end record changes by exactly that shift.
    const before = other.directory;
    if (
      (start !== before && start !== Math.ceil(before / 4096) * 4096) ||
      signed.bytes.subarray(before, start).some((b) => b !== 0) ||
      !signed.bytes.subarray(0, before).equals(other.bytes.subarray(0, before)) ||
      !signed.bytes
        .subarray(signed.directory, signed.end + 16)
        .equals(other.bytes.subarray(before, other.end + 16)) ||
      !signed.bytes.subarray(signed.end + 20).equals(other.bytes.subarray(other.end + 20))
    ) {
      throw new Error("Signed APK differs from the unsigned ZIP");
    }
  }
  console.log("APK layout and bytes match outside the signing changes.");
}

module.exports = { AndroidArchive, compareContainers };
