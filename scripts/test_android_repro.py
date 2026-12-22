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

    def test_apk_and_json_and_different_inputs(self):
        apk = self.apk("a.apk", [("classes.dex", b"data")])
        a, b = self.root / "a.json", self.root / "b.json"
        for path in (a, b):
            path.write_text(json.dumps({"wallet": path.stem, "payload": payload(apk)}))
        compare_builds(apk, a)
        with self.assertRaisesRegex(SystemExit, "inputs"):
            compare_builds(a, b)
