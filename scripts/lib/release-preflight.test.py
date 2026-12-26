"""The preflight refuses what must not go to Apple. Run: python3 scripts/lib/release-preflight.test.py"""
import json, plistlib, subprocess, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GOOD = {"CFBundleIdentifier": "com.nevora.relay", "CFBundleDisplayName": "Relay", "CFBundleShortVersionString": "0.1.0", "CFBundleVersion": "7",
        "CFBundleExecutable": "Relay", "UIDeviceFamily": [1, 2], "RelayAPIBaseURL": "https://api.relay.dev", "RelayPrivacyURL": "https://www.relay.dev/privacy",
        "RelaySupportURL": "https://www.relay.dev/support", "ITSAppUsesNonExemptEncryption": False, "DTXcode": "2660", "DTSDKName": "iphoneos26.5", "DTPlatformName": "iphoneos"}
APPROVED = ["--host", "api.relay.dev", "--privacy", "www.relay.dev/privacy", "--support", "www.relay.dev/support"]


def legal(approved="2027-01-31", still_open=False):
    text = {"title": "T", "intro": "I", "sections": [{"id": "a", "heading": "A", "blocks": [{"kind": "text", "runs": [{"text": "x", **({"open": True} if still_open else {})}]}]}]}
    return {"approved": approved, "written": "2027-01-30", "pages": [{"id": i, "en": text, "es": text} for i in ("privacy", "terms", "support")]}


class Preflight(unittest.TestCase):
    def run_on(self, change=None, binary=b"", args=APPROVED, remove=(), texts=None):
        with tempfile.TemporaryDirectory() as d:
            app = Path(d) / "Relay.app"
            (app / "es.lproj").mkdir(parents=True)
            (app / "Info.plist").write_bytes(plistlib.dumps({**GOOD, **(change or {})}, fmt=plistlib.FMT_BINARY))
            for name in ("Assets.car", "AppIcon60x60@2x.png", "es.lproj/Localizable.strings", "embedded.mobileprovision"):
                (app / name).write_bytes(b"x")
            (app / "Relay").write_bytes(b"code " + binary)
            (app / "PrivacyInfo.xcprivacy").write_bytes((ROOT / "ios/Relay/Resources/PrivacyInfo.xcprivacy").read_bytes())
            (app / "Legal.json").write_text(json.dumps(texts or legal()))
            for name in remove:
                (app / name).unlink()
            r = subprocess.run([sys.executable, str(ROOT / "scripts/release-preflight"), str(app), *args], capture_output=True, text=True)
            return r.returncode, r.stdout + r.stderr

    def test_a_complete_approved_build_is_ready(self):
        code, out = self.run_on()
        self.assertEqual(code, 0, out)
        self.assertIn("Ready to send", out)

    def test_an_address_that_is_not_the_approved_one_is_refused(self):
        for value in ("https://relay.invalid", "https://localhost", "https://127.0.0.1:4310", "http://api.relay.dev", "https://$(RELAY_API_HOST)", "https://mac.local",
                      "https://api.example.com", "https://other.relay.dev", "https://192.168.1.4"):
            code, out = self.run_on({"RelayAPIBaseURL": value})
            self.assertEqual(code, 1, value)
            self.assertIn("WRONG    The server address", out, value)
        self.assertEqual(self.run_on({"RelayAPIBaseURL": "https://localhost"}, args=["--not-approved-yet"])[0], 1)

    def test_missing_addresses_are_pending_and_never_ready(self):
        empty = {"RelayAPIBaseURL": "https://", "RelayPrivacyURL": "https://", "RelaySupportURL": "https://"}
        self.assertEqual(self.run_on(empty)[0], 1)
        code, out = self.run_on(empty, args=["--not-approved-yet"])
        self.assertEqual(code, 0, out)
        self.assertEqual(out.count("PENDING"), 3)
        self.assertNotIn("Ready", out)

    def test_a_draft_is_pending_and_an_approved_text_has_nothing_open(self):
        code, out = self.run_on(texts=legal(approved=None, still_open=True), args=[*APPROVED, "--not-approved-yet"])
        self.assertEqual((code, out.count("PENDING")), (0, 1), out)
        self.assertEqual(self.run_on(texts=legal(approved=None))[0], 1)
        code, out = self.run_on(texts=legal(still_open=True))
        self.assertEqual((code, out.count("WRONG")), (1, 1), out)
        self.assertEqual(self.run_on(remove=["Legal.json"])[0], 1)

    def test_an_address_nobody_confirmed_is_not_ready(self):
        self.assertEqual(self.run_on(args=[])[0], 1)

    def test_each_thing_apple_or_a_kitchen_would_trip_over_is_refused(self):
        for change, kw in (({"CFBundleIdentifier": "com.nevora.relay.dev"}, {}), ({"CFBundleDisplayName": "Relay Dev"}, {}), ({"NSAppTransportSecurity": {}}, {}),
                           ({"ITSAppUsesNonExemptEncryption": True}, {}), ({"DTXcode": "1640"}, {}), ({"DTSDKName": "iphoneos18.5"}, {}),
                           ({"UIDeviceFamily": [1]}, {}), ({"NSCameraUsageDescription": "x"}, {}), ({}, {"binary": b"RELAY_API_BASE_URL"}), ({}, {"binary": b"scripts/dev-up"}),
                           ({}, {"binary": b"/System/Library/Frameworks/LocalAuthentication.framework/x"}), ({}, {"remove": ["PrivacyInfo.xcprivacy"]}),
                           ({}, {"remove": ["es.lproj/Localizable.strings"]}), ({}, {"remove": ["Assets.car"]})):
            code, out = self.run_on(change, **kw)
            self.assertEqual(code, 1, f"{change} {kw}\n{out}")
            self.assertEqual(out.count("WRONG"), 2 if b"LocalAuthentication" in kw.get("binary", b"") else 1, f"{change} {kw}\n{out}")


unittest.main()
