---
title: "Signature Algorithms and Crypto Policy"
description: "0.3.1 adds RSA and the larger NIST curves to OCSP signing — on file keys and on HSMs — routes every signature through one provider layer, and adds a…"
---

> **This page describes hoike 0.3.1, released 2026-12-17.** The 0.3.0
> archives and image sign with `ecdsa-p256` and ML-DSA only, have no
> `[crypto]` section, and do not probe PKCS#11 tokens in `hoike check`.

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

**Not every client verifies every algorithm.** Go's `x/crypto/ocsp` and
Python `cryptography` do not implement RSASSA-PSS for OCSP signatures, so
`rsa-pss-*` responses fail to verify there; OpenSSL, NSS and Java accept
them. For an RSA key and a mixed client population prefer
`rsa-pkcs1-sha256`. See
[Client Interoperability](/evaluate/client-interop/).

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

**What did not change in 0.3.1.** A configured seal key was always P-256 and
the policy did not look at it. Since 0.3.2 a seal key may also be
ML-DSA or RSA, and the policy governs it — see
[CMS Seals](/evaluate/cms-seals/#supported-seal-algorithms). The dual-algorithm path (`--dual-alg`) is still
a P-256 plus ML-DSA pairing. There is no Ed25519, Ed448 or SLH-DSA.

## Verification

Verification of OCSP responses (`ahu verify`) and of CRL sources accepts
ECDSA on all three curves with SHA-256/384/512, RSA PKCS#1 v1.5, RSASSA-PSS
and ML-DSA. In 0.3.0 a CRL signed with P-384 or RSASSA-PSS was rejected
outright (see [Revocation Sources](/deploy/revocation-sources/)).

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
  `pkcs11_session_recovered` join the [audit log](/operate/audit-logging/).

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
still cannot load a PKCS#11 module ([Release Artifacts](/project/release-artifacts/)).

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

The default is `compatibility`, so a configuration with no `[crypto]` section
behaves as before. Six profiles are built in:

| Profile | RSA minimum | ECDSA curves | ML-DSA | Signature digests | SHA-1 CertIDs |
|---|---|---|---|---|---|
| `compatibility` (default) | 2048 | P-256, P-384, P-521 | 44, 65, 87 | SHA-256/384/512 | allowed |
| `enterprise` | 3072 | P-256, P-384, P-521 | 44, 65, 87 | SHA-256/384/512 | allowed |
| `high-assurance` | 4096 | P-384, P-521 | 44, 65, 87 | SHA-384/512 | allowed |
| `cnsa-1.0` | 3072 | P-384 | — | SHA-384 | **off** |
| `pqc-only` | RSA disabled | — | 44, 65, 87 | — | allowed |
| `cnsa-2.0` | RSA disabled | — | 87 | — | **off** |

Whenever a profile allows RSA, it allows both PKCS#1 v1.5 and RSASSA-PSS.
Every ECDSA `sig_alg` fixes its digest: `ecdsa-p256` signs with SHA-256,
`ecdsa-p384` with SHA-384 and `ecdsa-p521` with SHA-512. Combining the table
with that gives the `sig_alg` values each profile accepts:

| Profile | Accepted `sig_alg` values |
|---|---|
| `compatibility` | all fifteen: `ecdsa-p256`, `ecdsa-p384`, `ecdsa-p521`, `rsa-pkcs1-sha256/384/512`, `rsa-pss-sha256/384/512`, `ml-dsa-44/65/87` |
| `enterprise` | the same as `compatibility`, with RSA keys of at least 3072 bits |
| `high-assurance` | `ecdsa-p384`, `ecdsa-p521`, `rsa-pkcs1-sha384/512` and `rsa-pss-sha384/512` (RSA 4096+), `ml-dsa-44/65/87`. No `ecdsa-p256` and no `-sha256` RSA. |
| `cnsa-1.0` | `ecdsa-p384`, `rsa-pkcs1-sha384` and `rsa-pss-sha384` (RSA 3072+). No ML-DSA. Needs `certid_compat = "sha256"`. |
| `pqc-only` | `ml-dsa-44`, `ml-dsa-65`, `ml-dsa-87` |
| `cnsa-2.0` | `ml-dsa-87` only. Needs `certid_compat = "sha256"`. |

### Choosing a profile

- **`compatibility`**: the default. It accepts everything a pre-0.3.1
  configuration could express, plus 2048-bit RSA and above. Use it while you
  migrate, or where 2048-bit RSA relying parties have to be served.
- **`enterprise`**: the same algorithms, with 2048-bit RSA ruled out. It
  suits most private PKIs that sign with RSA 3072 or 4096, or with any ECDSA
  curve.
- **`high-assurance`**: drops everything SHA-256-based (P-256 and the `-sha256`
  RSA variants) and raises RSA to 4096. ML-DSA stays available alongside.
- **`cnsa-1.0`**: the CNSA 1.0 classical suite: P-384 or RSA 3072+ with
  SHA-384 only. It has no post-quantum algorithms and no SHA-1 CertIDs.
- **`pqc-only`**: ML-DSA only, at any of the three parameter sets. No
  classical signatures. SHA-1 CertIDs stay allowed for legacy clients.
- **`cnsa-2.0`**: the CNSA 2.0 signature algorithm, ML-DSA-87, and nothing
  else, with no SHA-1 CertIDs.

### Overrides

`minimum_rsa_bits`, `allowed_curves` (`"p256"`, `"p384"`, `"p521"`) and
`allow_sha1_certid` **replace** the profile's value rather than tighten it:
`enterprise` with `minimum_rsa_bits = 2048` accepts 2048-bit keys again. Errors
and status output then name the policy `<profile> (customized)`. Two limits
hold whatever you set:

- `minimum_rsa_bits` cannot re-enable RSA under `pqc-only` or `cnsa-2.0`. The
  policy is refused and the signer does not start.
- The digest list is not overridable. Adding `"p256"` to `allowed_curves` under
  `high-assurance` or `cnsa-1.0` still refuses `ecdsa-p256`, because SHA-256 is
  not an allowed digest there.

### RSA key sizes

`sig_alg` names only the padding and the digest. The modulus size comes from
the key itself, and hoike accepts any RSA key from 2048 to 8192 bits. The
profile sets the floor:

| RSA key | `compatibility` | `enterprise` | `cnsa-1.0` | `high-assurance` | `pqc-only`, `cnsa-2.0` |
|---|---|---|---|---|---|
| 2048 | yes | no | no | no | no |
| 3072 | yes | yes | yes (SHA-384 only) | no | no |
| 4096 | yes | yes | yes (SHA-384 only) | yes (SHA-384/512) | no |
| 6144–8192 | yes | yes | yes (SHA-384 only) | yes (SHA-384/512) | no |

The size is checked against the key's actual public half. On PKCS#11, that is
the public key bound by the on-token self-test, so an undersized key on a
token is refused just like an undersized file key. Size by size, the tests
cover:

| RSA key | File key | PKCS#11 (SoftHSM2) |
|---|---|---|
| 2048 | OpenSSL interop: `rsa-pkcs1-sha256`, `rsa-pkcs1-sha512`, `rsa-pss-sha256` | Both paddings, signed on the token, verified by hoike and OpenSSL |
| 3072 | OpenSSL interop: `rsa-pkcs1-sha384`, `rsa-pss-sha384`. Also run by hand with `hoike sign`. | No automated test. Run by hand with the released 0.3.1 binary: `rsa-pss-sha384` under `enterprise` |
| 4096 | OpenSSL interop: `rsa-pss-sha512` | No automated test. Run by hand with the released 0.3.1 binary: `rsa-pkcs1-sha512` under `high-assurance` |
| above 4096 | Not tested | Not tested |

The policy tests also check each profile's boundary sizes (2048, 3072 and
4096). 3072- and 4096-bit keys on a token have no automated test. They were run
once by hand against SoftHSM2 with the released 0.3.1 x86_64 archive: the
`hoike check` probe passed, a signer produced a bundle through the token, and
`ahu verify --entries` accepted it. A 3072-bit token key under
`high-assurance` was refused by the probe (`forbids 3072-bit RSA keys
(minimum 4096)`). No vendor HSM has been tested at any size. If you sign on a hardware token at 3072 or 4096
bits, run `hoike check` against it before relying on it: the startup probe
makes a real signature with that key.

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

Both messages were captured on 0.3.1. Since 0.4.0 `hoike serve` checks the
signing material before its first pass, so the same refusal begins
`Signing material preflight failed for <label>:` in place of
`Initial signer pass failed:`.

> **`hoike check` evaluates the policy for every key.** On a signer or
> combined node it loads each CA's signing material as the first pass does —
> the key (file, PKCS#11 or demo), the policy against `sig_alg` and
> `certid_compat`, the responder certificate, the seal pair and the
> live-nonce signer — prints a `Signing Material` section, and exits 1 with
> the message `hoike serve` would stop with. The check does not read the
> revocation source.
>
> In 0.3.2 and earlier a file signing key was not loaded by the check: a
> file-key configuration that violated its profile passed `hoike check` with
> exit 0 and then failed at the restart
> ([#14](https://github.com/czinda/hoike/issues/14)). See
> [Release Notes](/project/release-notes/#040--2026-12-28).

SHA-1 *signatures* are never generated under any profile. SHA-1
*CertIDs* are a separate switch; `cnsa-1.0` and `cnsa-2.0` turn them off, so
those profiles need `certid_compat = "sha256"`.

What the policy is **not**:

- **Not a compliance claim.** A profile restricts algorithms. It does not make
  a deployment CNSA or FIPS 140-3 compliant, and no provider in this build is
  a validated module. See [FIPS 140-3 Status](/evaluate/fips/).
- **Not applied everywhere.** It does not govern CRL verification or what
  an edge admits
  ([czinda/hoike#45](https://github.com/czinda/hoike/issues/45)). Since 0.3.2
  it governs the CMS seal key, and refuses one outside the profile — see
  [CMS Seals](/evaluate/cms-seals/#cryptographic-policy). A signer on
  `high-assurance`, `cnsa-1.0`, `pqc-only` or `cnsa-2.0` with a P-256 seal
  must replace its seal key before it moves to 0.3.2.

## Two failures that are now caught at signing time

- A file-based signing key whose type does not match `sig_alg` fails the
  signing pass.
- A configured `responder_cert` that does not certify the file-based signing
  key fails the signing pass. 0.3.0 embedded the mismatched certificate and
  produced responses that relying parties could not verify.

Both are improvements, and both can turn a configuration that "worked" on
0.3.0 — in the sense of producing bundles — into one that refuses to sign.
`hoike check` loads the key and reports both failures, so run the new
binary's `hoike check` against the signer's configuration before upgrading
it. On 0.3.2 and earlier the check did not load file signing keys: a
mismatched key passed it and the node then exited at its first signing pass.

## Operating these settings

The [Operations Runbook](/operate/runbook/rotation/#signature-algorithm-and-cryptographic-policy-031)
covers what changing them does to a running deployment. In short:

- The policy is **signer-side**. It is checked when signing and when a
  live-nonce key loads; it does not filter what an edge admits or serves.
- A policy the CA's key or algorithm violates makes a signer or combined node
  **exit at startup**, even with a valid bundle on disk. Change the key and
  algorithm first, tighten the policy last.
- `hoike check` catches a violation for file keys and for PKCS#11 keys (the
  token probe applies the policy). On 0.3.2 and earlier it caught PKCS#11
  keys only.
- Turning off SHA-1 CertIDs requires `certid_compat = "sha256"`, after which
  a SHA-1 CertID request — the default of OpenSSL, NSS, Go and Java — is
  answered `unauthorized`
  ([measured](/evaluate/client-interop/#findings)). Check
  `hoike_certid_hash_alg_total` first.
- A 0.3.0 binary rejects a configuration containing `[crypto]`.

## What was run for this page

On a build of `main` (`hoike 0.3.1`): `hoike sign` produced bundles with
`rsa-pss-sha256`, `rsa-pkcs1-sha384` (RSA 3072) and `ecdsa-p384` file keys; a
signer-mode node with an RSA-PSS key generated, admitted and served its bundle
and `hoike query` returned the revoked status under an RSA-PSS signature; a
P-256 key with `--sig-alg ecdsa-p384` was refused (`key/algorithm mismatch`);
`--demo-key` with `ecdsa-p384` was refused; the policy refusals above; and the
PKCS#11 probe against SoftHSM2.

On the released 0.3.1 x86_64 archive, against SoftHSM2: the probe and a
signed, verified bundle for an RSA 3072 key (`rsa-pss-sha384`), an RSA 4096
key (`rsa-pkcs1-sha512`) and a P-384 key (`ecdsa-p384`), each with a delegated
`responder_cert`. Not run by hand for this page, but covered by the test suites below: P-521
and ML-DSA on a token. Not run anywhere: a hardware HSM.

One cosmetic gap: for an RSASSA-PSS response `hoike query` prints the
algorithm as its OID (`1.2.840.113549.1.1.10`) rather than a name.

## What is tested

At the `v0.3.1` tag the test suites pass at 373 (default features) and 427
(with `tls,metrics,pkcs11,dogtag-sync`). They include interoperability tests
against the OpenSSL command line for the nine classical algorithms, and a
SoftHSM2-backed test that covers ECDSA on three curves and both RSA paddings
end to end and runs in CI.

At 0.3.2 the suites pass at 407 and 462. They add ML-DSA
interoperability against OpenSSL 3.5, a Kryoptic-backed test that covers
ML-DSA-44, -65 and -87 on a token, and ML-DSA and RSA bundle seals checked
against OpenSSL's CMS implementation in both directions. All run in CI.

At 0.4.0 the suites pass at 628 (default features) and 709 (with
`tls,metrics,pkcs11,dogtag-sync`), none failed and none ignored. For the
algorithms on this page they add ML-DSA checked against three more
implementations: Bouncy Castle 1.87 issues an ML-DSA CA, a delegated
responder certificate and a CRL; hoike authenticates the CRL and signs with
the Bouncy Castle key file; and Bouncy Castle, the Go standard library and
Python `cryptography` verify the batch and live nonce responses and refuse
altered ones, at all three levels. Still untested there: NSS, GnuTLS, a
Dogtag ML-DSA CA and clients over HTTP. No vendor HSM is exercised by these
tests.

> **ML-DSA key files from OpenSSL load from 0.3.2.** `openssl genpkey
> -algorithm ML-DSA-65` writes the RFC 9881 `both` form; 0.3.0 and 0.3.1
> read only the bare `seed` form and refuse that file. See
> [ML-DSA key files](/evaluate/post-quantum/#ml-dsa-key-files).

Not exercised by any test: a vendor HSM. SoftHSM2 and Kryoptic are software
tokens. The repository's
[cryptographic inventory](https://github.com/czinda/hoike/blob/main/docs/crypto-inventory-2026-12-16.md)
lists every cryptographic operation, where it lives, and what is not yet
built — including an OpenSSL provider and any FIPS mode.
