---
title: CMS Seals
description: Each ahu bundle carries a detached CMS SignedData (RFC 5652) over
  its manifest. The manifest holds the digests of the index and data sections,
  so the…
slug: 0.3/evaluate/cms-seals
---

Each ahu bundle carries a detached CMS `SignedData` (RFC 5652) over its
manifest. The manifest holds the digests of the index and data sections, so
the one signature covers the whole bundle. The seal is what an edge
authenticates a bundle by; relying parties never see it — they verify the
OCSP responses inside, which carry their own signatures.

> **Seal algorithms differ by version.** Releases up to and including 0.3.1
> seal with **ECDSA P-256 only**. ML-DSA and RSA seal keys, `seal_alg` and
> `--seal-alg` arrive in **0.3.2**. Sections below say which is which.

## Seal structure

* `eContentType` is `id-data`; the content is detached (the manifest octets
  are supplied by the reader).
* Exactly one `SignerInfo`, with a `content-type` and a `message-digest`
  signed attribute. The signature is over the DER signed attributes.
* The signer's certificate is embedded in `certificates`. It identifies the
  signer; it is **not** a trust anchor. Trust comes from the edge's
  configuration ([Seal Trust Policy](/0.3/deploy/seal-trust/)).

The exact rules a reader enforces are in the format specification,
[`ahu-format-spec.md` §2.3](https://github.com/czinda/hoike/blob/main/ahu-format-spec.md).

## Supported seal algorithms

Since 0.3.2:

| Seal key | `seal_alg` | Manifest digest | How it signs |
|---|---|---|---|
| ECDSA P-256 | `ecdsa-p256` | SHA-256 | `ecdsa-with-SHA256` over the signed attributes |
| ML-DSA-44 / 65 / 87 | `ml-dsa-44` / `ml-dsa-65` / `ml-dsa-87` | SHA-512 | Pure ML-DSA over the signed attributes, empty context (RFC 9882) |
| RSA, 2048–8192 bits | `rsa-pss-sha256` (default), `rsa-pss-sha384`, `rsa-pss-sha512` | the digest named | RSASSA-PSS, MGF1 with the same digest, salt as long as the digest |
| RSA, 2048–8192 bits | `rsa-pkcs1-sha256`, `rsa-pkcs1-sha384`, `rsa-pkcs1-sha512` | the digest named | RSASSA-PKCS1-v1_5 |

In 0.3.1 and earlier, only the first row can be configured: every seal-key
loader reads a P-256 key and rejects anything else. (The verifier in those
releases also accepts an ML-DSA seal with a SHA-256 digest, which only the
library API could produce.)

The key type is read from the key file — a PKCS#8 PEM or DER file, including
the encodings OpenSSL writes. A P-256 or ML-DSA key has exactly one seal
algorithm and needs no setting. An RSA key seals with `rsa-pss-sha256` unless
`seal_alg` names another form. A value that does not fit the key is an error.

Not supported as seal keys: ECDSA P-384 and P-521, Ed25519, and keys held in
a PKCS#11 token. P-384 and P-521 sign OCSP responses, but no reader verifies
a seal made with them, so hoike refuses to make one. The seal key is a file
whatever the signing key's backend.

### What the reader checks

* The manifest digest is bound to the signature algorithm before any
  public-key operation: SHA-256 for P-256, the named digest for RSA, SHA-512
  (or, for older seals, SHA-256) for ML-DSA. Any other pairing is rejected.
* The signature algorithm must fit the certified key — an ML-DSA-65
  signature under an ML-DSA-87 certificate is rejected.
* RSASSA-PSS parameters must be present and state the seal's digest, MGF1
  with the same digest, and a salt as long as the digest. The SHA-1 defaults
  are rejected.
* RSA keys must be 2048 to 8192 bits with a public exponent of at least
  65537\.
* An RSA PKCS#1 seal may carry either `sha*WithRSAEncryption` or the bare
  `rsaEncryption` identifier other CMS producers write (RFC 5754 §3.2).

RSA verification in the `ahu` crate is pure Rust; the crate still links no C.

### Seal size

The seal is stored once per bundle. With the signer certificate embedded, a
P-256 seal is about 0.6 KB, an RSA-3072 seal about 1.7 KB and an ML-DSA-87
seal about 12 KB.

## Configuration

The seal key must be a different key from the OCSP signing key — they have
different lifetimes. See [Signer Operations](/0.3/deploy/signer/#cms-seal)
for how the separation is enforced.

```toml
[[ca]]
label     = "enterprise-ca"
seal_key  = "/etc/hoike/seal-key.p8"
seal_cert = "/etc/hoike/seal-cert.pem"
```

Since 0.3.2, an ML-DSA seal:

```toml
[[ca]]
label     = "enterprise-ca"
sig_alg   = "ml-dsa-87"
seal_key  = "/etc/hoike/seal-ml-dsa-87.p8"   # openssl genpkey -algorithm ML-DSA-87
seal_cert = "/etc/hoike/seal-ml-dsa-87.pem"
```

and an RSA seal with the padding and digest chosen:

```toml
# openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072
seal_key  = "/etc/hoike/seal-rsa-3072.p8"
seal_cert = "/etc/hoike/seal-rsa-3072.pem"
seal_alg  = "rsa-pss-sha384"
```

The seal certificate needs the `digitalSignature` key usage. The key and
certificate are proven against each other with a real seal on every signing
pass, so a mismatched or expired replacement fails before anything is
published.

### Cryptographic policy

Since 0.3.2, `[crypto] policy` applies to the seal key as it does
to the signing key, and **refuses** a key outside the profile rather than
warning:

| Profile | Seal key it accepts |
|---|---|
| `compatibility` (default) | P-256, RSA of at least 2048 bits, ML-DSA |
| `enterprise` | P-256, RSA of at least 3072 bits, ML-DSA |
| `high-assurance` | RSA-4096 with SHA-384 or SHA-512, or ML-DSA |
| `cnsa-1.0` | RSA of at least 3072 bits with SHA-384 (`seal_alg = "rsa-pss-sha384"` or `"rsa-pkcs1-sha384"`) |
| `pqc-only` | ML-DSA |
| `cnsa-2.0` | ML-DSA-87 |

In 0.3.1 the policy does not look at the seal, so the stricter profiles run
with a P-256 seal. **A signer on one of them must provision a conforming seal
key before it is upgraded past 0.3.1**, or its signing passes stop.

## Trust on the edge

An edge admits a bundle only if its seal authenticates under configured
trust: `seal_signer_pins` (exact signer certificates) or
`seal_trust_anchors` (a CA that directly issued the signer certificate),
optionally narrowed by `seal_authorizations`. With no trust configured there
is no authenticated admission; `allow_unauthenticated_bundles` is an explicit
demo switch that checks structure only.

Edges need no algorithm setting — they verify whatever algorithm the trusted
signer used. Since 0.3.2 a seal CA of one algorithm may certify a
signer of another, so an existing classical seal CA can issue an ML-DSA seal
certificate.

**Edges from 0.3.1 and earlier verify P-256 seals only.** Given an ML-DSA or
RSA seal they refuse the bundle and keep serving the generation they have.
Upgrade every edge before changing a seal key's algorithm, then follow
[Changing the seal key or algorithm](/0.3/operate/runbook/rotation/#changing-the-seal-key-or-algorithm).
P-256 seals are unaffected in both directions.

## Verification and inspection

```sh
# Authenticate the seal under an edge configuration's trust policy
ahu verify bundle.ahu --config /etc/hoike/hoike.toml

# Also check the OCSP response signatures
ahu verify bundle.ahu --config /etc/hoike/hoike.toml --entries

# Structure and digests only; authenticity not checked
ahu verify bundle.ahu --structure-only
```

Bare `ahu verify bundle.ahu` fails: a verification mode is required.

Since 0.3.2, the tools also say which algorithm sealed a bundle:

* `ahu inspect` prints a Seal section — algorithm, signer key type, manifest
  digest, signer subject and fingerprint. It describes the seal and says so:
  `trust NOT checked`.
* `ahu verify --config` and `hoike check` print the algorithm of an
  authenticated seal, for example
  `Seal: authenticated (ml-dsa-87, signer SHA-256: …)`.
* `hoike check` on a signer loads each configured seal key, makes a seal,
  verifies it against `seal_cert`, applies the policy, and reports the
  algorithm and key size. It warns when `sig_alg` is ML-DSA and the seal is
  classical.

## Interoperability

Seals are standard CMS. Since 0.3.2 the test suite checks both
directions against the OpenSSL command line: `openssl cms -verify` accepts
every seal algorithm hoike writes, and the `ahu` reader verifies detached
signatures `openssl cms -sign` makes (ML-DSA with OpenSSL 3.5). Three golden
vectors in the repository are RSA-PSS, RSA PKCS#1 and ML-DSA-87 seals made by
OpenSSL.

## Current limitations

* **Bounded trust profile.** Exact certificate pins, or signer certificates
  issued directly by a configured anchor. General PKIX path building through
  intermediates is not implemented.
* **Seal keys are files.** PKCS#11 seal keys are not implemented.
* **No P-384, P-521 or EdDSA seals.**
