"""Build, compare and sign Blixt Android releases (Python 3.11+, stdlib only)."""
import argparse
import filecmp
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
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


def record(apk, revision):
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
        "wallet": revision,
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


APK = "blixt-mainnet-unsigned.apk"
BUNDLE = "blixt-mainnet-unsigned.aab"
MANIFEST = "manifest.json"


def file_digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def require_unsigned(path):
    with zipfile.ZipFile(path) as archive:
        # An unsigned bundle may have a plain JAR manifest, but no signatures.
        for name in archive.namelist():
            if SIGNATURE.fullmatch(name) and name.upper() != "META-INF/MANIFEST.MF":
                raise ValueError(f"Found JAR signature in {path.name}")
        if archive.start_dir >= 16:
            with path.open("rb") as stream:
                stream.seek(archive.start_dir - 16)
                if stream.read(16) == b"APK Sig Block 42":
                    raise ValueError(f"Found APK signing block in {path.name}")


def unsigned_files(apk, bundle):
    for path in (apk, bundle):
        require_unsigned(path)
    return {APK: file_digest(apk), BUNDLE: file_digest(bundle)}


def check_release(directory, revision, expected_digest=None):
    manifest = directory / MANIFEST
    if expected_digest is not None and file_digest(manifest) != expected_digest.lower():
        raise ValueError("Manifest SHA-256 differs from the verified CI job")
    data = json.loads(manifest.read_bytes())
    if data["wallet"] != revision:
        raise ValueError("Wrong wallet revision. Check out the exact commit that CI built.")
    if data["unsigned"] != unsigned_files(directory / APK, directory / BUNDLE):
        raise ValueError("Unsigned APK or AAB differs from the manifest")
    return data


def compare_releases(first, second, revision):
    a = check_release(first, revision)
    b = check_release(second, revision)
    compare(a["payload"], b["payload"])
    compare(a["bundlePayload"], b["bundlePayload"])
    for name in (APK, BUNDLE, MANIFEST):
        if not filecmp.cmp(first / name, second / name, shallow=False):
            raise ValueError(f"Byte mismatch in {name}")
    print(f"Both unsigned files and the manifest match for {revision}.")
    for name in (APK, BUNDLE, MANIFEST):
        print(f"{file_digest(first / name)}  {name}")


def build(output):
    """Pass only committed sources to the container. No mounts or host credentials."""
    if output.exists():
        raise ValueError(f"Choose a new output directory instead of {output}")
    if command("git", "status", "--porcelain", "--untracked-files=all"):
        raise ValueError("Build from a clean checkout of the release commit")
    revision = command("git", "rev-parse", "HEAD")
    archive = ["git", "-c", "core.autocrlf=false", "-c", "core.eol=lf",
               "archive", "--format=tar", revision]
    with tempfile.TemporaryDirectory() as tmp:
        iid = Path(tmp) / "image"
        context = subprocess.check_output(
            [*archive, "Dockerfile", ".node-version", ".bun-version"], cwd=ROOT)
        subprocess.run(["docker", "build", "--platform", "linux/amd64", "--load",
                        "--iidfile", iid, "-"], input=context, check=True)
        container = command("docker", "create", "--platform", "linux/amd64", "-i",
                            "-e", f"BLIXT_REVISION={revision}",
                            iid.read_text().strip())
        try:
            with tempfile.TemporaryFile() as source:
                subprocess.run(archive, cwd=ROOT, stdout=source, check=True)
                source.seek(0)
                subprocess.run(["docker", "start", "-ai", container], stdin=source, check=True)
            if command("docker", "inspect", "-f", "{{.State.ExitCode}}", container) != "0":
                raise RuntimeError("Android build failed")
            output.mkdir(parents=True)
            subprocess.run(["docker", "cp", f"{container}:/tmp/blixt-android/out/.",
                            str(output.resolve())], check=True)
        finally:
            subprocess.run(["docker", "rm", "-f", container], check=True, stdout=subprocess.DEVNULL)
    check_release(output, revision)
    print(f"Unsigned mainnet artifacts for {revision} in {output}")


def copy_candidates(source, directory):
    """Accept the Actions ZIP or its extracted contents. Use fixed local names."""
    names = (MANIFEST, APK, BUNDLE)
    if source.is_dir():
        for name in names:
            shutil.copyfile(source / name, directory / name)
        return
    with zipfile.ZipFile(source) as archive:
        if sorted(archive.namelist()) != sorted(names):
            raise ValueError("Expected the three files from verified-unsigned-mainnet.zip")
        for name in names:
            with archive.open(name) as src, (directory / name).open("xb") as dst:
                shutil.copyfileobj(src, dst)


def sign(args):
    """Use local Android and JDK tools. They prompt for any required passwords."""
    if args.output.exists():
        raise ValueError(f"Choose a new directory for signed artifacts: {args.output}")
    if bool(args.upload_keystore) != bool(args.upload_alias):
        raise ValueError("Specify both --upload-keystore and --upload-alias, or neither")
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if not sdk:
        raise ValueError("Set ANDROID_HOME to the Android SDK directory")
    tools = Path(sdk) / "build-tools" / "36.0.0"
    apksigner = ["java", "-jar", tools / "lib/apksigner.jar"]
    signer = args.keystore.resolve(strict=True)
    upload = args.upload_keystore.resolve(strict=True) if args.upload_keystore else signer
    alias = args.upload_alias or args.alias
    revision = command("git", "rev-parse", "HEAD")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as tmp:
        # Only sign private copies of the three files whose digests we check.
        root = Path(tmp).resolve()
        copy_candidates(args.input, root)
        data = check_release(root, revision, args.manifest_sha256)
        signed = root / "signed"
        signed.mkdir()
        apk = signed / "blixt-wallet-mainnet.apk"
        bundle = signed / "blixt-wallet-mainnet.aab"

        print(f"Signing APK for {revision} with alias {args.alias}", flush=True)
        # API 24+ supports v2. Preserve the verified 16 KiB alignment and keep
        # JAR signature entries out of the APK so the unsigned ZIP reproduces.
        subprocess.run([*apksigner, "sign", "--ks", signer, "--ks-key-alias", args.alias,
                        "--alignment-preserved", "true", "--v1-signing-enabled", "false",
                        "--v4-signing-enabled", "false", "--out", apk, root / APK], check=True)
        subprocess.run([*apksigner, "verify", "--verbose", "--print-certs", apk], check=True)
        compare(data["payload"], payload(apk))

        print(f"Signing Play bundle with alias {alias}", flush=True)
        subprocess.run(["jarsigner", "-keystore", upload, "-signedjar", bundle,
                        root / BUNDLE, alias], check=True)
        # jarsigner -verify does not prompt to unlock PKCS12 certificates.
        # Trust only this alias's public certificate for the strict check.
        cert = root / "upload.cer"
        trust = root / "public.jks"
        subprocess.run(["keytool", "-exportcert", "-keystore", upload, "-alias", alias,
                        "-file", cert], check=True)
        subprocess.run(["keytool", "-importcert", "-noprompt", "-keystore", trust,
                        "-storetype", "JKS", "-storepass", "changeit", "-alias", "upload",
                        "-file", cert], check=True)
        subprocess.run(["jarsigner", "-verify", "-strict", "-keystore", trust,
                        "-storetype", "JKS", "-storepass", "changeit", bundle, "upload"], check=True)
        compare(data["bundlePayload"], payload(bundle))
        sums = "".join(f"{file_digest(f)}  {f.name}\n" for f in (apk, bundle))
        (signed / "SHA256SUMS").write_text(sums, encoding="ascii", newline="\n")
        signed.rename(args.output)
    print(f"Verified signed artifacts in {args.output}\n{sums}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    capture = commands.add_parser("record", help="Record an APK built in this checkout")
    capture.add_argument("apk", type=Path)
    capture.add_argument("output", type=Path)
    capture.add_argument("--bundle", type=Path, help="Record and validate the unsigned APK/AAB pair")
    build_cmd = commands.add_parser("build", help="Build unsigned mainnet APK and AAB with Docker")
    build_cmd.add_argument("output", type=Path)
    gate = commands.add_parser("compare-unsigned", help="Require two byte-identical release builds")
    gate.add_argument("first", type=Path)
    gate.add_argument("second", type=Path)
    local = commands.add_parser("sign", help="Sign the verified pair locally without Gradle")
    local.add_argument("input", type=Path, help="Verified Actions ZIP or extracted directory")
    local.add_argument("output", type=Path)
    local.add_argument("--manifest-sha256", required=True, help="Digest from the CI comparison job")
    local.add_argument("--keystore", required=True, type=Path)
    local.add_argument("--alias", required=True)
    local.add_argument("--upload-keystore", type=Path, help="Optional separate Google Play upload key")
    local.add_argument("--upload-alias")
    check = commands.add_parser("compare", help="Compare APKs and/or recorded JSON manifests")
    check.add_argument("--strict", action="store_true",
                       help="Also compare all APK bytes outside the signing block")
    check.add_argument("first", type=Path)
    check.add_argument("second", type=Path)
    args = parser.parse_args()
    if args.action == "build":
        build(args.output)
    elif args.action == "sign":
        sign(args)
    elif args.action == "compare-unsigned":
        compare_releases(args.first, args.second, command("git", "rev-parse", "HEAD"))
    elif args.action == "record":
        revision = os.environ.get("BLIXT_REVISION")
        if revision:
            # The container starts with an index of the pristine git archive.
            if not re.fullmatch("[0-9a-f]{40}", revision):
                raise ValueError("Invalid source revision")
            changes = command("git", "diff", "--name-only") or command(
                "git", "ls-files", "--others", "--exclude-standard")
        else:
            revision = command("git", "rev-parse", "HEAD")
            changes = command("git", "status", "--porcelain", "--untracked-files=all")
        if changes:
            raise SystemExit("Dirty wallet checkout\n" + changes)
        data = record(args.apk, revision)
        if args.bundle:
            with zipfile.ZipFile(args.bundle) as archive:
                r8 = json.loads(archive.read("BUNDLE-METADATA/com.android.tools/r8.json"))
                if r8["compilation"]["buildTimeNs"] != 0:
                    raise ValueError("R8 compilation time was not normalized in the AAB")
            data["unsigned"] = unsigned_files(args.apk, args.bundle)
            bundle = data["bundlePayload"] = payload(args.bundle)
            for name in ["assets/index.android.bundle", *("lib/" + f for f in data["libraries"])]:
                if bundle.get("base/" + name) != data["payload"][name]:
                    raise ValueError(f"APK and AAB differ for {name}")
        args.output.write_text(json.dumps(data, sort_keys=True, indent=2) + "\n",
                               encoding="utf-8", newline="\n")
    else:
        if args.strict and ".json" in (args.first.suffix, args.second.suffix):
            parser.error("--strict requires two APKs")
        compare_builds(args.first, args.second)
        if args.strict:
            compare_containers(args.first, args.second)


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
