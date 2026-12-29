---
title: Client Interoperability
description: What third-party OCSP clients report when they query a running
  hoike and verify the answer themselves. Since 0.3.2 the repository's…
slug: 0.3/evaluate/client-interop
---

What third-party OCSP clients report when they query a running hoike and
verify the answer themselves. Since 0.3.2 the repository's
`tests/interop/run.sh` produces this matrix, and a CI job runs it on every
push with every client required. It fails on any result that differs from
the recorded one.

The full per-client tables are in the repository:
[`docs/interop-matrix.md`](https://github.com/czinda/hoike/blob/main/docs/interop-matrix.md).
This page is the operator's summary. Recorded 2026-12-17 on Ubuntu 24.04
(x86-64).

## What an operator should take from it

1. **Keep `certid_compat = "dual"`** unless every relying party is known to
   send SHA-256 CertIDs. OpenSSL, NSS, Go and Java build SHA-1 CertIDs
   unless told otherwise, and NSS and Java cannot be told. Against a
   SHA-256-only bundle they are answered `unauthorized` for every
   certificate. The `cnsa-1.0` and `cnsa-2.0` policy profiles refuse SHA-1
   CertIDs, so a deployment on one of them needs clients configured for
   SHA-256.
2. **Prefer `rsa-pkcs1-sha256` or ECDSA over `rsa-pss-*`** for a mixed
   client population. Go's `golang.org/x/crypto/ocsp` and Python
   `cryptography` do not implement RSASSA-PSS for OCSP signatures.
3. **Python code should iterate `responses`.** The default `dual` answer
   carries two `SingleResponse`s, one per CertID hash, which RFC 6960
   permits. Python `cryptography`'s single-response properties
   (`certificate_status`, `serial_number` and the rest) raise `ValueError`
   on it.

`hoike check` does not warn about any of these yet
([czinda/hoike#56](https://github.com/czinda/hoike/issues/56)).

## Clients

| Client | Version |
|---|---|
| OpenSSL (`openssl ocsp`) | 3.0.13 |
| NSS (`ocspclnt`) | 3.98 |
| Go | 1.26.0, `golang.org/x/crypto` v0.62.0 |
| Java (`PKIXRevocationChecker`) | 21 |
| Python `cryptography` | 50.0.1 |

OpenSSL and Go are run with SHA-1 and SHA-256 CertIDs, over POST and GET;
OpenSSL and Java also with a nonce.

## Results

Each cell is what the client concluded for a good certificate, a revoked
certificate, and one the responder was never told about. ✓ means every
variant of that client reported the expected status.

| Server configuration | OpenSSL | NSS | Go | Java | Python |
|---|---|---|---|---|---|
| ECDSA, CA-signed | ✓ | ✓ | ✓ | ✓ | ✓ ¹ |
| ECDSA, SHA-256 CertIDs only | ✓ ² | ✗ ³ | ✓ ² | ✗ ³ | ✓ |
| RSA PKCS#1 v1.5, CA-signed | ✓ | ✓ | ✓ | ✓ | ✓ ¹ |
| RSASSA-PSS, CA-signed | ✓ | ✓ | ✗ ⁴ | ✓ | ✗ ⁴ |
| ECDSA, delegated | ✓ | ✓ | ✓ | ✓ | ✓ ¹ |
| RSA, delegated | ✓ | ✓ | ✓ | ✓ | ✓ ¹ |
| ECDSA, delegated, live nonce ⁵ | ✓ | ✓ | ✓ | ✓ | ✓ ¹ |

1. When the code iterates `responses`. The single-response properties raise
   on the two-entry answer.
2. Only when the client is asked for a SHA-256 CertID (`openssl ocsp
   -sha256`; `RequestOptions.Hash` in Go). By default it sends SHA-1 and is
   answered `unauthorized`.
3. Answered `unauthorized`: the client sends a SHA-1 CertID and cannot be
   told otherwise.
4. The client library cannot verify the signature.
5. A server configured for live signing. Only two of the answers behind
   this row were signed on demand; see
   [What the live-nonce row measures](#what-the-live-nonce-row-measures).

"CA-signed" answers are signed by the CA key and served by a keyless edge;
"delegated" answers are signed by a combined node with a responder
certificate. "SHA-256 CertIDs only" is a `certid_compat = "sha256"` bundle;
every other row uses the default `dual`.

In the delegated rows the expected answer for the good certificate is
`unauthorized`: those scenarios read a CRL, which lists revocations only, so
the delegated chain is proven by the revoked certificate.

## What the live-nonce row measures

An earlier version of this page said delegated chains verified "with EC and
RSA keys, on the pre-signed and the live-nonce paths". That overstated the
live path ([czinda/hoike#66](https://github.com/czinda/hoike/issues/66)).

A node with `nonce_policy = "live"` signs on demand only when a request
carries a nonce and names a certificate its bundle holds. In the live
scenario that is two requests out of 36:

| Requests | Count | How they were answered |
|---|---|---|
| Revoked certificate, client sends a nonce (OpenSSL and Java) | 2 | **Signed on demand**, nonce echoed, verified by the client |
| Revoked certificate, no nonce | 10 | The pre-signed answer, as in the "ECDSA, delegated" row |
| Good or absent certificate | 24 | Unsigned `unauthorized`: the CRL-fed bundle holds neither |

So the live evidence is this: OpenSSL 3.0 and Java 21 each verified a
`revoked` response that hoike signed on demand with an ECDSA P-256 key under
a delegated responder certificate, over HTTP POST. On `main` the test run
counts the on-demand signatures and fails unless there is one per
nonce-sending client.

Not measured against a running server: live signing with RSA or any key
other than ECDSA P-256, live signing with the CA key, a live `good` or a
live `unknown` answer, and a nonce from NSS, Go or Python.
`nonce_policy = "forward"` is not in the matrix. Separately, hoike's own
tests sign live responses with every supported algorithm and have OpenSSL
verify the signature from a file; that shows the bytes are valid, not how a
client behaves.

## Findings

1. **Delegated responder certificates verify everywhere tested.** OpenSSL,
   NSS, Go, Java and Python accept a pre-signed response signed by a
   responder certificate carrying `id-kp-OCSPSigning` and
   `id-pkix-ocsp-nocheck`, with an EC key and with an RSA key. On the live
   path, OpenSSL and Java accept one signed on demand with the EC key.
2. **`certid_compat = "sha256"` cuts off most clients**, as above.
3. **The `dual` default trips one Python API**, as above. OpenSSL, NSS, Go
   and Java pick the matching `SingleResponse`.
4. **RSASSA-PSS responses are not portable**, as above. OpenSSL, NSS and
   Java verify them.
5. **A missing nonce is tolerated.** OpenSSL (`-nonce`) and Java
   (`jdk.security.certpath.ocspNonce=true`) accept a pre-signed answer that
   does not echo their nonce.
6. **`unauthorized` for an unknown serial is understood by all five** as "no
   answer", never as `good`.

## Not covered

None of the following is tested, so none is qualified:

* Windows CryptoAPI and Schannel, the macOS Security framework, .NET,
  GnuTLS and Firefox.
* OCSP stapling through nginx, Apache or HAProxy.
* `certmonger` and RHCS as clients.
* P-384, P-521 and ML-DSA response signatures. ML-DSA is checked against
  OpenSSL 3.5 separately; see
  [Post-Quantum Readiness](/0.3/evaluate/post-quantum/#interoperability-testing).
* Clock skew and answers close to expiry, batched bundles, and a caching
  proxy in the path.
* A `good` answer under a delegated responder certificate.
* Most of the live-signing path; see
  [What the live-nonce row measures](#what-the-live-nonce-row-measures).

Tracked in [czinda/hoike#28](https://github.com/czinda/hoike/issues/28).

## Running it

```sh
cargo build --release --bin hoike
tests/interop/run.sh
```

A client that is not installed is skipped with a note;
`HOIKE_REQUIRE_INTEROP=1` turns a skip into a failure.
`HOIKE_INTEROP_CLIENTS` selects families (`openssl nss go java python`).
Every run builds a fresh PKI, so nothing in it expires.
