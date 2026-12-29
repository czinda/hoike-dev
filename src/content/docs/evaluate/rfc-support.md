---
title: "RFC Support Reference"
description: "hoike implements or profiles the following IETF standards. This page lists every requirement with its implementation status and the relevant…"
---

hoike implements or profiles the following IETF standards. This page lists
every requirement with its implementation status and the relevant
conformance checks.

## Standards matrix

| RFC | Title | Role in hoike | Status |
|-----|-------|---------------|--------|
| [RFC 6960](https://www.rfc-editor.org/rfc/rfc6960) | Online Certificate Status Protocol (OCSP) | Base protocol: request/response format, all status values, extensions | Fully implemented |
| [RFC 9919](https://www.rfc-editor.org/rfc/rfc9919) | Lightweight OCSP Profile for High Volume Environments | Primary operating profile: pre-production, unauthorized semantics, byKey ResponderID, SHA-256 CertID, HTTP caching | Fully implemented |
| [RFC 9654](https://www.rfc-editor.org/rfc/rfc9654) | OCSP Nonce Extension | Nonce length validation, rejection rules | Fully implemented |
| [RFC 5280](https://www.rfc-editor.org/rfc/rfc5280) | Internet X.509 PKI Certificate and CRL Profile | AIA `id-ad-ocsp`, responder certificate profile, `id-pkix-ocsp-nocheck` | Referenced for certificate validation |
| [RFC 5652](https://www.rfc-editor.org/rfc/rfc5652) | Cryptographic Message Syntax (CMS) | CMS `SignedData` seal on ahu bundles: ECDSA P-256; since 0.3.2 also ML-DSA (RFC 9882) and RSA, as RSASSA-PSS or PKCS#1 v1.5 | Fully implemented |
| [RFC 4533](https://www.rfc-editor.org/rfc/rfc4533) | LDAP Content Synchronization Operation | 389 DS syncrepl source for Dogtag certificate repositories | Implemented. Since 0.4.0 run against live 389 DS 2.5 and 3.1 in CI, with records the tests write in Dogtag's form; no Dogtag CA has been used. 389 DS sends an incremental refresh that RFC 4533 would read as a present phase, and 0.3.2 and earlier dropped every unchanged certificate on the second sync; see [Issuance Mirror](/evaluate/issuance-mirror/#389-ds-change-feeds) |
| [RFC 4516](https://www.rfc-editor.org/rfc/rfc4516) | LDAP: Uniform Resource Locator | Since 0.4.0 a CRL source `url` may be `ldap://` or `ldaps://` (builds with `dogtag-sync`). StartTLS is the default on `ldap://`, and a bind never goes over cleartext | Implemented; run against 389 DS only |

## RFC 6960 -- OCSP base protocol

### Request handling

| Requirement | Section | Implementation |
|-------------|---------|----------------|
| Accept GET and POST methods | 3.1 | Both methods handled by axum router |
| DER-encoded request body for POST | 3.1 | Body read and passed to strict DER parser |
| Base64+URL-encoded request for GET | A.1 | Path segment decoded (URL-decode then base64-decode) |
| Parse `OCSPRequest` structure | 4.1.1 | `x509-ocsp` crate with strict DER parsing |
| Support `CertID` with OID-identified hash | 4.1.1 | SHA-256 (primary) and SHA-1 (compatibility). Since 0.4.0 a CertID matches whether its digest `AlgorithmIdentifier` carries a NULL parameter or none, for SHA-1 and SHA-224/256/384/512; 0.3.2 and earlier matched the exact bytes only |
| Ignore signed requests in pre-signed mode | 4.1.1 | Signature field parsed but not validated |

### Response production

| Requirement | Section | Implementation |
|-------------|---------|----------------|
| Produce `OCSPResponse` with responseStatus | 4.2.1 | All six status values supported |
| `good` -- certificate is not revoked | 4.2.1 | Generated for serials in good-serials list |
| `revoked` -- certificate is revoked | 4.2.1 | Generated from CRL entries with reason and time |
| `unknown` -- signed, for a never-issued serial | 4.2.1 | Signed on demand for a nonce request on an `authoritative-complete` scope, inside the served generation's validity window |
| `unauthorized` -- responder has no information | 4.2.1 | Returned for unknown serials or CAs |
| `malformedRequest` -- request is invalid | 4.2.1 | Returned for parse failures, profile violations |
| `internalError` -- server fault | 4.2.1 | Returned for unexpected processing errors, a live signature that fails, and a forward refused before it was sent |
| `tryLater` -- temporarily unable to answer | 4.2.1 | Returned for an entry or a miss outside the generation's validity window on the live and forward paths, and when a forward's upstream is unreachable or its reply unusable |
| `BasicOCSPResponse` with `ResponseData` | 4.2.1 | Signed during batch production |
| `producedAt` timestamp | 4.2.1 | Set to batch start time |
| `thisUpdate` and `nextUpdate` per SingleResponse | 4.2.1 | Computed from batch window + jitter |
| `ResponderID` identification | 4.2.3 | `byKey` form only (per RFC 9919) |

### Extensions

| Extension | OID | Implementation |
|-----------|-----|----------------|
| Nonce | 1.3.6.1.5.5.7.48.1.2 | Validated per RFC 9654. Pre-signed: omitted. `live` mode: echoed in response. `forward`: proxied upstream. |
| `id-pkix-ocsp-nocheck` | 1.3.6.1.5.5.7.48.1.5 | Included in responder certificate profile |

## RFC 9919 -- Lightweight OCSP Profile

This is hoike's primary operating profile. All requirements are mandatory
unless noted.

| Requirement | Section | Implementation |
|-------------|---------|----------------|
| Pre-produced responses | 4 | Core design -- batch-signed into ahu bundles. Signers also support on-demand `live` nonce signing. |
| Single CertID per request | 4 | One `CertID` per request is the design: a pre-signed answer cannot cover several. `server.multi_certid = "first"` (default) answers for the first and ignores the rest; `"reject"` (0.4.0) answers `malformedRequest`. Since 0.4.0 either way the request is counted in `hoike_requests_multi_certid_total` and logged |
| SHA-256 `CertID` hash algorithm | 4 | Default; SHA-1 accepted for compatibility |
| `byKey` ResponderID (SHA-1 hash of responder public key) | 5 | Only form used |
| `unauthorized` for unknown serials | 5 | Returned when serial not in working set |
| No nonce echoing | 5 | Nonces validated but never echoed |
| `Content-Type: application/ocsp-response` | 6 | Set on all responses |
| HTTP `Cache-Control` header | 7.2 | `max-age`, `public`, `no-transform`, `must-revalidate` |
| HTTP `Last-Modified` header | 7.2 | Set to `thisUpdate` |
| HTTP `Expires` header | 7.2 | Set to `nextUpdate` |
| HTTP `ETag` header | 7.2 | Hex SHA-256 of response octets |
| HTTP 200 for all OCSP responses (including errors) | 6 | All OCSP responses returned with HTTP 200 |

## RFC 9654 -- OCSP Nonce Extension

| Requirement | Section | Implementation |
|-------------|---------|----------------|
| Nonce minimum length: 1 octet | 4 | Validated; an empty nonce is answered `malformedRequest` |
| Nonces of 16 to 32 octets must be accepted | 4 | Accepted. Nonces of 1 to 15 and 33 to 128 octets are accepted too, and the responder may omit them from the response |
| Overlong nonce | 4 | A nonce above 128 octets is answered `malformedRequest` |

## RFC 5280 -- Certificate and CRL Profile

| Requirement | Section | Implementation |
|-------------|---------|----------------|
| Authority Information Access (AIA) `id-ad-ocsp` | 4.2.2.1 | Used by clients to discover hoike endpoints |
| CRL parsing for revocation status | 5 | CRL entries consumed by signer for revoked status |
| `id-pkix-ocsp-nocheck` in responder cert | 4.2.2.1 | Delegated responder certificates include this extension |

## Client interoperability

What third-party clients report when they query hoike and verify the answer
is on its own page: [Client Interoperability](/evaluate/client-interop/). Three results
bear on the tables above: delegated responder certificates verify in every
client tested; a `certid_compat = "sha256"` bundle is answered
`unauthorized` to clients that send SHA-1 CertIDs, which is most of them by
default; and RSASSA-PSS responses are not verified by Go's or Python's OCSP
libraries.

That matrix is classical algorithms only. ML-DSA response signatures are
checked from response files: by OpenSSL 3.5 since 0.3.2, and since 0.4.0 by
Bouncy Castle 1.87, the Go standard library (Go 1.27) and Python
`cryptography` 51, at all three levels. Not NSS, GnuTLS, a Dogtag ML-DSA CA
or any client over HTTP. See
[Post-Quantum Readiness](/evaluate/post-quantum/#interoperability-testing).

## Conformance test suite

The conformance suite in `crates/hoike-server/tests/conformance.rs` has 27
checks at 0.4.0 (20 at 0.3.2), each against a running responder:

| Checks | Validates |
|--------|-----------|
| A good serial returns a successful response; a revoked one carries its reason; `nextUpdate` is present | RFC 6960 Section 4.2.1, RFC 9919 |
| `byKey` ResponderID | RFC 9919 |
| An unknown serial is answered `unauthorized` | RFC 9919 |
| Nonce lengths: 0 octets is `malformedRequest`; 1, 15, 16, 32, 33 and 128 octets are accepted; 129 is `malformedRequest` (eight checks) | RFC 9654 |
| `Content-Type` on answers and on errors | RFC 9919 |
| `Cache-Control` and `ETag` present; an error response is not cacheable | RFC 9919 |
| GET method; SHA-256 CertID | RFC 6960 Appendix A.1, RFC 9919 |
| *0.4.0:* `ETag` is the SHA-256 of the stored response; `Last-Modified` and `Expires` are the bundle's window; `Cache-Control` is exact (three checks) | RFC 9919. These hold the header values to what 0.3.2 sent, octet for octet, across the [request-path changes](/evaluate/request-path/#per-request-work) |
| *0.4.0:* a multi-CertID request is answered for the first CertID by default and routed by it; with `multi_certid = "reject"` it is `malformedRequest`; either way it is counted (four checks) | RFC 9919 single-request profile |

Other request-path behaviour has its own test files: miss resolution
(`miss_resolution.rs`), forwarding outcomes (`forward_metrics.rs`) and the
digest metric label (`request_metrics.rs`), all new in 0.4.0.

Run the conformance suite:

```sh
cargo test -p hoike-server --test conformance
```

## Non-goals

hoike intentionally does not implement:

- **OCSP stapling (RFC 6066 Section 8):** This is a TLS-server
  responsibility, not a responder behavior. hoike produces responses that
  *can be* stapled by a TLS server.
- **Signed OCSP requests:** The request signature field is parsed but never
  validated. RFC 9919 Section 4.1 explicitly states that signed requests
  are not required in the lightweight profile.
- **OCSP response signing on demand (edge mode):** Edge nodes serve only
  pre-signed responses. On-demand signing is available via `nonce_policy = "live"`
  on signer/combined nodes — see [Nonce Policies](/deploy/nonce-policies/).
