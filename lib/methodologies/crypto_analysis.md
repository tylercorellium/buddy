---
name: Crypto Analysis
keywords: [crypto, cryptography, encryption, decryption, key, aes, rsa, ecc, tls, ssl, certificate, cipher, hash, hmac, signing, signature, keychain, nsuserdefaults, obfuscation, entropy, random, prng, kdf, pbkdf2, pinning, certificate pinning]
---

Focus on where keys and secrets live and how they are derived or used — not just that crypto is present.

## Recommended agent decomposition

1. **key-storage-scanner** — `read_file` on known secret locations (`/data/data/<pkg>/shared_prefs/`, `/private/var/mobile/Containers/`, keychain plist paths). Report: any base64 blobs, hex strings, or cleartext credentials found.
2. **tls-inspector** — `write_frida_script` hooking `SecTrustEvaluate` / `SSLHandshake` (iOS) or `X509TrustManager` (Android) to detect certificate pinning. Report: pinning present, bypass possible.
3. **crypto-api-tracer** — `frida_attach` + `write_frida_script` hooking CommonCrypto (`CCCrypt`), OpenSSL (`EVP_*`), or BouncyCastle entry points. Report: algorithm, key length, IV reuse, mode of operation.
4. **entropy-checker** — `read_file` suspected key material files and check for low-entropy patterns (repeated bytes, ASCII sequences). Report: entropy estimate and location.

## Tool priorities

- `frida_attach` + `write_frida_script` is the primary instrument — most crypto bugs are visible at the API boundary.
- `read_file` for on-disk key material before going dynamic.
- `get_console_log` can surface debug-mode key logging or certificate errors.
- Avoid UI tools unless navigating to a login or crypto-triggering flow is required.
- Use `create_artifact` for Frida hook scripts and key material reports.

## Key questions to answer

- Are keys hardcoded, derived, or fetched from a remote server?
- Is IV/nonce reused across encryptions?
- Is certificate validation bypassable?
- Are secrets stored in cleartext on-disk or in logs?
