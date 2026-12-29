---
title: "Response Production"
description: "The signer produces OCSP responses in batch, packaging them into ahu bundles. This page covers the batch model, live signing, timestamp rules, dual…"
---

The signer produces OCSP responses in batch, packaging them into ahu
bundles. This page covers the batch model, live signing, timestamp rules,
dual CertID support, status outcomes, and post-quantum sizing.

## Batch model

hoike signs responses in bulk rather than on-demand. This design has
several consequences:

- **No signing at request time on the batch path.** The edge serves
  pre-signed bytes. (The live nonce path below is the one exception.)
- **Responses are valid for a window.** Each response has a `thisUpdate`
  and `nextUpdate` defining its validity period.
- **Revocation propagation has latency.** A revoked certificate is not
  reflected in OCSP responses until the next batch run, or the off-cycle
  pass `urgent_revocation` triggers. Since 0.4.0 each node measures it:
  see [Monitoring](/operate/monitoring/#how-long-a-revocation-takes-to-arrive).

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

A signing pass runs `batch_interval` seconds after the previous one. In
0.3.2 and earlier the interval was rounded up to a multiple of the
300-second urgent poll when `urgent_revocation` was on.

### Incremental signing

By default every scheduled and on-demand pass signs a response for every
certificate. Since 0.4.0, with `incremental_signing = true` on a `[[ca]]`
(off by default), a pass keeps the responses of the generation the signer
holds and signs only the rest.

A certificate's responses are **kept** when the current generation has one
for every form the certificate is served in, each says exactly what the
source says now (good, or revoked at the same time for the same reason),
and each has at least half of a new response's validity left. Everything
else is **signed**: a status that changed, a certificate the generation
does not have, a response in the second half of its validity. A certificate
the source no longer lists is dropped. The result is an ordinary full bundle
under a new epoch, and nothing on an edge changes.

So that the work does not arrive all at once half a validity after a whole
pass, each pass also signs the oldest responses it would otherwise keep, up
to the share that renews everything once per half validity: with the
default `batch_interval` and `validity_secs`, one twelfth of the CA per
hourly pass.

What it costs and what it does not do:

- **Outage tolerance is about half the validity, not all of it.** A
  generation always has at least half of `validity_secs` ahead of it, and no
  more is promised: with the defaults edges go on answering for at least
  about 12 hours after the signer stops, where whole passes give about 24.
- `batch_interval` must be under half of `validity_secs`; the configuration
  is refused otherwise.
- The signer signs a **whole** generation when it holds none of its own to
  build on, when that one was signed by another key, responder certificate
  or algorithm, when a signer has just taken the lease, and when nothing
  would be kept.
- The source is still read in full and the whole bundle is still written:
  this saves signatures, which is HSM time, not I/O.
- Kept responses were checked against the source's current statuses, not
  re-verified one by one against the signing key.

`hoike_signer_certificates_total{ca,how}` counts certificates `signed` and
`kept`. Tested in one process with a list standing for the CA; not measured
on a large CA or an HSM.

### Delta generations for urgent revocation

Since 0.4.0, with `urgent_revocation = "delta"` on a `[[ca]]` (off by
default), a signer that sees a new revocation between scheduled passes signs
**only the newly revoked certificates**, keeps every other response of the
generation it holds, and publishes the result twice: as an ordinary sealed
full bundle at the next epoch (`<label>.ahu`), and as a delta from the
previous generation (`<label>.delta.ahu` beside it). `urgent_revocation =
true` (or `"full"`) still signs a whole generation; `false` turns the check
off.

The delta is a way to *carry* the new bundle, not something a node serves.
A node that holds the previous generation rebuilds the new bundle from the
two, byte for byte the file the signer wrote or the attempt fails, and
admits it like any other bundle. There is no second trust rule. See
[ahu Bundle Format](/evaluate/ahu-format/#deltas-that-name-their-target).

What a delta generation is not:

- Its kept responses are not re-signed, so it **expires when the generation
  it was built on does**. The next scheduled pass renews them.
- It does not drop a certificate the CRL has since released from hold. The
  next scheduled pass does.
- It is `partial` if the generation before it was.
- A delta applies only to the generation immediately before it. A node that
  holds anything else ignores it and needs the full bundle, which is always
  published alongside. A node on 0.3.2 applies no delta.

The signer falls back to a whole generation when it holds no generation of
its own to build on, when that one has under five minutes left, or when the
responder certificate or algorithm changed. Nothing here has run at scale or
across hosts.

### Parallel signing

Each response is signed on its own, so since 0.4.0 `[signer] sign_threads`
splits a pass across several threads (default 1), for scheduled, on-demand
and delta passes. The bundle does not depend on the thread count: with a
deterministic signature (ECDSA, RFC 6979) the index and data sections are
byte-identical at any count, which a test asserts. With a PKCS#11 key the
token's session pool (`session_pool_size`) bounds the useful count; that is
not measured.

One million ECDSA P-256 entries, software key, on one laptop:

| Threads | Pass | Signatures/s |
|---------|------|--------------|
| 1 | 47.2 s | 22,700 |
| 4 | 14.9 s | 85,500 |
| 8 | 10.0 s | 143,100 |

These are single runs on a 12-core laptop with other processes running, not
capacity figures for a server; nothing was run on Linux or with an HSM. On
one thread signing is about 93 % of a pass and the mirror read 2 to 3 %.
Method and limits:
[`docs/performance.md`](https://github.com/czinda/hoike/blob/main/docs/performance.md).

### Epoch management

Each batch run increments the epoch. The epoch is a monotonically
increasing integer that:

1. Uniquely identifies a generation of the working set
2. Enables anti-rollback checks at the edge
3. Links to the parent generation via `prev_manifest_digest`, when
   `signer.chain_generations = true` (0.4.0, off by default; see
   [Anti-Rollback Protection](/operate/anti-rollback/#chained-generations))

The signer must persist the current epoch across restarts. Reusing an
epoch is a fatal error. With a signer lease (`[signer.lease]`, 0.4.0) the
shared database hands out every epoch and clears every sealed bundle for
publication, to the current holder only, so one epoch has at most one
published generation.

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
2. An `authoritative-complete` scope for the CA. Since 0.4.0 the
   configuration and the manifest of the generation being served must both
   say so
3. A nonce in the request

Since 0.4.0 the generation must also be inside its validity window: outside
it the answer is `tryLater`, and a signed `unknown` never outlives the
generation's `nextUpdate`. A live `unknown` that cannot be signed is
answered `internalError`. See
[Request Path](/evaluate/request-path/#miss-signed-unknown-or-unauthorized).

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
[Operations Runbook](/operate/runbook/).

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

Since 0.4.0 one serial is one entry however it is written: `0A`, `000A`,
`0x0a` and `00:0a` are the same serial in a CRL and in `--good-serials`,
and a serial in both is signed once, as revoked. A line in `--good-serials`
that is not a serial stops `hoike sign` with the file and line number, and
nothing is written; 0.3.2 and earlier skipped it with a warning, which left
that certificate answering `unauthorized`.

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
Since 0.4.0 that includes a generation the signer downgraded to `partial`,
on every node that admits it, whatever the node's configuration says.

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

3. **Delta distribution** *(0.4.0, off by default)*. Instead of moving a
   full bundle, move only the changes. A signer writes a delta on an urgent
   pass with `urgent_revocation = "delta"`, and `hoike sign --config
   --delta-out` or `ahu delta` builds one between any two generations. The
   delta is small only if most responses are the same in both bundles,
   which takes `incremental_signing` or an urgent delta pass: two whole
   generations signed at different times share no response, and their delta
   is larger than the bundle. Not run at scale. See
   [ahu Bundle Format](/evaluate/ahu-format/#delta-bundles).

For a detailed analysis, see [Post-Quantum Readiness](/evaluate/post-quantum/).
