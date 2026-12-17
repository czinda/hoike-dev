# Signature Algorithms and Crypto Policy

> **This page describes hoike 0.3.1, which is merged to `main` and not yet
> tagged.** The published 0.3.0 archives and image sign with `ecdsa-p256` and
> ML-DSA only, have no `[crypto]` section, and do not probe PKCS#11 tokens in
> `hoike check`. To use what is described here before a 0.3.1 release exists,
> [build from source](../quickstart/install.md#build-from-source) at `main`.

0.3.1 adds RSA and the larger NIST curves to OCSP signing — on file keys and
on HSMs — routes every signature through one provider layer, and adds a
policy that restricts which algorithms a signer may use. The ahu bundle
format is unchanged, and a configuration that worked on 0.3.0 parses and
behaves the same.

## Signature algorithms

`sig_alg` on a `[[ca]]` (and `hoike sign --sig-alg`) selects the OCSP response
signature. The signing key's type must match it exactly: a mismatch fails
before anything is written, and a configured `responder_cert` must certify the
key that was loaded.

| `sig_alg` | Key | File key | PKCS#11 | Demo key |
|---|---|---|---|---|
| `ecdsa-p256` (default) | EC P-256 | yes | yes | yes |
| `ecdsa-p384` | EC P-384 | yes | yes | no |
| `ecdsa-p521` | EC P-521 | yes | yes | no |
| `rsa-pkcs1-sha256`, `-sha384`, `-sha512` | RSA 2048–8192 bits | yes | yes | no |
| `rsa-pss-sha256`, `-sha384`, `-sha512` | RSA 2048–8192 bits | yes | yes | no |
| `ml-dsa-44`, `ml-dsa-65`, `ml-dsa-87` | ML-DSA | yes | yes | yes |

A "no" is refused when the configuration is validated. hoike never
substitutes a different algorithm, and never moves a hardware key's operation
into software.

RSASSA-PSS uses MGF1 over the same digest, with a salt as long as the digest,
and its algorithm identifier carries the full RFC 4055 parameters.

**Live nonce signing** (`nonce_policy = "live"`) uses the same key and
`sig_alg` as batch signing, for file and PKCS#11 keys alike. In 0.3.0 it was
ECDSA P-256 only. The demo key still signs live responses with P-256 only.
Live requests for one CA are signed one at a time, so an HSM's signing latency
bounds that CA's nonce throughput.

**What did not change.** CMS bundle seals are still P-256 or ML-DSA — that is
all the `ahu` verifier knows. The dual-algorithm path (`--dual-alg`) is still
a P-256 plus ML-DSA pairing. There is no Ed25519, Ed448 or SLH-DSA.

## Verification

Verification of OCSP responses (`ahu verify`) and of CRL sources accepts
ECDSA on all three curves with SHA-256/384/512, RSA PKCS#1 v1.5, RSASSA-PSS
and ML-DSA. In 0.3.0 a CRL signed with P-384 or RSASSA-PSS was rejected
outright (see [Revocation Sources](./revocation-sources.md)).

A response's verification now checks the responder certificate's key type
and curve against the signature algorithm rather than assuming P-256.

## PKCS#11 keys

"Yes" in the PKCS#11 column means hoike can drive the mechanism. Whether a
given token offers it is discovered when the key is opened.

- **Mechanism choice.** For each algorithm hoike prefers the token's combined
  mechanism (`CKM_ECDSA_SHA*`, `CKM_SHA*_RSA_PKCS`, `CKM_SHA*_RSA_PKCS_PSS`,
  `CKM_ML_DSA`) and otherwise uses the raw one (`CKM_ECDSA`, `CKM_RSA_PKCS`,
  `CKM_RSA_PKCS_PSS`), hashing the public message in-process. A token that
  offers neither fails the signing pass. There is no software fallback.
- **Finding the key.** By `key_label`, by `key_id` (the hex `CKA_ID`), or by
  both. Zero matches and several matches are both errors.
- **Binding the public key.** At load hoike has the token sign a fixed
  self-test message and binds the first public key that verifies it, taken
  from the token's public-key object, the RSA private object's public
  attributes, `responder_cert`, or the CA key for CA-direct signing. If none
  verifies, signing is refused. **This is a behaviour change:** a token that
  exposes no public key for a delegated responder key now needs
  `responder_cert` configured; 0.3.0 used such a key unverified.
- **Sessions.** Pooled — `session_pool_size`, default 4. A lost session or a
  stale key handle is reopened and retried once.
- **Audit events.** `pkcs11_provider_opened`, `pkcs11_key_loaded` and
  `pkcs11_session_recovered` join the [audit log](../security/audit-logging.md).

```toml
[ca.signing_key]
type        = "pkcs11"
module      = "/usr/lib64/pkcs11/libsofthsm2.so"
slot        = 0
key_label   = "ocsp-signing"      # and/or key_id = "a1b2c3" (hex CKA_ID)
pin_env     = "HOIKE_HSM_PIN"
# session_pool_size = 4
```

### `hoike check` probes the token

For every signing CA with a PKCS#11 key, `hoike check` opens the token,
prints the token, key type and the mechanism `sig_alg` will use, locates the
key, verifies the on-token self-test signature, applies the `[crypto]`
policy, and confirms that `responder_cert` certifies the key. Any failure
exits 1. `hoike serve` runs the same probe at startup and refuses to start if
it fails.

The probe logs in and makes one signature per key, so it needs the PIN and it
shows up in the HSM's own audit trail. Against a SoftHSM2 token holding a
P-256 key, a build of `main` prints:

```text
  ── PKCS#11 Signing Key (probe) ──
    sig_alg:   ecdsa-p256
    Token:     /usr/lib/softhsm/libsofthsm2.so#1910385772 (9 usable signing mechanisms)
    Key:       ec-p256
    Mechanism: CKM_ECDSA (digest computed in-process)
    Self-test: signature made on the token verified
    Status:    OK
```

The two audit events (`pkcs11_provider_opened`, `pkcs11_key_loaded`) are
written during the probe as well.

This closes a real gap in 0.3.0, where a signer with an unusable HSM
configuration started cleanly and failed at its first signing pass. It does
not change which artifact can reach an HSM at all: the static musl archive
still cannot load a PKCS#11 module ([Release Artifacts](../releases/artifacts.md)).

## The `[crypto]` policy

An optional top-level section restricts what the signer will use:

```toml
[crypto]
policy = "enterprise"           # default: "compatibility"
# Optional overrides on top of the profile:
# minimum_rsa_bits = 4096
# allowed_curves = ["p384", "p521"]
# allow_sha1_certid = false     # then use certid_compat = "sha256"
```

| Profile | RSA minimum | Curves | ML-DSA | Signature digests |
|---|---|---|---|---|
| `compatibility` (default) | 2048 | P-256, P-384, P-521 | 44, 65, 87 | SHA-256/384/512 |
| `enterprise` | 3072 | P-256, P-384, P-521 | 44, 65, 87 | SHA-256/384/512 |
| `high-assurance` | 4096 | P-384, P-521 | 44, 65, 87 | SHA-384/512 |
| `cnsa-1.0` | 3072 | P-384 | — | SHA-384 |
| `pqc-only` | disabled | — | 44, 65, 87 | — |
| `cnsa-2.0` | disabled | — | 87 | — |

The policy is checked on every signing pass, for every key backend, before a
key is used. A violation stops the signer rather than degrading it:

```text
Initial signer pass failed: CA 'internal-ca': signing key: cryptographic policy
'enterprise' forbids 2048-bit RSA keys (minimum 3072)
```

```text
Initial signer pass failed: CA 'internal-ca': sig_alg ecdsa-p256: cryptographic
policy 'cnsa-2.0' forbids sha256 in ecdsa-with-sha256 signatures
```

> **`hoike check` does not evaluate the policy for file keys.** It rejects an
> unknown profile name, and for PKCS#11 keys the token probe applies the
> policy. But a file-key configuration that violates its profile passes
> `hoike check` with exit 0 and then fails when `hoike serve` runs its first
> signing pass — the signer does not start. Measured on a build of `main`:
> `policy = "cnsa-2.0"` with an `rsa-pss-sha256` file key. Until `check`
> covers this, start the signer once in staging after changing `[crypto]`. SHA-1 *signatures* are never generated under any profile. SHA-1
*CertIDs* are a separate switch; `cnsa-1.0` and `cnsa-2.0` turn them off, so
those profiles need `certid_compat = "sha256"`.

What the policy is **not**:

- **Not a compliance claim.** A profile restricts algorithms. It does not make
  a deployment CNSA or FIPS 140-3 compliant, and no provider in this build is
  a validated module. See [FIPS 140-3 Status](../compliance/fips.md).
- **Not applied everywhere.** It does not yet govern CMS seals (P-256 or
  ML-DSA) or CRL verification.

## Two failures that are now caught at signing time

- A file-based signing key whose type does not match `sig_alg` fails the
  signing pass.
- A configured `responder_cert` that does not certify the file-based signing
  key fails the signing pass. 0.3.0 embedded the mismatched certificate and
  produced responses that relying parties could not verify.

Both are improvements, and both can turn a configuration that "worked" on
0.3.0 — in the sense of producing bundles — into one that refuses to sign.
`hoike check` will not tell you in advance: it does not load file signing
keys, so a mismatched key passes the check and the node then exits at its
first signing pass. Try the new build against a copy of the signer's
configuration before upgrading the real one.

## Operating these settings

The [Operations Runbook](./operations.md#signature-algorithm-and-cryptographic-policy-031)
covers what changing them does to a running deployment. In short:

- The policy is **signer-side**. It is checked when signing and when a
  live-nonce key loads; it does not filter what an edge admits or serves.
- A policy the CA's key or algorithm violates makes a signer or combined node
  **exit at startup**, even with a valid bundle on disk. Change the key and
  algorithm first, tighten the policy last.
- `hoike check` catches a violation for PKCS#11 keys (the token probe applies
  the policy) and not for file keys.
- Turning off SHA-1 CertIDs requires `certid_compat = "sha256"`, after which
  a SHA-1 CertID request — the `openssl ocsp` default — is answered
  `unauthorized`. Check `hoike_certid_hash_alg_total` first.
- A 0.3.0 binary rejects a configuration containing `[crypto]`.

## What was run for this page

On a build of `main` (`hoike 0.3.1`): `hoike sign` produced bundles with
`rsa-pss-sha256`, `rsa-pkcs1-sha384` (RSA 3072) and `ecdsa-p384` file keys; a
signer-mode node with an RSA-PSS key generated, admitted and served its bundle
and `hoike query` returned the revoked status under an RSA-PSS signature; a
P-256 key with `--sig-alg ecdsa-p384` was refused (`key/algorithm mismatch`);
`--demo-key` with `ecdsa-p384` was refused; the policy refusals above; and the
PKCS#11 probe against SoftHSM2. Not run here: P-521, RSA on a token, ML-DSA on
a token, and any hardware HSM.

One cosmetic gap: for an RSASSA-PSS response `hoike query` prints the
algorithm as its OID (`1.2.840.113549.1.1.10`) rather than a name.

## What is tested

The test suites pass at 373 (default features) and 427 (with
`tls,metrics,pkcs11,dogtag-sync`). They include interoperability tests
against the OpenSSL command line, and a SoftHSM2-backed test that covers
ECDSA on three curves and both RSA paddings end to end and runs in CI.

Not exercised by any test: ML-DSA on a hardware token (SoftHSM2 has none) and
any vendor HSM. The repository's
[cryptographic inventory](https://github.com/czinda/hoike/blob/main/docs/crypto-inventory-2026-12-16.md)
lists every cryptographic operation, where it lives, and what is not yet
built — including an OpenSSL provider and any FIPS mode.
