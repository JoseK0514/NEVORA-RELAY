# Encryption: evidence for the export questions

**Proposed answer:** the app uses only encryption that Apple exempts. `ITSAppUsesNonExemptEncryption` is `false` in
Acceptance and Release builds. The account holder answers to Apple for this, so NEVORA confirms it before the first upload.

| Where | What | Whose |
| --- | --- | --- |
| All requests and the live connection | HTTPS through `URLSession` | iOS |
| Sign-in and device keys | Keychain (`SecItemAdd`, `SecItemCopyMatching`) | iOS |
| Opening the app with Face ID | `LocalAuthentication`; no key of its own | iOS |

- The app contains no encryption algorithm, no CryptoKit or CommonCrypto call, and no library from anybody else
  (`scripts/release-preflight` refuses a build that contains one).
- The server hashes passwords and codes and seals the POS secret with Node's built-in functions. It runs on a server and is not part of the app.

Check it again when a library, a VPN, end-to-end encryption or an own protocol is added.

```bash
grep -rnE "CryptoKit|CommonCrypto|SecKey|AES|ChaCha" ios/Relay --include=*.swift
```

This prints nothing today.
