---
title: Post-Quantum Readiness
description: hoike treats post-quantum cryptography as a first-class
  configuration, not an experimental add-on. ML-DSA (Module-Lattice-Based
  Digital Signature…
slug: 0.3/evaluate/post-quantum
---

hoike treats post-quantum cryptography as a first-class configuration, not
an experimental add-on. ML-DSA (Module-Lattice-Based Digital Signature
Algorithm, FIPS 204) is supported at all three security levels alongside
traditional ECDSA.

## Supported algorithms

| Algorithm | Standard | Security level | Signature size | Public key size |
|-----------|----------|----------------|---------------|-----------------|
| ECDSA P-256 | FIPS 186-5 | ~128-bit classical | 72 B | 65 B |
| ECDSA P-384 | FIPS 186-5 | ~192-bit classical | 104 B | 97 B |
| ML-DSA-44 | FIPS 204 | NIST Level 2 (~128-bit PQ) | 2,420 B | 1,312 B |
| ML-DSA-65 | FIPS 204 | NIST Level 3 (~192-bit PQ) | 3,309 B | 1,952 B |
| ML-DSA-87 | FIPS 204 | NIST Level 5 (~256-bit PQ) | 4,627 B | 2,592 B |

hoike uses the `ml-dsa` crate from RustCrypto, which implements FIPS 204.

## Response size impact

Post-quantum signatures are 30-65x larger than ECDSA signatures. This
affects individual response size, bundle size, network bandwidth, and
storage requirements.

### Per-response size comparison

The response size depends on whether a delegated responder certificate
is included in the `certs` field of the `BasicOCSPResponse`.

| Algorithm | Signature | Response (CA-direct, no cert) | Response (delegated, with cert) |
|-----------|-----------|-------------------------------|--------------------------------|
| ECDSA P-256 | 72 B | ~500 B | ~1.2 KB |
| ECDSA P-384 | 104 B | ~530 B | ~1.3 KB |
| ML-DSA-44 | 2,420 B | ~2.8 KB | ~5.5 KB |
| ML-DSA-65 | 3,309 B | ~3.7 KB | ~7.0 KB |
| ML-DSA-87 | 4,627 B | ~5.0 KB | ~9.5 KB |

The delegated certificate adds roughly one public key plus certificate
overhead. For ML-DSA-87, the certificate alone adds ~4 KB.

### Storage at scale

Bundle sizes for varying certificate populations with ML-DSA-87 (worst case):

| Certificates | CA-direct | With delegated cert |
|--------------|-----------|---------------------|
| 10,000 | ~48 MB | ~91 MB |
| 100,000 | ~477 MB | ~906 MB |
| 1,000,000 | ~4.8 GB | ~9.1 GB |
| 10,000,000 | ~47.7 GB | ~90.6 GB |
| 10,000,000 (full chain) | ~47.7 GB | **~160 GB** |

The ~160 GB figure includes a full certificate chain (responder cert +
issuer cert) in every response, which is the worst case for ML-DSA-87.

## Three mitigations

### 1. CA-direct signing

The single most effective size reduction. When the CA signs OCSP responses
directly using its own key (rather than delegating to a separate OCSP
responder key), the responder certificate can be omitted from the
`BasicOCSPResponse.certs` field.

**Size reduction:** roughly 2/3 for ML-DSA algorithms.

**Trade-off:** The CA signing key must be available to the signer process.
This may conflict with key management policies that restrict CA key usage
to certificate issuance. However, for organizations with HSM-attached CA
keys, this is often viable.

**Configuration:** sign with the CA's own key. `hoike sign` always signs
CA-direct; in a configuration file it is what happens when a CA has no
`responder_cert`.

```sh
hoike sign \
  --ca my-ca \
  --crl ca.crl \
  --issuer ca.crt \
  --signing-key ca.key \
  --sig-alg ml-dsa-65 \
  --seal-key seal.key --seal-cert seal.crt \
  -o my-ca.ahu
```

### ML-DSA key files

A signing key is a PKCS#8 file, PEM or DER. RFC 9881 defines three encodings
of an ML-DSA private key, and hoike reads two of them:

| Encoding | Written by | hoike |
|---|---|---|
| `seed` — the 32-byte seed | `openssl genpkey … -provparam ml-dsa.output_formats=seed-only` | loads |
| `both` — the seed and the expanded key | `openssl genpkey -algorithm ML-DSA-65` (the default) | loads since 0.3.2; the seed must derive the stored expanded key |
| `expandedKey` — the expanded key alone | `… output_formats=priv-only` | refused: no seed can be recovered from it |

The 0.3.0 and 0.3.1 binaries read the `seed` form only and reject
OpenSSL's default file with `key does not contain a valid ML-DSA-44,
ML-DSA-65, or ML-DSA-87 PKCS#8 private key`. On those releases, convert the
key:

```sh
openssl pkey -in ca.key -provparam ml-dsa.output_formats=seed-only -out ca.seed.key
```

### 2. Batching

Batch signing amortizes the computational cost of ML-DSA signatures. While
this does not reduce per-response *size*, it is critical for operating
within HSM throughput constraints.

ML-DSA signing performance (approximate, software):

| Algorithm | Signs/sec (software) | Time per 10M batch |
|-----------|---------------------|---------------------|
| ECDSA P-256 | ~50,000 | ~3.3 minutes |
| ML-DSA-44 | ~10,000 | ~16.7 minutes |
| ML-DSA-65 | ~6,000 | ~27.8 minutes |
| ML-DSA-87 | ~3,000 | ~55.6 minutes |

The batch model is inherent to hoike's architecture. The `batch_interval`
should be set to accommodate the signing time for the full certificate
population.

### 3. Delta distribution

> **Not available in hoike today.** The ahu format defines delta bundles
> and `ahu apply` materializes them, but no hoike signer generates one:
> as of 0.3.0 every generation is a full bundle. The figures below are
> what the format makes possible, not what a deployment gets. Size PQ
> deployments for full-bundle transfer until delta generation ships
> ([Delivery Status](/0.3/project/delivery-status/)).

For a stable certificate population, most entries do not change between
generations. Delta bundles contain only the additions, modifications, and
removals since the base epoch.

**Example:** A 10M-certificate deployment with 0.1% daily churn
(10,000 changes):

| Distribution | ML-DSA-87 (CA-direct) | ML-DSA-87 (delegated) |
|-------------|----------------------|------------------------|
| Full bundle | ~47.7 GB | ~90.6 GB |
| Delta (0.1% churn) | ~48 MB | ~91 MB |

Delta distribution would reduce bandwidth by 1000x for stable populations.
See [ahu Bundle Format -- Delta Bundles](/0.3/evaluate/ahu-format/#delta-bundles)
for the delta format specification.

## FIPS 204 compliance notes

hoike's ML-DSA implementation targets FIPS 204 compliance:

| Requirement | Status |
|-------------|--------|
| FIPS 204 parameter sets (ML-DSA-44, 65, 87) | Implemented via `ml-dsa` crate |
| Deterministic signing (hedged, per FIPS 204) | Default mode |
| Key generation per FIPS 204 Section 5 | Delegated to `ml-dsa` crate |
| Signature verification per FIPS 204 Section 6 | Implemented in ahu verify path |

**FIPS 140-3 validation:** The `ml-dsa` crate is not currently FIPS 140-3
validated. For deployments requiring FIPS 140-3 validated cryptography,
use an HSM with ML-DSA support via PKCS#11. hoike's signer supports
PKCS#11 backends for key operations.

## Interoperability testing

Since 0.3.2, two independent implementations check hoike's
ML-DSA on every pull request, in the repository's `pqc` CI job:

* **OpenSSL 3.5.** OpenSSL generates ML-DSA-44, -65 and -87 keys and
  certificates; hoike signs with them; `openssl ocsp` verifies every
  response, batch and live nonce. hoike authenticates ML-DSA CRLs OpenSSL
  signed and rejects one whose signature was altered.
* **Kryoptic 1.5.5**, a PKCS#11 software token with `CKM_ML_DSA`. Keys are
  generated on the token, and hoike signs through the same provider path a
  hardware HSM uses: mechanism discovery, the startup probe, batch signing,
  live nonce signing and `[crypto]` policy. OpenSSL verifies the results.

The first run of the OpenSSL test found the key-file defect described under
[ML-DSA key files](#ml-dsa-key-files). Not tested: a vendor HSM with ML-DSA,
and any relying party other than OpenSSL.

## End-to-end PQC testing

The [cert-revocation-lab](https://github.com/czinda/cert-revocation-lab) includes
an ML-DSA-87 PKI hierarchy (Dogtag PKI + Kryoptic PKCS#11 HSM) with a hoike
deployment that signs OCSP responses with ML-DSA-87. This demonstrates the full
PQC chain: Dogtag issues ML-DSA certs → hoike signs ML-DSA OCSP responses →
NSS-based clients (Firefox, certmonger) validate them.

CIQ achieved CAVP certification for ML-DSA in NSS 3.112 (February 2026), with
FIPS 140-3 validation targeted for Q2 2027.

## Algorithm selection guidance

| Scenario | Recommended | Rationale |
|----------|-------------|-----------|
| Current production, no PQ requirement | ECDSA P-256 | Smallest responses, widest compatibility |
| CNSA 2.0 compliance | ML-DSA-65 or ML-DSA-87 | NSA CNSA 2.0 requires NIST Level 3+ |
| Hybrid transition | ECDSA P-256 + ML-DSA-65 (dual-algorithm) | Supported via `--dual-alg` — one bundle, both algorithms |
| PQ-only, size-constrained | ML-DSA-44 with CA-direct | Smallest PQ option |
| Maximum security | ML-DSA-87 with CA-direct | Full PQ security; CA-direct is the size mitigation available today (deltas are not generated yet) |

## Dual-algorithm bundles

hoike supports dual-algorithm bundles that contain both ECDSA and ML-DSA responses for the same certificate set. The client selects the preferred algorithm via the RFC 6960 §4.4.7.1 `PreferredSignatureAlgorithms` extension.

```sh
hoike sign \
  --ca my-ca \
  --crl ca.crl \
  --signing-key ecdsa.key \
  --sig-alg ecdsa-p256 \
  --dual-alg ml-dsa-87 \
  --pq-signing-key ml-dsa.key \
  -o dual.ahu

# Query with PQ preference
hoike query --url http://localhost:2560 --serial 0A1B2C \
  --issuer-name-b64 ... --issuer-key-b64 ... --prefer ml-dsa-87
```

The bundle index uses a discriminator field (bytes 46-47 of each 48-byte index record) to distinguish algorithm variants. Binary search with `binary_search_preferred` resolves the best match for the client's preference list.

## PKCS#11 ML-DSA

hoike supports ML-DSA signing via PKCS#11 HSMs using the `CKM_ML_DSA` mechanism (full-message, pure variant). The signer validates mechanism support at startup via `get_mechanism_list`. Since 0.3.2 this path is tested against a Kryoptic token; see [Interoperability testing](#interoperability-testing).

```toml
[ca.signing_key]
type        = "pkcs11"
module      = "/usr/lib/libkryoptic_pkcs11.so"
token_label = "hoike-ocsp"
key_label   = "pq-signing"
pin_env     = "HOIKE_HSM_PIN"
```

Build with: `cargo build --release --features pkcs11`

## ML-DSA CMS seals

**In 0.3.1 and earlier a configured seal is always ECDSA P-256.** `seal_key`,
`hoike sign --seal-key` and `ahu apply --seal-key` read P-256 keys only;
given an ML-DSA key they stop with `unknown/unsupported algorithm OID`. Under
`pqc-only` or `cnsa-2.0` on those releases the OCSP responses are ML-DSA and
the bundle seal that authenticates them to an edge is ECDSA P-256.

**Since 0.3.2 an ML-DSA key is a seal key.** Point
`seal_key` at an ML-DSA-44, -65 or -87 PKCS#8 file and `seal_cert` at its
certificate. The file `openssl genpkey -algorithm ML-DSA-87` writes loads as
it is.

```toml
[[ca]]
label     = "enterprise-ca"
sig_alg   = "ml-dsa-87"
seal_key  = "/etc/hoike/seal-ml-dsa-87.p8"
seal_cert = "/etc/hoike/seal-ml-dsa-87.pem"
```

* **Encoding.** Pure ML-DSA with an empty context over the DER signed
  attributes, with SHA-512 as the manifest digest (RFC 9882). The reader also
  accepts SHA-256, the form the library produced before.
* **Policy.** `pqc-only` requires an ML-DSA seal and `cnsa-2.0` an ML-DSA-87
  seal, and both refuse anything else. A signer that ran one of them on 0.3.1
  with a P-256 seal stops signing after the upgrade until its seal key is
  replaced. Under any policy, `hoike check` warns when `sig_alg` is ML-DSA
  and the seal is classical.
* **Edges first.** An edge on 0.3.1 or earlier refuses an ML-DSA seal and
  keeps serving the generation it has. Upgrade every edge before the signer
  changes its seal, then follow
  [Changing the seal key or algorithm](/0.3/operate/runbook/rotation/#changing-the-seal-key-or-algorithm).
* **Size.** An ML-DSA-87 seal with its certificate is about 12 KB, against
  about 0.6 KB for P-256. It is stored once per bundle.
* **Tested against OpenSSL 3.5.** `openssl cms -verify` accepts the ML-DSA
  seals hoike writes, the `ahu` reader verifies the ones `openssl cms -sign`
  makes, and one of the repository's golden vectors is an ML-DSA-87 seal made
  by OpenSSL.
* **Not built.** A seal key in a PKCS#11 token. The seal key is a file even
  when the OCSP signing key is on an HSM.

[CMS Seals](/0.3/evaluate/cms-seals/) has the full algorithm table, RSA included.

## Test coverage

ML-DSA bundle tests are in `crates/hoike-sign/tests/`:

```sh
cargo test -p hoike-sign -- ml_dsa
```

The OpenSSL and Kryoptic tests among them need OpenSSL 3.5 and the Kryoptic
module, and skip without them; see
[Testing](/0.3/project/testing/#tests-that-need-outside-software).

These tests cover:

* ML-DSA-44/65/87 key generation and signing
* Response production with ML-DSA signatures
* Bundle creation with ML-DSA-signed responses
* Verification of ML-DSA-signed bundles
* Round-trip: sign, bundle, load, verify, serve
