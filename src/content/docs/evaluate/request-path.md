---
title: "Request Path"
description: "This page traces an OCSP request from HTTP arrival to response delivery. Every step on this path is designed for minimal latency: no heap allocation,…"
---

This page traces an OCSP request from HTTP arrival to response delivery.
Every step on this path is designed for minimal latency: no signing, no
database queries, no decoding of the stored response. The edge serves
pre-signed bytes from bundles loaded into memory. What a request costs,
as measured, is under [Per-request work](#per-request-work).

## Overview

```mermaid
flowchart TD
    A[HTTP Request] --> B{Method?}
    B -->|GET| C[Base64-decode + URL-decode<br/>path segment]
    B -->|POST| D[Read body<br/>Content-Type: application/ocsp-request]
    C --> E[Size guard]
    D --> E
    E --> F[DER parse<br/>strict, reject non-minimal lengths]
    F --> G{Profile checks}
    G -->|violation| H[malformedRequest]
    G -->|pass| I[Nonce validation<br/>RFC 9654]
    I --> J{Route by CertID}
    J -->|no match| K[unauthorized]
    J -->|match| L[Binary search<br/>sorted index]
    L -->|hit| M[Write stored<br/>octets verbatim]
    L -->|miss| N{Authoritative complete<br/>+ nonce?}
    N -->|yes, inside the window| S[Sign fresh unknown<br/>(live) or forward<br/>to signer]
    N -->|yes, outside the window| T[tryLater]
    N -->|no| K[unauthorized]
    M --> P[HTTP headers<br/>per RFC 9919]
    K --> P
    S --> P
    T --> P
```

## HTTP method handling

hoike accepts OCSP requests via both GET and POST, as required by RFC 6960
Section 3 and profiled by RFC 9919 Section 6.

### GET requests

The OCSP request is DER-encoded, then base64-encoded, then URL-encoded in
the path segment:

```
GET /AhwwGjAYMBYwFDASBBB...base64...= HTTP/1.1
```

hoike:

1. Extracts the path segment after the base path
2. URL-decodes the segment
3. Base64-decodes (standard alphabet, with padding) to obtain the DER bytes

### POST requests

The OCSP request is sent as the raw body:

```
POST / HTTP/1.1
Content-Type: application/ocsp-request

<DER bytes>
```

hoike reads the body up to the size limit. The `Content-Type` header must
be `application/ocsp-request`.

## Size guard

Before parsing, hoike enforces a maximum request size (`server.max_request`,
default 8192 bytes). OCSP requests are small -- a single-certificate request
is typically 80-120 bytes. A request exceeding the limit is rejected with
`malformedRequest`.

## DER parsing

hoike uses strict DER parsing via the RustCrypto `der` crate:

- **Non-minimal length encodings are rejected.** DER requires that length
  octets use the smallest possible encoding. A length of 127 encoded in
  long form (0x81 0x7F instead of 0x7F) is rejected.
- **Trailing bytes are rejected.** The DER parser must consume the entire
  input.
- **Tag mismatches are rejected.** The parser validates every ASN.1 tag
  against the expected schema.

This strict parsing is a security boundary: it prevents malformed requests
from reaching the routing or lookup logic.

### Parsed structure

The parsed `OCSPRequest` yields:

```
OCSPRequest ::= SEQUENCE {
    tbsRequest      TBSRequest,
    optionalSignature  [0] EXPLICIT Signature OPTIONAL
}

TBSRequest ::= SEQUENCE {
    version         [0] EXPLICIT Version DEFAULT v1,
    requestorName   [1] EXPLICIT GeneralName OPTIONAL,
    requestList     SEQUENCE OF Request,
    requestExtensions [2] EXPLICIT Extensions OPTIONAL
}

Request ::= SEQUENCE {
    reqCert         CertID,
    singleRequestExtensions [0] EXPLICIT Extensions OPTIONAL
}

CertID ::= SEQUENCE {
    hashAlgorithm   AlgorithmIdentifier,
    issuerNameHash  OCTET STRING,
    issuerKeyHash   OCTET STRING,
    serialNumber    CertificateSerialNumber
}
```

## Profile checks

hoike validates the request against the RFC 9919 Lightweight OCSP Profile:

| Check | Rule | Failure |
|-------|------|---------|
| Version | Must be v1 (default) | malformedRequest |
| Request count | One CertID per request is the RFC 9919 profile and the design: a pre-signed answer cannot cover several. See [More than one CertID](#more-than-one-certid) | Answered for the first CertID, or malformedRequest with `server.multi_certid = "reject"` |
| Hash algorithm | SHA-256 preferred; SHA-1 accepted for compatibility | malformedRequest if unsupported |
| Signed request | Signature on request is ignored (RFC 9919 Section 4.1) | N/A |

### More than one CertID

`server.multi_certid` decides what happens to a request with more than one
`CertID`:

| Value | Behavior |
|-------|----------|
| `"first"` (default) | Answer for the first `CertID` and ignore the rest. This is what 0.3.2 and earlier do. |
| `"reject"` | Answer `malformedRequest`, including for requests that `nonce_policy = "forward"` would otherwise send upstream. |

Either way the request is counted in
`hoike_requests_multi_certid_total{ca,handling}` and logged at most once
every ten seconds. Before 0.4.0 nothing recorded that a client did this.

## Nonce validation

If the request contains a nonce extension, hoike first validates its length
per RFC 9654, regardless of policy:

| Nonce length | Behavior |
|--------------|----------|
| 0 octets | `malformedRequest` -- a nonce extension with an empty value is invalid |
| 1 -- 15 octets | Responder MAY omit the nonce from the response |
| 16 -- 32 octets | Responder MUST accept and reflect the nonce |
| 33 -- 128 octets | Responder MAY omit the nonce from the response |
| > 128 octets | `malformedRequest` |

How a valid nonce is then handled is a per-CA policy (`nonce_policy` in the
`[[ca]]` section):

| Policy | Behavior |
|--------|----------|
| `ignore` (default) | Serve the pre-signed response without a nonce; any nonce in the request is ignored. The only policy compatible with pure bundle serving, since pre-signed responses were signed before the request arrived |
| `forward` | The edge forwards nonce-bearing requests to the CA's `forward_to` signer, which signs a fresh response containing the nonce. No-entry requests are also forwarded when the scope is authoritative-complete, so the signer can produce a signed unknown (see below). Requests without a nonce are served from the local bundle |
| `live` | The signer or combined node signs a fresh response containing the nonce for every request. Works with ECDSA file keys and PKCS#11 HSM signing keys; not valid on keyless edges |

See [Nonce Policies](/deploy/nonce-policies/) for the operational
trade-offs between the three.

## CertID routing

The `CertID` from the parsed request is used to route to the appropriate
CA context. Routing uses the **issuerKeyHash** as the primary key, with
**hashAlgorithm** and **issuerNameHash** as validation:

```mermaid
flowchart LR
    CertID --> IKH[issuerKeyHash]
    IKH --> Multimap[IKH multimap]
    Multimap -->|match| CaCtx[CaContext]
    Multimap -->|no match| Unauth[unauthorized]
    CaCtx --> Validate{issuerNameHash<br/>matches?}
    Validate -->|yes| Lookup
    Validate -->|no| Unauth
```

The issuerKeyHash multimap allows a single hoike instance to serve
responses for multiple CAs. Each CA's loaded bundle is associated with
the SHA-256 (and optionally SHA-1) hash of the issuer's Subject Public Key
Info.

## Index lookup

Once a CaContext is selected, hoike looks up the specific certificate in
the ahu bundle's sorted index.

### Entry key computation

The entry key is the SHA-256 hash of the DER-encoded CertID:

```
entry_key = SHA-256(DER(CertID))
```

This hashing step normalizes all CertID variants (SHA-1 vs SHA-256 hash
algorithm) into a uniform 32-byte key.

### With or without the NULL parameter

The key is taken over the CertID bytes, so it depends on how the digest
`AlgorithmIdentifier` is encoded: with an explicit NULL parameter, which is
what hoike signers write, or with the parameter absent. Both name the same
certificate and clients send either. hoike looks up the key of the request's
own bytes first; only when that misses does it compute the key of the other
encoding and look once more. Both forms find the same entry, pre-signed and
live, over GET and POST, for SHA-1 and SHA-224/256/384/512. Other digests,
and parameters that are neither absent nor NULL, match nothing. Bundles do
not change: stored keys and signed bytes are as before.

0.3.2 and earlier match the exact bytes only, so a CertID without the
parameter missed an entry stored with a NULL, and the reverse; on an
authoritative live scope the client was then told `unknown` for a
certificate the bundle held
([#60](https://github.com/czinda/hoike/issues/60)). Agreement with
Synta-encoded requests is not tested.

### Binary search

The index is a sorted array of 48-byte records in the loaded bundle.
hoike performs a standard binary search:

```
Index region (in memory):
+--------+--------+--------+--------+--------+
| rec[0] | rec[1] | rec[2] | ...    | rec[N] |
+--------+--------+--------+--------+--------+
   48 B      48 B     48 B             48 B

Each record:
  [entry_key: 32 B] [offset: 8 B] [length: 4 B] [flags: 2 B] [discriminator: 2 B]
```

Records are sorted by `(entry_key, discriminator)`, so in a dual-algorithm
bundle the ECDSA and ML-DSA variants of the same certificate sit adjacent
and one search finds both. For a bundle with N entries, lookup requires at
most ceil(log2(N)) comparisons:

| Entries | Max comparisons |
|---------|-----------------|
| 1,000 | 10 |
| 100,000 | 17 |
| 1,000,000 | 20 |
| 10,000,000 | 24 |

### Hit: verbatim byte serving

On a hit, the index record yields an offset and length into the data
region. hoike writes those bytes directly to the HTTP response body:

```rust
// Conceptual hot path
let data_slice = &bundle_data[data_start + offset .. data_start + offset + length];
response_body.write_all(data_slice);
```

No deserialization, no re-encoding, no signing. The bytes in the data
region are a complete, valid `OCSPResponse` DER encoding.

### Miss: signed unknown or unauthorized

If the entry key is not found in the index, the answer follows **the
generation being served**. The entry search and the scope come from one
snapshot of the loaded bundles, and a scope is `authoritative-complete` only
when the configuration and the admitted manifest both say so.

- **Authoritative-complete scope, nonce present, inside the generation's
  validity window**: The bundle asserts that it contains responses for every
  certificate issued by this CA, so a serial with no stored entry is
  provably never-issued. A signer or combined node signs a fresh RFC 6960
  `certStatus: unknown` response on demand (the signed-unknown path). A
  keyless edge with `nonce_policy = "forward"` forwards the request to the
  scope's `forward_to` signer, which synthesizes the signed unknown. A
  signed `unknown` never outlives the generation's `nextUpdate`.
- **Authoritative-complete scope, nonce present, outside the window**:
  `tryLater`, as a stored entry already was. Nothing is signed or forwarded
  for an expired generation.
- **Authoritative-complete scope, no nonce**: The unsigned `unauthorized`
  error (RFC 9919 Section 3.2.3). A pre-signed bundle cannot carry a nonce,
  so the provably never-issued answer degrades to the unsigned error.
- **Partial scope**: The bundle is a working set, not the full issuance. An
  out-of-scope CertID is answered with the unsigned `unauthorized` error --
  the edge never fabricates a `good` for a serial it cannot see. This
  includes a generation the signer downgraded to `partial`: it is answered
  `unauthorized` on every node that admits it, across reloads and restarts,
  until a complete one replaces it.

A live `unknown` that cannot be signed is answered `internalError`, not
`unauthorized`.

> **Upgrading from 0.3.2.** In 0.3.2 and earlier "authoritative-complete"
> was read from the configuration alone, in a second look at the loaded
> bundles, with no validity window. A node serving a generation the signer
> had downgraded to `partial`, or one that had expired, could still sign, or
> an edge could still forward for, a fresh `unknown`
> ([#59](https://github.com/czinda/hoike/issues/59);
> [Release Notes](/project/release-notes/#040--2026-12-28)).

### Forwarding outcomes

A node with `nonce_policy = "forward"` that forwards a request, whether for
a stored entry or for a miss on an authoritative-complete scope, sends the
client one of three things, and `hoike_requests_total{status}` records
which:

| What happened | Client is sent | `status` |
|---------------|----------------|----------|
| The upstream answered | The upstream's answer, relayed | `forwarded` |
| Upstream unreachable, a non-2xx reply, the wrong media type or an oversized body | `tryLater` | `tryLater` |
| The forward was refused before it was sent (a cleartext `forward_to` without the insecure override) | `internalError` | `internalError` |

`hoike_nonce_requests_total{outcome="forwarded"}` counts forward attempts,
whatever came back, including the forward of a miss. 0.3.2 and earlier
recorded all three rows as `status="forwarded"`, so an upstream outage
looked like successful forwarding
([#63](https://github.com/czinda/hoike/issues/63)); see
[Monitoring](/operate/monitoring/#label-changes-in-040).

## HTTP response headers

hoike sets response headers per RFC 9919 Section 6 and Section 7.2:

```http
HTTP/1.1 200 OK
Content-Type: application/ocsp-response
Last-Modified: Thu, 01 Jan 2026 00:00:00 GMT
Expires: Fri, 02 Jan 2026 00:00:00 GMT
ETag: "a1b2c3d4..."
Cache-Control: max-age=86400, public, no-transform, must-revalidate
Content-Length: 503
```

| Header | Source | RFC |
|--------|--------|-----|
| `Content-Type` | Always `application/ocsp-response` | RFC 6960 Section 3 |
| `Last-Modified` | `thisUpdate` from the OCSP response | RFC 9919 Section 7.2 |
| `Expires` | `nextUpdate` from the OCSP response | RFC 9919 Section 7.2 |
| `ETag` | Hex SHA-256 of the response octets | RFC 9919 Section 7.2 |
| `Cache-Control` | `max-age` derived from nextUpdate minus now | RFC 9919 Section 7.2 |

The `ETag` is quoted and computed over the raw response bytes. This allows
HTTP caches and CDNs to cache OCSP responses efficiently, reducing load on
hoike edge nodes.

## Per-request work

0.4.0 does less for each request it answers from a bundle
([#31](https://github.com/czinda/hoike/issues/31)). What it sends is
unchanged, octet for octet: header values and bodies are the same. For a
stored response a node no longer:

- decodes the response to label the request counter. What each record
  states is found the first time the record is served and kept for the
  generation;
- formats `ETag`, `Cache-Control`, `Last-Modified` and `Expires` with
  allocations of their own. The two dates are rendered when the bundle goes
  into service;
- copies the response twice. It copies it once;
- hashes a response for every request, for bundles whose responses average
  1,024 octets or more (ML-DSA). There the digest is kept with the record.
  A P-256 response is still hashed for every request, by decision.

The kept state is one octet for each index record of a bundle, and 32 more
where responses are large.

Measured in process, with no socket, on one thread, with metrics on. Each
figure is the responder's own work for a POST, the harness subtracted:

| Bundle | 0.3.2 | 0.4.0 |
|--------|-------|-------|
| ECDSA P-256, 10⁶ entries | 4.6 µs, 62 allocations | 2.0 µs, 18 allocations |
| ML-DSA-87, 10⁵ entries | 6.6 µs, 62 allocations | 2.0 µs, 18 allocations |

Over a loopback socket, on the P-256 bundle, closed loop: 29,500 → 34,600
requests a second on one connection and 182,600 → 227,700 on sixteen.

A request for a serial the bundle does not hold now costs more than a hit,
about 2.3 µs and 28 allocations, because of the second lookup under the
other NULL-parameter encoding and the scope's parameter check. A bundle
built from a CRL alone holds only the revoked certificates, so there most
requests are misses.

**Limits of these figures**, as
[`docs/performance.md`](https://github.com/czinda/hoike/blob/main/docs/performance.md)
states them:

- One laptop (a 12-core Apple M3 Pro, macOS), with the driver and the
  responder sharing its cores. These are not capacity figures for a server.
- Nothing was run on Linux, where the allocator, the scheduler and the
  network stack are different. The allocation counts are the figure that
  carries over; the multi-thread times are a lower bound.
- The request-path figures are the median of three runs; the other figures
  on that page are single runs.
- HTTP/1.1 over plain TCP, loopback only. No TLS, no HTTP/2, no load
  balancer.
- Software keys and a synthetic population. No PKCS#11, no HSM, no RSA.
- Not measured: reload pause, cold page cache, 10⁷ entries, live nonce
  signing, a soak.

The sizing anchors in the runbook's [Capacity](/operate/runbook/capacity/)
section stand until those limits are closed.

## Error responses

| Condition | OCSP response status | HTTP status |
|-----------|----------------------|-------------|
| Unparseable request | `malformedRequest` (1) | 200 |
| Out-of-scope CertID (no matching CA) | `unauthorized` (6) | 200 |
| No entry, partial scope or no nonce | `unauthorized` (6) | 200 |
| No entry, authoritative-complete + nonce | Signed response, `certStatus: unknown` | 200 |
| No entry, authoritative-complete + nonce, generation outside its window | `tryLater` (3) | 200 |
| Forward failed: upstream unreachable or its reply unusable | `tryLater` (3) | 200 |
| More than one CertID, with `server.multi_certid = "reject"` | `malformedRequest` (1) | 200 |
| Request too large | `malformedRequest` (1) | 200 |
| Server error, including a live signature that failed and a forward refused locally | `internalError` (2) | 200 |

Per RFC 6960, OCSP error responses are returned with HTTP 200 and
`Content-Type: application/ocsp-response`. The OCSP response status byte
within the body conveys the error.
