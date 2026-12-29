---
title: "Nonce Policies"
description: "OCSP nonces allow a client to bind a response to a specific request, preventing replay attacks. hoike supports three nonce policies that trade off…"
---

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

A miss is answered from the generation the node is serving, not from the
configuration alone. A scope is `authoritative-complete` only when the
configuration **and** the admitted bundle's manifest both say so, and the same
applies to `nonce_policy = "live"`:

| Scope of the serving generation | Request | Answer |
|---|---|---|
| `partial`, or a generation the signer downgraded to `partial` | any | unsigned `unauthorized`, with no signing and no forwarding |
| `authoritative-complete` | no nonce | unsigned `unauthorized` |
| `authoritative-complete`, inside its window | nonce, `live` on a node with the key | signed `unknown`, nonce echoed |
| `authoritative-complete`, inside its window | nonce, `forward` | forwarded to `forward_to` |
| `authoritative-complete`, before `thisUpdate` or at or after `nextUpdate` | nonce | unsigned `tryLater` |

A signed `unknown` never outlives the generation's `nextUpdate`. A live
`unknown` that cannot be signed is answered `internalError`, not
`unauthorized`. A downgraded generation stays partial on every node that
admits it, across reloads and restarts, until a complete one replaces it.

> **0.3.2 and earlier followed the configured value only.** A node whose CA
> was configured `authoritative-complete` forwarded for, or signed, a fresh
> `unknown` even when the generation it was serving had been downgraded to
> `partial` by the signer, or had expired
> ([#59](https://github.com/czinda/hoike/issues/59)). See
> [Release Notes](/project/release-notes/#040--2026-12-28) and the
> [runbook](/operate/runbook/steady-state/#steady-state).

The `forward_to` URL is **required** when `nonce_policy = "forward"`. It must point to a signer (or combined-mode node) that has the signing keys for this CA.

When the edge answers in the upstream's place — the upstream is unreachable, or the forward is refused locally — the client is sent `tryLater` or `internalError`, and `hoike_requests_total{status}` records that answer. `status="forwarded"` means the upstream's answer was relayed; `hoike_nonce_requests_total{outcome="forwarded"}` counts forward attempts, whatever came back. In 0.3.2 and earlier all of these were counted as `forwarded`.

With `server.multi_certid = "reject"` (0.4.0; the default is `"first"`) a request with more than one `CertID` is answered `malformedRequest`, including one that `forward` would otherwise send upstream.

### `live`

```toml
[[ca]]
nonce_policy = "live"
```

Every request is signed fresh, including the client's nonce in the response. This provides the strongest replay protection but the lowest throughput — every request requires a signing operation.

`live` uses the same key and `sig_alg` as batch signing, in either form:

- **File key** — `[ca.signing_key] type = "file"` with a PKCS#8 key.
- **PKCS#11 HSM key** — `[ca.signing_key] type = "pkcs11"`. Before serving, the HSM key proves ownership of the responder certificate by signing a preflight message that hoike verifies under the certificate's public key; the private key never leaves the module.

The demo key signs live responses with ECDSA P-256 only: `nonce_policy = "live"` with an ML-DSA `sig_alg` and `type = "demo"` is a configuration error. Live requests for one CA are signed one at a time, so an HSM's signing latency bounds that CA's nonce throughput.

A signer stalled by `on_foreign_signer = "stall"` still signs live responses: they are signed per request and fork nothing.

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
- **`live`**: The signer looks up the CertID status from its loaded bundle (pre-signed response exists → status is known), then builds a fresh `SingleResponse` with that status and the client's nonce in `responseExtensions`, and signs it. This avoids a round-trip to the CA — the signer already has the data. Throughput is bounded by the signing rate (ECDSA P-256: fast; ML-DSA-65: slower).
