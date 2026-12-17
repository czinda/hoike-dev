# FIPS 140-3 Status

**hoike (0.3.0, and 0.3.1 on `main`) does not run inside a validated cryptographic module.** Products are not themselves FIPS validated — cryptographic modules are — so the accurate claim for any release of hoike is whether it *uses* validated modules for every approved operation. Today it does not, except where signing is delegated to a validated HSM. This page states exactly where each cryptographic operation executes today, what the target architecture is, and what a deployment can and cannot claim in the meantime.

## Current status

| Operation | Implementation | Inside a validated module? |
|-----------|----------------|----------------------------|
| OCSP response signing, ECDSA P-256 | RustCrypto `p256` / `ecdsa` | No |
| OCSP response signing, ECDSA P-384/P-521, RSA PKCS#1 v1.5, RSASSA-PSS (0.3.1) | `aws-lc-rs` (non-FIPS build) | No |
| OCSP response signing, ML-DSA | RustCrypto `ml-dsa` | No |
| Signing through an HSM | PKCS#11 via `cryptoki` (`--features pkcs11`), any `sig_alg` since 0.3.1 | Yes, when the HSM is validated and the mechanism is in its validated boundary |
| SHA-256 (CertID, bundle index, seal) | RustCrypto `sha2` | No |
| ahu CMS seal | RustCrypto `cms` + `p256` / `ml-dsa` | No |
| OCSP response and CRL signature verification | RustCrypto `ml-dsa`; `aws-lc-rs` for all classical algorithms (non-FIPS build) | No |
| Gossip broadcast signatures | `ed25519-dalek` | No |
| Admin password hashing | `bcrypt` | No — bcrypt is not an approved algorithm |
| Session tokens | `rand` | No |
| TLS on management listeners and outbound channels | rustls with `aws-lc-rs` provider (non-FIPS build) | No |

Enabling `aws-lc-rs`'s FIPS feature would move only the rows `aws-lc-rs` serves (TLS, classical verification, and RSA/P-384/P-521 signing). It is not the fix.

Since 0.3.1 every signing and verification call goes through one crypto provider layer (`hoike_sign::crypto`), which has a reporting hook for FIPS status. It always reports *not validated*: there is no approved-mode detection and no fail-closed switch yet.

### `[crypto]` policy is not FIPS mode

0.3.1 adds a `[crypto]` section with built-in profiles (`compatibility`, `enterprise`, `high-assurance`, `cnsa-1.0`, `pqc-only`, `cnsa-2.0`) that restrict which algorithms the signer will use. **A profile restricts algorithms; it does not make a deployment CNSA or FIPS 140-3 compliant**, and no provider in this build is a validated module. Selecting `high-assurance` or `cnsa-1.0` is a policy statement about algorithms, not a claim about the module that executes them. See [Signature Algorithms and Crypto Policy](crypto-agility.md).

## What a deployment can claim today

- **Signing keys held in a validated HSM, signatures produced by the HSM.** With `signing_key.type = "pkcs11"` the OCSP signature itself is generated inside the HSM's boundary — hoike never falls back to a software key. Whether the digest is computed by the HSM depends on the mechanism the token offers: hoike prefers combined hash-and-sign mechanisms (`CKM_ECDSA_SHA384`, `CKM_SHA256_RSA_PKCS_PSS`, …) and otherwise uses the raw mechanism over a digest computed in software. `hoike check` reports which mechanism each CA uses; where it is a raw mechanism this is a partial claim, and should be stated that way. hoike's PKCS#11 path is tested against SoftHSM2 only; vendor HSMs are not qualified by the project's tests.
- **No claim** for software keys, the seal, gossip, admin authentication, or TLS.

## Target architecture

hoike is intended to ship alongside Red Hat Certificate System on Red Hat Enterprise Linux, and Red Hat products obtain FIPS 140-3 coverage by consuming the operating system's validated module — the OpenSSL FIPS provider — rather than by validating their own. The planned change introduces a single crypto abstraction and backs it with:

1. **OpenSSL on the host**, dynamically linked, in FIPS mode when the host is: hashing, software ECDSA, PBKDF2 password hashing (replacing bcrypt), the DRBG for tokens and jitter, and TLS through OpenSSL-backed `axum-server`, `reqwest`, and `ldap3`. TLS parameters then follow the host's system-wide crypto policy.
2. **PKCS#11 into an HSM** for all production signing keys, as today.
3. **Red Hat Universal Base Image** for the container, so the image inherits FIPS mode, crypto policies, and errata from the host and Red Hat's build pipeline.

Gossip signatures move to ECDSA P-256 through the same abstraction. Ed25519 remains available where the module supports it.

### ML-DSA and FIPS

ML-DSA (FIPS 204) OCSP signing is supported in two configurations:

- **For deployments that require validated cryptography**, ML-DSA keys must reside in a FIPS 140-3 validated HSM whose certificate lists `CKM_ML_DSA` in the approved mode; hoike accesses the key through PKCS#11 and the signature is produced inside the HSM's validated boundary.
- **Software ML-DSA** (via the RustCrypto implementation today, via OpenSSL 3.5 on Red Hat Enterprise Linux 10.1 after the crypto-boundary change) is provided for interoperability and testing. It is not within any validated cryptographic module boundary, and the Red Hat Enterprise Linux system OpenSSL FIPS provider does not implement ML-DSA.

These statements are deliberate. hoike does not describe the software path as "FIPS approved" or as running in "FIPS mode", and it does not claim that a validation is pending. When the validated provider on Red Hat Enterprise Linux gains FIPS 204 algorithms, this page will be updated to say so with the certificate reference.

## Timeline and tracking

The crypto-abstraction work is the second phase of the security roadmap and precedes any Common Criteria evaluation, because the evaluated crypto boundary must not change mid-evaluation. Progress is tracked in the repository's `docs/compliance/` directory; this page will be updated when a release ships that runs entirely on the host module, and a `hoike check --fips` preflight will report the module name, version, and mode at runtime.

## Related pages

- [Hardening Guide](../security/hardening.md)
- [NIAP Common Criteria Status](niap.md)
- [DISA STIG Guidance](stig.md)
- [Post-Quantum Readiness](pqc.md)
