"""Tests for the release payload comparison, using disposable archives."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest
import zipfile

repro = runpy.run_path(str(Path(__file__).with_name("android-repro.py")))
compare_builds = repro["compare_builds"]
payload = repro["payload"]


class AndroidReproTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def apk(self, name, files, compression=zipfile.ZIP_STORED):
        path = self.root / name
        with zipfile.ZipFile(path, "w", compression) as archive:
            for filename, data in files:
                archive.writestr(filename, data)
        return path

    def test_signatures_order_and_compression(self):
        entries = [("classes.dex", b"one"), ("resources.arsc", b"two")]
        a = self.apk("a.apk", entries + [("META-INF/KEY.RSA", b"signature")])
        b = self.apk("b.apk", entries[::-1] + [("META-INF/MANIFEST.MF", b"other")],
                     zipfile.ZIP_DEFLATED)
        compare_builds(a, b)

    def test_added_missing_and_changed_entries(self):
        a = self.apk("a.apk", [("classes.dex", b"a"), ("META-INF/services/x", b"x")])
        b = self.apk("b.apk", [("classes.dex", b"b"), ("lib/x.so", b"x")])
        with self.assertRaises(SystemExit) as error:
            compare_builds(a, b)
        self.assertEqual(str(error.exception).splitlines()[1:],
                         ["META-INF/services/x", "classes.dex", "lib/x.so"])

    def test_duplicates_and_empty_archives(self):
        with self.assertWarns(UserWarning):
            dup = self.apk("dup.apk", [("x", b"a"), ("x", b"b")])
        for path in [dup, self.apk("empty.apk", [("META-INF/CERT.SF", b"a")])]:
            with self.assertRaises(ValueError):
                payload(path)

    def test_strict_rejects_unsigned_zip(self):
        unsigned = self.apk("unsigned.apk", [("classes.dex", b"data")])
        with self.assertRaisesRegex(ValueError, "signing block"):
            repro["compare_containers"](unsigned, unsigned)

    def release(self, name, *, order=False, change_bundle=False):
        directory = self.root / name
        directory.mkdir()
        files = [("classes.dex", b"code"), ("resources.arsc", b"res")]
        apk = self.apk(directory / repro["APK"], files[::-1] if order else files)
        bundle = self.apk(directory / repro["BUNDLE"],
                          [("base/dex/classes.dex", b"other" if change_bundle else b"code")])
        manifest = directory / repro["MANIFEST"]
        manifest.write_text(json.dumps({
            "wallet": "abc", "unsigned": repro["unsigned_files"](apk, bundle),
            "payload": payload(apk), "bundlePayload": payload(bundle),
        }))
        return directory

    def test_release_requires_identical_containers_and_bundle(self):
        first = self.release("first")
        repro["compare_releases"](first, self.release("second"), "abc")
        with self.assertRaisesRegex(ValueError, "Byte mismatch.*apk"):
            repro["compare_releases"](first, self.release("reordered", order=True), "abc")
        with self.assertRaisesRegex(SystemExit, "base/dex/classes.dex"):
            repro["compare_releases"](first, self.release("modified", change_bundle=True), "abc")

    def test_only_expected_files_from_actions_zip(self):
        folder = self.release("unpacked")
        archive = self.apk("verified.zip", [(path.name, path.read_bytes()) for path in folder.iterdir()])
        copies = self.root / "copies"
        copies.mkdir()
        repro["copy_candidates"](archive, copies)
        repro["compare_releases"](folder, copies, "abc")
        with zipfile.ZipFile(archive, "a") as changed:
            changed.writestr("../escape", b"unexpected")
        with self.assertRaisesRegex(ValueError, "Expected the three files"):
            repro["copy_candidates"](archive, copies)
        self.assertFalse((self.root / "escape").exists())

    def test_check_release_before_signing(self):
        directory = self.release("verified")
        check = repro["check_release"]
        checksum = repro["file_digest"](directory / repro["MANIFEST"])
        check(directory, "abc", checksum)
        with self.assertRaisesRegex(ValueError, "revision"):
            check(directory, "old", checksum)
        with self.assertRaisesRegex(ValueError, "Manifest SHA-256"):
            check(directory, "abc", "0" * 64)
        with zipfile.ZipFile(directory / repro["BUNDLE"], "a") as bundle:
            bundle.writestr("untrusted", b"changed")
        with self.assertRaisesRegex(ValueError, "differs from the manifest"):
            check(directory, "abc", checksum)

    def test_unsigned_rejects_both_signature_formats(self):
        with self.assertRaisesRegex(ValueError, "JAR signature"):
            repro["require_unsigned"](self.apk("signed.aab", [("META-INF/KEY.SF", b"sig")]))
        # A marker immediately preceding the central directory must fail closed.
        apk = self.apk("signed.apk", [("classes.dex", b"APK Sig Block 42")])
        with self.assertRaisesRegex(ValueError, "signing block"):
            repro["require_unsigned"](apk)

    def test_apk_and_json_and_different_inputs(self):
        apk = self.apk("a.apk", [("classes.dex", b"data")])
        a, b = self.root / "a.json", self.root / "b.json"
        for path in (a, b):
            path.write_text(json.dumps({"wallet": path.stem, "payload": payload(apk)}))
        compare_builds(apk, a)
        with self.assertRaisesRegex(SystemExit, "inputs"):
            compare_builds(a, b)
