---
title: "Multi-CA Routing"
description: "A single hoike responder can serve OCSP responses for many CAs simultaneously. Routing is based on the issuerKeyHash field inside each OCSP request's…"
---

A single hoike responder can serve OCSP responses for many CAs simultaneously. Routing is based on the `issuerKeyHash` field inside each OCSP request's CertID structure, so no URL-path conventions or virtual hosts are needed — one listen address serves all CAs.

## How Routing Works

Every OCSP request contains a **CertID** with three fields:

- `hashAlgorithm` — the hash used (SHA-1, SHA-256, etc.)
- `issuerKeyHash` — hash of the issuing CA's public key
- `serialNumber` — the certificate's serial number

hoike builds an **issuerKeyHash multimap** covering all configured `[[ca]]` sections. A CA is routed by the scopes in its admitted bundle's manifest: each scope carries the issuer hashes for one CertID hash algorithm (the signer writes one for each algorithm `certid_compat` selects), and they are inserted into the map.

> **`issuer_name_hash` and `issuer_key_hash` under `[[ca]]` are refused since 0.4.0.** They were documented as explicit routing and were never read. `hoike check`, `hoike serve` and reload now stop on either, whatever its value: delete the lines. Routing itself is unchanged. To restrict which producer and seal signer may supply a scope, use `[[storage.seal_authorizations]]` ([Seal Trust Policy](/deploy/seal-trust/)). See [Release Notes](/project/release-notes/#040--2026-12-28).

When a request arrives:

1. Extract the `issuerKeyHash` from the CertID.
2. Look up matching CA(s) in the multimap.
3. Within the matched CA's ahu bundle, binary-search the sorted index for the `serialNumber`.
4. Return the pre-signed response, or `unauthorized` if no match is found.

The `hashAlgorithm` in a CertID is matched with or without its NULL parameter: both encodings find the same entry, for SHA-1 and SHA-224/256/384/512. In 0.3.2 and earlier a request in the other form missed the entry.

```text
Request CertID
  issuerKeyHash ──► multimap lookup ──► CA's ahu bundle
  serialNumber  ──────────────────────► binary search ──► response
```

## Configuring Multiple CAs

Add one `[[ca]]` section per CA. Each section is independent — it has its own revocation source, signing configuration, batch schedule, and nonce policy.

```toml
[[ca]]
label          = "enterprise-issuing-01"
sig_alg        = "ecdsa-p256"
certid_compat  = "dual"
nonce_policy   = "ignore"
validity_secs  = 86400
batch_interval = 3600
seal_key       = "/etc/hoike/seal/seal.p8"
seal_cert      = "/etc/hoike/seal/seal.pem"

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/enterprise.crl"
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"

[ca.signing_key]           # CA-direct: no responder_cert
type = "file"
path = "/etc/hoike/keys/enterprise-ca.p8"

[[ca]]
label          = "device-ca"
sig_alg        = "ecdsa-p384"
responder_cert = "/etc/hoike/device-responder.pem"   # delegated responder
certid_compat  = "sha256"
nonce_policy   = "ignore"
validity_secs  = 43200
batch_interval = 1800
seal_key       = "/etc/hoike/seal/seal.p8"
seal_cert      = "/etc/hoike/seal/seal.pem"

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/device.crl"
issuer_cert = "/etc/hoike/trust/device-ca.crt"

[ca.signing_key]
type = "file"
path = "/etc/hoike/keys/device-responder.p8"   # P-384 key, matching sig_alg

[[ca]]
label          = "legacy-root"
sig_alg        = "rsa-pkcs1-sha256"
certid_compat  = "sha1"
nonce_policy   = "ignore"
validity_secs  = 172800
batch_interval = 14400
seal_key       = "/etc/hoike/seal/seal.p8"
seal_cert      = "/etc/hoike/seal/seal.pem"

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/legacy-root.crl"
issuer_cert = "/etc/hoike/trust/legacy-root.crt"

[ca.signing_key]
type = "file"
path = "/etc/hoike/keys/legacy-root.p8"         # RSA key, matching sig_alg
```

The `label` field is a human-readable identifier used in logs and metrics, and it names the bundle file: each CA is served from exactly `bundle_dir/<label>.ahu` unless `bundle_file` overrides it. It must be unique across all `[[ca]]` sections. Each CA picks its own `sig_alg`, and the signing key's type must match it; one `[crypto]` policy applies to all of them. Keys and timing are all real configuration keys (see [Configuration Reference](/reference/configuration/)) — every table is parsed with `deny_unknown_fields`, so anything else fails to load.

## Requests Naming Several Certificates

A request routes on its first `CertID`. One `CertID` per request is the RFC 9919 profile and hoike's design: a pre-signed answer cannot cover several. `server.multi_certid` (0.4.0) decides what a request with more than one gets:

| Value | Behaviour |
|---|---|
| `"first"` (default) | Answer for the first `CertID` and ignore the rest — what every earlier release did |
| `"reject"` | Answer `malformedRequest` |

Either way the request is counted in `hoike_requests_multi_certid_total{ca,handling}` and logged at most once every ten seconds; before 0.4.0 nothing recorded that a client did this. The setting is per server, not per CA.

## Several CAs on One Signer

Three 0.4.0 features interact with a multi-CA signer; all are off until configured (see [Signer Mode](/deploy/signer/)):

- `incremental_signing` and `urgent_revocation = "delta"` are per-CA settings, so each `[[ca]]` chooses its own.
- The `[signer]` block is per node. With `[signer.lease]`, a node with several CAs holds the lease for all of them or none.
- `hoike sign --config PATH --ca LABEL` signs one pass for that CA and depends on no other.

## Re-keyed CAs

When a CA is re-keyed — new key pair, same subject name — the old and new keys produce **different `issuerKeyHash` values**. Certificates issued under the old key will have requests with the old hash; certificates under the new key will use the new hash.

Configure both as separate `[[ca]]` entries:

```toml
[[ca]]
label  = "enterprise-issuing-01-2023"
source = { type = "crl", path = "/var/lib/hoike/crls/enterprise-2023.crl" }
# ... old key's signing config

[[ca]]
label  = "enterprise-issuing-01-2025"
source = { type = "crl", path = "/var/lib/hoike/crls/enterprise-2025.crl" }
# ... new key's signing config
```

Both entries are active simultaneously. As old certificates expire and are no longer queried, you can remove the old entry.

## Cross-signed CAs

Cross-signing creates multiple issuer paths to the same CA subject. Each cross-signed variant has a different issuer key, producing a different `issuerKeyHash`. Clients may send requests using any of the cross-signed paths.

Handle this the same way as re-keyed CAs: one `[[ca]]` entry per cross-signed variant, each with its own signing configuration.

## Collision Resolution

The multimap is keyed by `issuerKeyHash`. In the astronomically unlikely case that two different CAs produce the same hash (effectively impossible with SHA-256, but theoretically possible with SHA-1 truncation), the multimap holds both entries. Resolution proceeds by `serialNumber` — the correct response is found by matching **both** `issuerKeyHash` and `serialNumber` against the bundle index.

In practice, hash collisions between CA keys do not occur. The multimap's multi-value design exists to handle the `certid_compat = "dual"` case cleanly, where the same CA appears under both its SHA-1 and SHA-256 hashes.

## The `certid_compat` Setting

This setting controls which hash algorithms are used to index CertIDs in the ahu bundle:

| Value | Behavior | Use case |
|---|---|---|
| `"dual"` | Compute both SHA-1 and SHA-256 hashes; index and serve under both | Maximum compatibility (default) |
| `"sha256"` | SHA-256 only | Modern clients; smaller index |
| `"sha1"` | SHA-1 only | Legacy environments; **not recommended** for new deployments |

Most deployments should use `"dual"` to handle both legacy clients (which send SHA-1 CertIDs per RFC 6960) and modern clients (which use SHA-256 per RFC 9654). Use `"sha256"` only when you control all clients and can guarantee they use SHA-256 CertIDs.
