# Response Production

The signer produces OCSP responses in batch, packaging them into ahu
bundles. This page covers the batch model, live signing, timestamp rules,
dual CertID support, status outcomes, the signature algorithms and crypto
provider layer, and post-quantum sizing.

## Batch model

hoike signs responses in bulk rather than on-demand. This design has
several consequences:

- **No signing at request time on the batch path.** The edge serves
  pre-signed bytes. (The live nonce path below is the one exception.)
- **Responses are valid for a window.** Each response has a `thisUpdate`
  and `nextUpdate` defining its validity period.
- **Revocation propagation has latency.** A revoked certificate is not
  reflected in OCSP responses until the next batch run.

### Batch parameters

| Parameter | Default | Description |
|-----------|---------|-------------|
| `batch_interval` | 3600 s (1 hour) | How often the signer produces a new generation |
| `validity_secs` | 86400 s (24 hours) | The base `nextUpdate - thisUpdate` window |
| `jitter_secs` | 7200 s (2 hours) | Upper bound of a deterministic per-certificate extension of `nextUpdate` |

The jitter is deterministic: it is derived from a SHA-256 hash of the
serial number, so the same certificate always gets the same offset. It is
*added* to `nextUpdate`, so it only ever extends a response's window, and
the result is capped by the source's own `nextUpdate`. This prevents a
mass-expiry event where all responses expire simultaneously.

```mermaid
gantt
    title Response validity windows (batch_interval = 1h, validity = 24h, jitter up to 2h)
    dateFormat HH:mm
    axisFormat %H:%M

    section Batch 1
    Response A (jitter +0m)     :active, 00:00, 1440m
    Response B (jitter +15m)    :active, 00:00, 1455m
    Response C (jitter +42m)    :active, 00:00, 1482m

    section Batch 2
    Response A (jitter +0m)     :active, 01:00, 1440m
    Response B (jitter +15m)    :active, 01:00, 1455m
    Response C (jitter +42m)    :active, 01:00, 1482m
```

The signer outage budget -- how long the signer can be down before edges
serve expired responses -- is `validity_secs − batch_interval`, 23 hours at
the defaults. Jitter only raises individual responses above that floor.

### Epoch management

Each batch run increments the epoch. The epoch is a monotonically
increasing integer that:

1. Uniquely identifies a generation of the working set
2. Enables anti-rollback checks at the edge
3. Links to the parent generation via `prev_manifest_digest`

The signer must persist the current epoch across restarts. Reusing an
epoch is a fatal error.

Each generation also gets a **`bundle_id`**, a UUIDv7 assigned at
production (since 0.3.0). The epoch orders generations within a scope; the
`bundle_id` names one artifact, and is what the audit log, admin API and web
UI use to say which generation a node is serving. See
[ahu Bundle Format](ahu-format.md#bundle-identity).

### Live signing and the signed unknown

Nonce-bearing requests are the one case where a response cannot be
pre-signed: the nonce did not exist when the batch ran. Under
`nonce_policy = "live"`, a signer or combined node builds a fresh
`SingleResponse` carrying the client's nonce and signs it at request time,
using the status extracted from the stored pre-signed response for that
serial. Since 0.3.1 live signing works with every `sig_alg` on file and
PKCS#11 keys, through the same provider path, mechanisms and `[crypto]`
policy as batch signing (earlier releases supported ECDSA P-256 only); the
demo key is ECDSA P-256 only. Live requests for one CA are signed one at a
time, so the key's signing latency -- an HSM round trip, for a token key --
bounds that CA's nonce throughput. Edges cannot sign; with `nonce_policy = "forward"` they relay
nonce-bearing requests to the CA's `forward_to` signer instead.

The **signed unknown** extends live signing to serials with no stored
entry. When the CA's scope is `authoritative-complete`, the bundle asserts
the full issued population, so a serial with no entry was never issued.
If the request carries a nonce, the signer produces a freshly signed
RFC 6960 `certStatus: unknown` response on demand. Three conditions must
hold:

1. The live path -- signer or combined mode (an edge forwards instead)
2. An `authoritative-complete` scope for the CA
3. A nonce in the request

A keyless edge with `nonce_policy = "forward"` forwards these no-entry
nonce requests to the scope's `forward_to` signer, which synthesizes the
signed unknown. Partial scopes never produce it: a partial bundle cannot
prove a serial was never issued.

## Timestamp rules

hoike follows RFC 9919 Section 5 and RFC 6960 for timestamp formatting:

| Rule | Specification |
|------|---------------|
| Format | `GeneralizedTime` (ASN.1) |
| Timezone | UTC only (`Z` suffix, never `+00:00`) |
| Seconds | Always present (never omit seconds) |
| Fractional seconds | Never used |
| Example | `20260115120000Z` |

### Validity computation

```
thisUpdate     = source snapshot's thisUpdate   (the CRL's thisUpdate for a CRL source)
nextUpdate     = min(thisUpdate + validity_secs + jitter(serial),
                     source nextUpdate)
producedAt     = time of production
jitter(serial) = (first 32 bits of SHA-256(serial) / 2^32) × jitter_secs
```

Every response in a generation shares `thisUpdate` and `producedAt`; only
`nextUpdate` varies per certificate. A generation whose responses would
already be expired is refused. `ahu inspect` shows the spread as
`next_update_min` / `next_update_max`.

## Dual CertID support

RFC 9919 mandates SHA-256 for the `CertID` hash algorithm, but many
existing OCSP clients still send SHA-1 CertIDs (as specified in the
original RFC 6960). hoike supports both via the `--certid-compat` flag:

| Mode | Behavior |
|------|----------|
| `sha256` | Produce only SHA-256 CertID entries |
| `sha1` | Produce only SHA-1 CertID entries (legacy only) |
| `dual` | Produce one `BasicOCSPResponse` with two `SingleResponse` entries: one SHA-1, one SHA-256 |

### Dual mode response structure

In dual mode, each certificate gets a single `BasicOCSPResponse` containing
two `SingleResponse` entries:

```
BasicOCSPResponse
  ResponseData
    producedAt: 20260115120000Z
    responses:
      SingleResponse                    # SHA-256 CertID
        certID:
          hashAlgorithm: SHA-256
          issuerNameHash: <SHA-256 of issuer Name>
          issuerKeyHash:  <SHA-256 of issuer SPKI>
          serialNumber:   <serial>
        certStatus: good
        thisUpdate: 20260115120000Z
        nextUpdate: 20260116120000Z

      SingleResponse                    # SHA-1 CertID (compatibility)
        certID:
          hashAlgorithm: SHA-1
          issuerNameHash: <SHA-1 of issuer Name>
          issuerKeyHash:  <SHA-1 of issuer SPKI>
          serialNumber:   <serial>
        certStatus: good
        thisUpdate: 20260115120000Z
        nextUpdate: 20260116120000Z
```

Both entries share the same status, timestamps, and signature. The bundle
index stores two entry keys for this response: one for each CertID hash.
Regardless of whether the client sends a SHA-1 or SHA-256 CertID, the same
response bytes are returned.

## Status outcomes

The signer produces four types of status:

### Good

The certificate is known and not revoked. The signer has the serial number
in its good-serials list and it does not appear as revoked in the CRL.

```
certStatus: good
```

### Revoked

The certificate appears in the CRL. The response includes the revocation
time and reason:

```
certStatus: revoked
  revocationTime:  20260110153000Z
  revocationReason: keyCompromise (1)
```

Revocation reasons are taken directly from the CRL entry's `reasonCode`
extension. If no reason is present, the reason is omitted (as per
RFC 6960).

### Unknown

`unknown` is produced in one place: the [signed unknown](#live-signing-and-the-signed-unknown)
on the live path. When a CA's scope is `authoritative-complete`, a serial with
no stored entry is provably never-issued. If the request carries a nonce, the
signer produces a freshly signed RFC 6960 `certStatus: unknown` response on
demand (an edge with `nonce_policy = "forward"` forwards the request to the
signer, which synthesizes it).

Bundles themselves carry only `good` and `revoked` entries. Directory
certificates the CA marked `INVALID` or `EXPIRED` are excluded from the
snapshot entirely -- they leave no entry, and requests for them are answered
like any other no-entry serial (see [Unauthorized](#unauthorized) below).

```
certStatus: unknown
```

### Unauthorized

`unauthorized` is a response status, not a certificate status: the unsigned
error returned in two cases. First, an out-of-scope CertID -- a request whose
issuer name and key hashes match no configured CA scope; the responder has no
authority for that issuer, and RFC 9919 Section 3.2.3 makes the unsigned
error the correct answer. Second, a serial with no entry in the loaded
bundle: a partial scope cannot prove anything about a serial it cannot see,
and a pre-signed bundle cannot answer a nonce, so the responder refuses to
assert and returns the unsigned error rather than fabricating a `good`.

```
OCSPResponse.responseStatus: unauthorized (6)
```

## Dual-algorithm bundle production

hoike supports producing bundles that contain both ECDSA and ML-DSA responses for the same certificate set. This enables gradual PQC migration without a flag day.

The `produce_dual_bundle` function takes two signers (classical + post-quantum) and produces a single bundle where each certificate has two index entries distinguished by the `discriminator` field. Clients negotiate their preferred algorithm via the RFC 6960 §4.4.7.1 `PreferredSignatureAlgorithms` extension.

```sh
hoike sign \
  --ca my-ca --crl ca.crl --issuer ca.crt \
  --signing-key ecdsa.key --sig-alg ecdsa-p256 \
  --dual-alg ml-dsa-87 --pq-signing-key ml-dsa.key \
  --seal-key seal.key --seal-cert seal.crt \
  -o dual.ahu
```

The CMS seal on a dual-algorithm bundle is configured via the paired
`--seal-key` / `--seal-cert` flags and must use a key distinct from either
signing key.

## Signature algorithms and the crypto provider layer

Since 0.3.1 every OCSP signature, and every signature hoike verifies, goes
through one provider layer in the `hoike-sign` crate (`hoike_sign::crypto`):

- **Algorithm and OID registry.** One table maps each `sig_alg` name to its
  key type, signature `AlgorithmIdentifier`, OID, and signature-size bounds.
  Before 0.3.1 the ECDSA signature OID was defined in six separate places.
- **`CryptoProvider` trait.** Providers expose opaque key handles and report
  their capabilities; a signer is built from a provider key plus a signature
  algorithm and the configured policy, and plugs into the OCSP response
  builder. Two providers exist:
  - **software** -- RustCrypto `p256` for ECDSA P-256 signing (the same
    deterministic RFC 6979 implementation as before, byte-identical output),
    AWS-LC (`aws-lc-rs`, non-FIPS build) for RSA, P-384 and P-521 signing and
    for all classical verification, and RustCrypto `ml-dsa` for ML-DSA;
  - **pkcs11** -- signs on a hardware token, discovering combined or raw
    mechanisms and never falling back to software (see
    [Signer Mode](../operator/signer.md#pkcs11--hsm-support)).
- **Policy.** The `[crypto]` policy is checked by the signer for every key
  backend before a key is used. A policy answers "is this allowed here?"; a
  provider answers "can I do it?"; both must say yes.

| `sig_alg` | Signature algorithm | Notes |
|-----------|---------------------|-------|
| `ecdsa-p256` / `-p384` / `-p521` | ECDSA with SHA-256 / SHA-384 / SHA-512 | DER `ECDSA-Sig-Value` |
| `rsa-pkcs1-sha256` / `384` / `512` | RSASSA-PKCS1-v1_5 | RSA 2048–8192 bits |
| `rsa-pss-sha256` / `384` / `512` | RSASSA-PSS | MGF1 over the same digest, salt length = digest length, parameters encoded in full per RFC 4055 |
| `ml-dsa-44` / `65` / `87` | ML-DSA (FIPS 204) | Pure (full-message) variant |

RSASSA-PSS signatures carry full RFC 4055 `RSASSA-PSS-params` -- hash
algorithm, MGF1 with that hash, and salt length -- and parsing is strict:
other PSS shapes are rejected. SHA-1 signatures are never generated.

Verification -- of OCSP responses by `ahu verify` and of CRLs read by the
signer -- uses the same layer and accepts ECDSA on all three curves with
SHA-256/384/512, RSA PKCS#1 v1.5 and RSASSA-PSS, and ML-DSA. It checks the
signing certificate's key type and curve against the signature algorithm
rather than assuming P-256. CMS seals are unchanged: P-256 or ML-DSA with
SHA-256.

None of these providers is a validated cryptographic module. See
[Signature Algorithms and Crypto Policy](../compliance/crypto-agility.md)
for profiles and the full table, and
[FIPS 140-3 Status](../compliance/fips.md).

## ResponderID

RFC 9919 Section 5 mandates `byKey` ResponderID, which identifies the
responder by the SHA-1 hash of the responder's public key. hoike uses
this form exclusively:

```
ResponderID ::= CHOICE {
    byKey  [2] KeyHash
}

KeyHash ::= OCTET STRING  -- SHA-1 of responder's SubjectPublicKeyInfo
```

## Post-quantum response sizing

ML-DSA signatures are substantially larger than ECDSA signatures. This
affects individual response size, bundle size, and network bandwidth:

### Per-response size

RSA signatures are as long as the modulus -- 256 bytes at 2048 bits, 512
bytes at 4096 -- so RSA responses sit between ECDSA and ML-DSA; they are not
tabulated here.

| Algorithm | Signature size | Response size (no cert) | Response size (with delegated cert) |
|-----------|---------------|-------------------------|-------------------------------------|
| ECDSA P-256 | 72 B | ~500 B | ~1.2 KB |
| ECDSA P-384 | 104 B | ~530 B | ~1.3 KB |
| ML-DSA-44 | 2,420 B | ~2.8 KB | ~5.5 KB |
| ML-DSA-65 | 3,309 B | ~3.7 KB | ~7.0 KB |
| ML-DSA-87 | 4,627 B | ~5.0 KB | ~9.5 KB |

### Bundle size at scale (10M certificates)

| Algorithm | With delegated cert | CA-direct (no cert) |
|-----------|--------------------|-----------------------|
| ECDSA P-256 | ~11.4 GB | ~4.8 GB |
| ML-DSA-44 | ~52.4 GB | ~26.7 GB |
| ML-DSA-65 | ~66.7 GB | ~35.2 GB |
| ML-DSA-87 | ~90.6 GB | ~47.7 GB |
| **ML-DSA-87** | **~160 GB** (worst case with full cert chain) | **~47.7 GB** |

### Three levers for PQ size reduction

1. **CA-direct signing.** The responder certificate in `certs` within the
   `BasicOCSPResponse` is the largest single contributor to response size.
   If the CA signs OCSP responses directly (using its own key, not a
   delegated responder), the responder certificate can be omitted entirely.
   This reduces response size by roughly 2/3 for PQ algorithms.

2. **Batching.** The signature is amortized across all entries in a batch.
   This does not reduce per-response size but reduces the signing workload
   and allows the signer to operate within HSM throughput constraints.

3. **Delta distribution.** Instead of distributing a full bundle every
   batch interval, distribute only the changes. For a stable certificate
   population, delta bundles are orders of magnitude smaller than full
   bundles. See [ahu Bundle Format](./ahu-format.md#delta-bundles).

For a detailed analysis, see [Post-Quantum Readiness](../compliance/pqc.md).
