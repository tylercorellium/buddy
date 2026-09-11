---
key: crypto-analysis
name: Crypto Analysis
version: 1
keywords: [crypto, cryptography, encryption, decryption, key, aes, rsa, ecc, tls, ssl, certificate, cipher, hash, hmac, signing, signature, keychain, obfuscation, entropy, random, prng, kdf, pinning]
supportedOutcomes: [orientation, applicability, reachability, root_cause, exploitability_assessment]
requiredInputs: []
stageTemplate: [{"key":"inventory","purpose":"Identify relevant cryptographic surfaces and persisted evidence","maxImpact":"none"},{"key":"storage","purpose":"Assess key and secret storage","maxImpact":"low"},{"key":"runtime","purpose":"Observe cryptographic API use where justified","maxImpact":"medium"},{"key":"review","purpose":"Evaluate findings and evidence limits","maxImpact":"none"}]
qualityRules: [distinguish algorithm presence from a demonstrated weakness, never persist secret values as review evidence, dynamic instrumentation requires a grounded target API]
toolPolicyHints: [inspect metadata and storage before runtime hooks, redact keys credentials and bearer values, grant instrumentation only for a named evidence requirement]
---

Focus on where keys and secrets live and how they are derived or used, not merely that cryptography is present.

## Planning-only sequence

1. Inventory the relevant application, storage locations, protocols, and supplied evidence.
2. Define evidence-safe checks for hardcoded or improperly stored material without retaining secret values.
3. Identify concrete APIs or call paths before proposing dynamic instrumentation.
4. Evaluate nonce or IV handling, algorithm and mode choices, trust validation, and derivation parameters using measurable criteria.
5. Record redacted findings, limitations, recovery requirements, and the exact scope supported by evidence.

Do not execute tools or claim observations during planning. Ask focused questions when the product, process, storage path, protocol, or expected evidence is not grounded.
