"""Compare Android payloads or record a reproducible mainnet build (stdlib only)."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
TURBO = ROOT / "node_modules" / "react-native-turbo-lnd"
SIGNATURE = re.compile(r"META-INF/(MANIFEST\.MF|[^/]+\.(SF|RSA|DSA|EC))", re.I)
HERMES_MAGIC = bytes.fromhex("c61fbc03c103191f")


def command(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def payload(apk):
    """Ignore only APK signatures, compression and ZIP container metadata."""
    entries = {}
    with zipfile.ZipFile(apk) as archive:
        for item in archive.infolist():
            if item.is_dir() or SIGNATURE.fullmatch(item.filename):
                continue
            if item.filename in entries:
                raise ValueError(f"Duplicate entry {item.filename}")
            with archive.open(item) as stream:
                entries[item.filename] = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
    if not entries:
        raise ValueError("Empty Android payload")
    return entries


def compare(first, second):
    changed = [key for key in sorted(first.keys() | second.keys())
               if first.get(key) != second.get(key)]
    if changed:
        raise SystemExit("Payload differences\n" + "\n".join(changed))
    print(f"All {len(first)} payload entries match.")


def read_build(path):
    if path.suffix != ".json":
        return payload(path), None
    data = json.loads(path.read_text(encoding="utf-8"))
    entries = data.pop("payload")
    if not isinstance(entries, dict) or not entries:
        raise ValueError("Missing Android payload")
    return entries, data


def compare_builds(first, second):
    a, a_info = read_build(first)
    b, b_info = read_build(second)
    compare(a, b)
    if a_info is not None and b_info is not None and a_info != b_info:
        raise SystemExit("Build inputs or metadata differ")


def signing_block(stream):
    """Locate the APK signing block immediately before the ZIP central directory."""
    with zipfile.ZipFile(stream) as archive:
        end = archive.start_dir
    if end < 32:
        raise ValueError("Missing APK signing block")
    stream.seek(end - 24)
    size = int.from_bytes(stream.read(8), "little")
    if stream.read(16) != b"APK Sig Block 42" or not 24 <= size <= end - 8:
        raise ValueError("Missing or invalid APK signing block")
    start = end - size - 8
    stream.seek(start)
    if int.from_bytes(stream.read(8), "little") != size:
        raise ValueError("Inconsistent APK signing block sizes")
    return start, end


def compare_containers(first, second):
    """Require identical ZIP bytes and block boundaries. Verify signatures separately."""
    with first.open("rb") as a, second.open("rb") as b:
        start, end = signing_block(a)
        if signing_block(b) != (start, end):
            raise SystemExit("APK signing block offsets differ")
        length = first.stat().st_size
        if second.stat().st_size != length:
            raise SystemExit("APK sizes differ")
        for low, high in [(0, start), (end, length)]:
            a.seek(low)
            b.seek(low)
            while low < high:
                count = min(high - low, 1024 * 1024)
                if a.read(count) != b.read(count):
                    raise SystemExit("APK bytes outside the signing block differ")
                low += count
        print(f"Identical APK bytes outside the signing block [{start}, {end}).")


def record(apk):
    command("node", "scripts/verify-lnd.js")
    manifest = json.loads((TURBO / "artifacts.json").read_text())
    version = manifest["version"]
    if version == "0.0.23":
        manifest = json.loads((ROOT / "scripts/lnd-0.0.23.json").read_text())
        build = manifest
    else:
        build = manifest["builds"]["android"]

    gradle = (ROOT / "android/build.gradle").read_text()
    ndk = re.search(r'ndkVersion\s*=\s*"([^"]+)"', gradle).group(1)
    ndk_root = Path(os.environ["ANDROID_HOME"]) / "ndk" / ndk
    strip, = (ndk_root / "toolchains/llvm/prebuilt").glob(
        "*/bin/llvm-strip.exe" if os.name == "nt" else "*/bin/llvm-strip"
    )
    entries = payload(apk)
    libraries = {}
    with zipfile.ZipFile(apk) as package, tempfile.TemporaryDirectory() as temp:
        with package.open("assets/index.android.bundle") as bundle:
            header = bundle.read(32)
        if len(header) != 32 or not header.startswith(HERMES_MAGIC):
            raise ValueError("Expected a Hermes bytecode bundle")
        for name, checksum in entries.items():
            if not re.fullmatch(r"lib/[^/]+/liblnd\.so", name):
                continue
            relative = name.removeprefix("lib/")
            raw = TURBO / "android/src/main/jniLibs" / relative
            stripped = Path(temp) / "liblnd.so"
            subprocess.run([strip, "--strip-unneeded", "-o", stripped, raw], check=True)
            expected = build["files"][relative]
            if checksum not in {expected, digest(stripped.read_bytes())}:
                raise ValueError(f"{name} differs from the verified LND library")
            libraries[relative] = {"original": expected, "packaged": checksum}

    if "arm64-v8a/liblnd.so" not in libraries:
        raise ValueError("Missing arm64 LND library")
    return {
        "wallet": command("git", "rev-parse", "HEAD"),
        "lockfile": digest((ROOT / "bun.lock").read_bytes()),
        "turboLnd": {"version": version, "revision": manifest["revision"]},
        "lnd": manifest["lnd"],
        "archive": build["archive"],
        "tools": {
            "node": command("node", "--version"),
            "bun": command("bun", "--version"),
            "java": command("java", "--version").splitlines()[0],
            "ndk": ndk,
            "hermesCompiler": json.loads(
                (ROOT / "node_modules/hermes-compiler/package.json").read_text()
            )["version"],
            "hermesBytecode": int.from_bytes(header[8:12], "little"),
        },
        "metroInputSha1": header[12:32].hex(),
        "libraries": libraries,
        "payload": entries,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    capture = commands.add_parser("record", help="Record an APK built in this checkout")
    capture.add_argument("apk", type=Path)
    capture.add_argument("output", type=Path)
    check = commands.add_parser("compare", help="Compare APKs and/or recorded JSON manifests")
    check.add_argument("--strict", action="store_true",
                       help="Also compare all APK bytes outside the signing block")
    check.add_argument("first", type=Path)
    check.add_argument("second", type=Path)
    args = parser.parse_args()
    if args.action == "record":
        changes = command("git", "status", "--porcelain", "--untracked-files=all")
        if changes:
            raise SystemExit("Dirty wallet checkout\n" + changes)
        data = record(args.apk)
        args.output.write_text(json.dumps(data, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    else:
        if args.strict and ".json" in (args.first.suffix, args.second.suffix):
            parser.error("--strict requires two APKs")
        compare_builds(args.first, args.second)
        if args.strict:
            compare_containers(args.first, args.second)


if __name__ == "__main__":
    main()
