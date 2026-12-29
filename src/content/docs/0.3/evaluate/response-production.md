---
title: Response Production
description: The signer produces OCSP responses in batch, packaging them into
  ahu bundles. This page covers the batch model, live signing, timestamp rules,
  dual…
slug: 0.3/evaluate/response-production
---

The signer produces OCSP responses in batch, packaging them into ahu
bundles. This page covers the batch model, live signing, timestamp rules,
dual CertID support, status outcomes, and post-quantum sizing.

## Batch model

hoike signs responses in bulk rather than on-demand. This design has
several consequences:

* **No signing at request time on the batch path.** The edge serves
  pre-signed bytes. (The live nonce path below is the one exception.)
* **Responses are valid for a window.** Each response has a `thisUpdate`
  and `nextUpdate` defining its validity period.
* **Revocation propagation has latency.** A revoked certificate is not
  reflected in OCSP responses until the next batch run.

### Batch parameters

| Parameter | Default | Description |
|-----------|---------|-------------|
| `batch_interval` | 3600 (1 hour) | How often the signer produces a new generation |
| `validity_secs` | 86400 (24 hours) | The base `nextUpdate - thisUpdate` window |
| `jitter_secs` | 7200 (2 hours) | Upper bound of the per-certificate offset added to `nextUpdate` |

The jitter is deterministic: it is derived from a SHA-256 of the
certificate serial, so the same certificate gets the same offset in every
generation. It is added to `nextUpdate` only, so it can lengthen a
response's window and never shorten it. This prevents a mass-expiry event
where every response in a bundle expires at the same instant. No response
outlives its source: every `nextUpdate` is capped at the revocation
source's own `nextUpdate`.

```mermaid
gantt
    title Response validity windows (batch_interval = 1h, validity = 24h)
    dateFormat HH:mm
    axisFormat %H:%M

    section Batch 1
    Response A (jitter +0m)     :active, 00:00, 24h
    Response B (jitter +15m)    :active, 00:15, 24h
    Response C (jitter +42m)    :active, 00:42, 24h

    section Batch 2
    Response A (jitter +0m)     :active, 01:00, 24h
    Response B (jitter +15m)    :active, 01:15, 24h
    Response C (jitter +42m)    :active, 01:42, 24h
```

### Epoch management

Each batch run increments the epoch. The epoch is a monotonically
increasing integer that:

1. Uniquely identifies a generation of the working set
2. Enables anti-rollback checks at the edge
3. Links to the parent generation via `prev_manifest_digest`

The signer must persist the current epoch across restarts. Reusing an
epoch is a fatal error.

### Live signing and the signed unknown

Nonce-bearing requests are the one case where a response cannot be
pre-signed: the nonce did not exist when the batch ran. Under
`nonce_policy = "live"`, a signer or combined node builds a fresh
`SingleResponse` carrying the client's nonce and signs it at request time,
using the status extracted from the stored pre-signed response for that
serial. Live signing works with ECDSA file keys and PKCS#11 HSM signing
keys. Edges cannot sign; with `nonce_policy = "forward"` they relay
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
thisUpdate = source.thisUpdate
nextUpdate = min(source.thisUpdate + validity_secs + jitter(serial),
                 source.nextUpdate)
producedAt = generation_time
```

`source.thisUpdate` is the snapshot instant of the revocation source, not
the time of signing:

| Source | `source.thisUpdate` | `source.nextUpdate` |
|---|---|---|
| CRL | The CRL's own `thisUpdate` | The CRL's own `nextUpdate` |
| Directory (`dogtag-sync`) | When the signer read the mirror -- effectively the generation time | 24 hours after that |

So with a CRL source, signing the same CRL again produces a new epoch and a
new `producedAt` but the same validity window; only a newer CRL moves it. If
the CRL is already older than `validity_secs`, the signer refuses to produce
(`generated response would already be expired`). With a directory source,
`validity_secs` above 86400 has no effect, and at the default 86400 the
24-hour cap removes the jitter.

Every entry in a generation shares one `thisUpdate`; only `nextUpdate`
varies. The bundle manifest records the envelope -- `this_update_min`,
`next_update_min` and `next_update_max` -- and `ahu inspect` prints it,
so `next_update_max - next_update_min` equals `jitter_secs` unless the
source cap bites. The operational consequence (how long a signer may be
down before responses expire) is worked through in the
[Operations Runbook](/0.3/operate/runbook/).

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

3. **Delta distribution** *(format-level; not produced by hoike today)*.
   Instead of distributing a full bundle every batch interval, distribute
   only the changes. The ahu format defines deltas and `ahu apply`
   materializes them, but no hoike signer path generates one: every
   generation is a full bundle. See
   [ahu Bundle Format](/0.3/evaluate/ahu-format/#delta-bundles) and
   [Delivery Status](/0.3/project/delivery-status/).

For a detailed analysis, see [Post-Quantum Readiness](/0.3/evaluate/post-quantum/).
