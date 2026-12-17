# Nonce Policies

OCSP nonces allow a client to bind a response to a specific request, preventing replay attacks. hoike supports three nonce policies that trade off between throughput and replay protection. The policy is configured per CA in the `[[ca]]` section.

## The Three Policies

### `ignore` (default)

```toml
[[ca]]
nonce_policy = "ignore"
```

Pre-signed responses contain no nonce. Any nonce in the request is silently ignored — the response is served from the ahu bundle as-is.

This is the default and the best choice for most deployments. Pre-signed responses from ahu bundles cannot include nonces (they were signed before the request arrived), so `ignore` is the only policy compatible with pure bundle serving. It delivers the highest throughput: every request is a simple index lookup with no cryptographic operations at serving time.

RFC 6960 makes nonces optional, and most OCSP clients (including browsers) do not send them.

### `forward`

```toml
[[ca]]
nonce_policy = "forward"
forward_to   = "https://signer.pki.example:2560"
```

The edge proxies nonce-bearing requests to the signer for live signing. The signer produces a fresh response that includes the client's nonce, and the edge relays it back.

Requests **without** a nonce are still served from the local bundle — only nonce-bearing requests are forwarded. This gives you the throughput of pre-signed responses for the common case while satisfying clients that require nonce echo.

No-entry serials are handled by completeness:

- **`completeness = "authoritative-complete"`** — the scope provably covers every certificate the CA issued, so a serial with no stored entry was never issued. The edge forwards the no-entry request to the scope's `forward_to` signer, which synthesizes a signed RFC 6960 `certStatus: unknown` response for it.
- **`completeness = "partial"`** — the edge cannot prove a serial with no entry was never issued, so the request is answered locally with the unsigned `unauthorized` error.

The `forward_to` URL is **required** when `nonce_policy = "forward"`. It must point to a signer (or combined-mode node) that has the signing keys for this CA.

### `live`

```toml
[[ca]]
nonce_policy = "live"
```

Every request is signed fresh, including the client's nonce in the response. This provides the strongest replay protection but the lowest throughput — every request requires a signing operation.

Since 0.3.1, `live` works with **every `sig_alg`** — ECDSA P-256, P-384 and P-521, RSA PKCS#1 v1.5, RSASSA-PSS, and ML-DSA — on either key backend, using the same provider path, mechanisms, and [`[crypto]` policy](configuration.md#crypto) as batch signing (earlier releases supported ECDSA P-256 only):

- **File key** — `[ca.signing_key] type = "file"` with a PKCS#8 key whose type matches `sig_alg`.
- **PKCS#11 HSM key** — `[ca.signing_key] type = "pkcs11"`. The key's public half is bound by an on-token self-test signature, and the live key must be the one `responder_cert` (or, for CA-direct signing, the configured issuer key) certifies; the private key never leaves the module. See [Signer Mode](signer.md#pkcs11--hsm-support).

The **demo key stays ECDSA P-256 only** for live signing: `nonce_policy = "live"` with an ML-DSA `sig_alg` and `signing_key.type = "demo"` is a startup error, and the P-384, P-521 and RSA algorithms refuse a demo key outright.

Live requests for one CA are **signed one at a time** — they are serialized behind a per-CA lock — so the signing latency of the key bounds that CA's nonce throughput. With an HSM, that means one token round trip per nonce-bearing request, and the PKCS#11 session pool is not exercised concurrently on this path.

**`live` is only valid on signer or combined mode.** Configuring `nonce_policy = "live"` on an edge node is a **startup error**, because edge nodes have no signing keys.

## Choosing a Policy

| Policy | Throughput | Replay protection | Key required on serving node | Network to signer |
|---|---|---|---|---|
| `ignore` | Highest | None (relies on short validity) | No | No |
| `forward` | High (degrades for nonce requests) | For nonce-bearing requests | No | Yes |
| `live` | Lowest | Full | Yes | N/A (is the signer) |

**Use `ignore`** unless you have a specific compliance requirement for nonce echo. Short response validity windows (e.g., 24 hours with 1-hour batch intervals) limit the replay window without nonces.

**Use `forward`** when a compliance framework mandates nonce support but you want to keep edge nodes keyless. The signer must be reachable from every edge that uses `forward`.

**Use `live`** only for small-scale deployments or when compliance requires every response to include a nonce. Since `live` requires signing keys on the serving node, it eliminates the security benefit of the signer/edge split.

## RFC 9654 Nonce Length Validation

Regardless of nonce policy, hoike validates nonce length per RFC 9654 before processing:

| Nonce length | Behavior |
|---|---|
| 0 octets | `malformedRequest` — a nonce extension with empty value is invalid |
| 1 – 15 octets | MAY omit nonce from response |
| 16 – 32 octets | MUST be accepted |
| 33 – 128 octets | MAY omit nonce from response |
| > 128 octets | `malformedRequest` |

Nonces in the 16–32 octet range are the "MUST accept" window defined by RFC 9654. Nonces outside this range but within 1–128 octets are valid requests, but the responder is permitted to omit the nonce from the response.

## Startup Validation

hoike validates nonce policy configuration at startup and refuses to start on invalid combinations:

| Condition | Result |
|---|---|
| `nonce_policy = "live"` on `mode = "edge"` | **Startup error** — edges have no signing keys |
| `nonce_policy = "forward"` without `forward_to` | **Startup error** — no signer URL to proxy to |
| `nonce_policy = "forward"` on `mode = "signer"` | **Warning** — a signer forwarding to itself is valid but unusual |

## Performance Implications

The nonce policy directly affects the serving path:

- **`ignore`**: O(1) hash lookup + O(log n) binary search in the bundle index. No cryptography at serving time.
- **`forward`**: Same as `ignore` for non-nonce requests. Nonce-bearing requests add a network round-trip to the signer plus a signing operation. Latency depends on signer proximity and signing algorithm.
- **`live`**: The signer looks up the CertID status from its loaded bundle (pre-signed response exists → status is known), then builds a fresh `SingleResponse` with that status and the client's nonce in `responseExtensions`, and signs it. This avoids a round-trip to the CA — the signer already has the data. Throughput is bounded by the signing rate of the configured algorithm and key backend, one signature at a time per CA (software ECDSA P-256: fast; RSA and ML-DSA: slower; any HSM: the token's per-signature latency).
