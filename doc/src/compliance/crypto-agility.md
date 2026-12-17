# Signature Algorithms and Crypto Policy

hoike 0.3.1 adds cryptographic agility to the signer: OCSP responses can be
signed with ECDSA on three curves, RSA PKCS#1 v1.5, RSASSA-PSS and ML-DSA, from
file keys and from PKCS#11 tokens, under an optional `[crypto]` policy that
restricts what the signer will use. The ahu bundle format is unchanged and
existing configurations parse unchanged. 0.3.1 is the version on `main` and
not yet a tagged release: the v0.3.0 archives and image sign with ECDSA P-256
and ML-DSA only, so build from source to use the algorithms below.

Status words on this page describe *implementation*, never qualification or
certification. The upstream
[cryptographic inventory](https://github.com/czinda/hoike/blob/main/docs/crypto-inventory-2026-12-16.md)
lists every cryptographic operation hoike performs and what is not yet built.

## Choosing `sig_alg`

`sig_alg` on a `[[ca]]` (and `hoike sign --sig-alg`) selects the OCSP response
signature. The signing key's type must match it exactly — a mismatch fails
before anything is written — and a configured `responder_cert` must certify the
loaded key. Before 0.3.1 a mismatched responder certificate was embedded
anyway and produced responses relying parties could not verify.

| `sig_alg` | Key | File key | PKCS#11 | Demo |
|---|---|---|---|---|
| `ecdsa-p256` (default) | EC P-256 | yes | yes | yes |
| `ecdsa-p384` | EC P-384 | yes | yes | no |
| `ecdsa-p521` | EC P-521 | yes | yes | no |
| `rsa-pkcs1-sha256`, `-sha384`, `-sha512` | RSA 2048–8192 | yes | yes | no |
| `rsa-pss-sha256`, `-sha384`, `-sha512` | RSA 2048–8192 | yes | yes | no |
| `ml-dsa-44`, `ml-dsa-65`, `ml-dsa-87` | ML-DSA | yes | yes | yes |

A "no" is refused at configuration validation; hoike never substitutes a
different algorithm or a software key for a hardware one.

```toml
[[ca]]
label = "enterprise-issuing-01"
sig_alg = "ecdsa-p384"
responder_cert = "/etc/hoike/responder-01.pem"
seal_key = "/etc/hoike/seal-key.p8"
seal_cert = "/etc/hoike/seal-signer.pem"

[ca.signing_key]
type = "file"
path = "/etc/hoike/ocsp-p384.p8"
```

RSASSA-PSS uses MGF1 over the same digest with a salt as long as the digest,
and its `AlgorithmIdentifier` carries full RFC 4055 parameters; other PSS
shapes are rejected. SHA-1 signatures are never generated.

### Live nonce signing

`nonce_policy = "live"` uses the same key and `sig_alg` as batch signing for
file and PKCS#11 keys — every algorithm in the table, not only P-256 as before
0.3.1. The demo key still signs live responses with ECDSA P-256 only. Live
requests for one CA are signed one at a time, so an HSM's signing latency
bounds that CA's nonce throughput. See [Nonce Policies](../operator/nonce-policies.md).

## PKCS#11 keys

"yes" in the PKCS#11 column means hoike can drive the mechanism; whether a
given token offers it is discovered when the key is opened.

| Algorithm | Preferred (combined) mechanism | Fallback (raw) mechanism |
|---|---|---|
| ECDSA | `CKM_ECDSA_SHA256` / `_SHA384` / `_SHA512` | `CKM_ECDSA`, hashing in-process |
| RSA PKCS#1 v1.5 | `CKM_SHA256_RSA_PKCS` / `384` / `512` | `CKM_RSA_PKCS`, with hoike building the DigestInfo |
| RSASSA-PSS | `CKM_SHA256_RSA_PKCS_PSS` / `384` / `512` | `CKM_RSA_PKCS_PSS`, hashing in-process |
| ML-DSA | `CKM_ML_DSA` | — |

A token with neither mechanism fails the signing pass — the private-key
operation never moves to software. Mechanism discovery asks the token only
about the mechanisms hoike can use.

- **Key lookup.** The key is located by `key_label`, `key_id` (hex `CKA_ID`)
  or both; zero or several matches is an error.
- **Public-half binding.** At load hoike signs a fixed self-test message on the
  token and binds the first public key that verifies it, taken from the
  token's public-key object, the RSA private object's public attributes,
  `responder_cert`, or the CA key for CA-direct signing. If none verifies,
  signing is refused: store the public key on the token or configure
  `responder_cert`. (Before 0.3.1, a delegated key with no public half on the
  token was used unverified.)
- **Sessions.** Sessions are pooled (`session_pool_size`, default 4). A lost
  session or stale key handle is reopened and retried once.
- **Audit.** Provider open, key load and session recovery are written to the
  audit log as `pkcs11_provider_opened`, `pkcs11_key_loaded` and
  `pkcs11_session_recovered`.

```toml
[ca.signing_key]
type = "pkcs11"
module = "/usr/lib64/pkcs11/libkryoptic_pkcs11.so"
token_label = "hoike-ocsp"
key_label = "ocsp-signing"
# key_id = "01a2"              # hex CKA_ID; with key_label, both must match
pin_env = "HOIKE_HSM_PIN"
# session_pool_size = 4
```

### Startup probe

For each signing CA with a PKCS#11 key, `hoike check` opens the token, reports
the token, key type and the mechanism `sig_alg` will use, locates the key,
verifies an on-token self-test signature, applies `[crypto]` policy, and
confirms `responder_cert` certifies the key. Any failure exits 1. `hoike serve`
runs the same probe at startup and refuses to start on failure. The check logs
in and makes one signature per key.

The musl release archive cannot load a PKCS#11 module at all; see
[Deployment and Packaging](../operator/deployment.md#release-artifacts).

## `[crypto]` policy

An optional `[crypto]` section restricts what the signer will use:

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
| `compatibility` | 2048 | P-256, P-384, P-521 | 44, 65, 87 | SHA-256/384/512 |
| `enterprise` | 3072 | P-256, P-384, P-521 | 44, 65, 87 | SHA-256/384/512 |
| `high-assurance` | 4096 | P-384, P-521 | 44, 65, 87 | SHA-384/512 |
| `cnsa-1.0` | 3072 | P-384 | — | SHA-384 |
| `pqc-only` | disabled | — | 44, 65, 87 | — |
| `cnsa-2.0` | disabled | — | 87 | — |

The policy is checked on every signing pass, for every key backend, before a
key is used. SHA-1 signatures are never generated under any profile; SHA-1
CertIDs are a separate switch (`cnsa-1.0` and `cnsa-2.0` turn them off).

> **A profile restricts algorithms — it does not make a deployment CNSA or
> FIPS 140-3 compliant.** No provider in this build is a validated module (see
> [FIPS 140-3 Status](fips.md)). The policy does not yet govern CMS seals
> (P-256 or ML-DSA) or CRL verification, which apply the `compatibility`
> profile, and `hoike sign` has no policy flag.

## Verification

`ahu verify --entries` (OCSP responses) and CRL sources accept ECDSA on all
three curves with SHA-256/384/512, RSA PKCS#1 v1.5, RSASSA-PSS and ML-DSA. OCSP
response verification checks the responder certificate's key type and curve
against the signature algorithm instead of assuming P-256.

## The provider layer

The `hoike_sign::crypto` module (see the [Rust API](../reference/rust-api.md))
is the single place algorithms are defined:

| Component | Role |
|---|---|
| Algorithm registry | One table of `sig_alg` names, OIDs and signature size bounds |
| Encoding | `AlgorithmIdentifier` production and strict parsing (RFC 4055 PSS parameters); raw ↔ DER ECDSA for all three curves |
| `CryptoProvider` trait | Opaque key handles and capability reporting; a startup capability check |
| Software provider | RustCrypto `p256` (P-256 signing, deterministic and byte-identical to earlier releases), AWS-LC (RSA, P-384, P-521, all classical verification), RustCrypto `ml-dsa` |
| PKCS#11 provider | Mechanism discovery, session pool, public-half binding, audit events |
| Policy | `CryptoPolicy` and the six built-in profiles |

File-key signing for every algorithm, OCSP response verification and CRL
authentication go through it.

## Bundles and client negotiation

The ahu format needed no change: the index stores `data_length` as `u32`, so
RSA-8192 or ML-DSA-87 signatures are nowhere near a format limit, and
classical single-algorithm bundles use discriminator `0` whatever the
algorithm. A client's RFC 6960 §4.4.7.1 preference can therefore select
between a classical and an ML-DSA response in a
[dual-algorithm bundle](../architecture/dual-algorithm.md), but cannot
distinguish RSA from ECDSA — there is one classical slot.

## Evidence and open gaps

- `crates/hoike-sign/tests/crypto_agility.rs`: OpenSSL 3.0 verifies hoike
  responses for all nine classical algorithms, and hoike verifies
  OpenSSL-signed certificates and CRLs.
- `crates/hoike-sign/tests/pkcs11_softhsm.rs`: ECDSA on three curves and both
  RSA paddings end to end against SoftHSM2, in CI.

Not yet covered:

- Hardware ML-DSA and vendor HSMs (Luna, nShield, Kryoptic) are not exercised
  by these tests.
- Seal algorithms remain P-256 or ML-DSA with SHA-256; the seal algorithm is
  not configurable.
- Demo keys and the dual-algorithm CLI path still use the original P-256 /
  ML-DSA bridges.
- No OpenSSL provider, no FIPS approved-mode detection (the reporting hook
  always says not validated), and no SHA-224, Ed25519/Ed448 or SLH-DSA.
- RHCS/Dogtag, NSS, Java and Windows interoperability is not exercised.
