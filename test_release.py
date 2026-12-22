import tempfile
import unittest
from pathlib import Path
from release import validate, write_zip, SOURCES, PRODUCT


class ReleaseTests(unittest.TestCase):
    def test_private_strings(self):
        for content in (b"hidden-name", "hidden-name".encode("utf-16-le"),
                        br"\u0068idden-name", b"/" + b"Users/" + b"sample/file",
                        b"-----BEGIN " + b"PRIVATE KEY-----", b"sk-" + b"0"*36):
            with self.assertRaises(ValueError):
                validate("example",content,{"hidden-name"})
        validate("demo",b"demo",{"hidden-name"})

    def test_public_assets(self):
        with self.assertRaises(ValueError):
            validate("config.example.json", b'{"sshAlias":"custom"}', set())
        with self.assertRaises(ValueError):
            validate("screenshot.png", b"\x89PNG\r\n\x1a\n\0\0\0\0tEXt\0\0\0\0", set())
        with self.assertRaises(ValueError):
            validate("RemoteDesk.app/Contents/Resources/diff-LICENSE.txt",
                     b"changed " + b"demo" + b"@example.org", set())

    def test_binary_boundaries(self):
        validate("icon.bin",b"a@\xffb.\xffcd",set())
        with self.assertRaises(ValueError):
            validate("icon.bin",b"\xff"+b"demo"+b"@example.org\xff",set())

    def test_manifest(self):
        self.assertIn("LICENSE", SOURCES)
        self.assertIn("LICENSE", PRODUCT)
        for path in (*SOURCES, *PRODUCT):
            self.assertNotIn(Path(path).name, {"config.json","release-deny.txt",".env",".DS_Store"})
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve()
            (root/"raw").write_bytes(b"demo")
            (root/"link").symlink_to(root/"raw")
            with self.assertRaises(ValueError):
                write_zip(root/"sample.zip",{"ok":root/"link"},set())
