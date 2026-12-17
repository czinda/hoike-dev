# Multi-CA Routing

A single hoike responder can serve OCSP responses for many CAs simultaneously. Routing is based on the `issuerKeyHash` field inside each OCSP request's CertID structure, so no URL-path conventions or virtual hosts are needed — one listen address serves all CAs.

## How Routing Works

Every OCSP request contains a **CertID** with three fields:

- `hashAlgorithm` — the hash used (SHA-1, SHA-256, etc.)
- `issuerKeyHash` — hash of the issuing CA's public key
- `serialNumber` — the certificate's serial number

At startup, hoike builds an **issuerKeyHash multimap** from all configured `[[ca]]` sections. Each CA's public key is hashed (using the algorithms specified by `certid_compat`) and inserted into the map.

When a request arrives:

1. Extract the `issuerKeyHash` from the CertID.
2. Look up matching CA(s) in the multimap.
3. Within the matched CA's ahu bundle, binary-search the sorted index for the `serialNumber`.
4. Return the pre-signed response, or `unauthorized` if no match is found.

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

The `label` field is a human-readable identifier used in logs and metrics, and it names the bundle file: each CA is served from exactly `bundle_dir/<label>.ahu` unless `bundle_file` overrides it. It must be unique across all `[[ca]]` sections. Each CA picks its own `sig_alg`, and the signing key's type must match it; one `[crypto]` policy applies to all of them. Keys and timing are all real configuration keys (see [Configuration Reference](configuration.md)) — every table is parsed with `deny_unknown_fields`, so anything else fails to load.

## Re-keyed CAs

When a CA is re-keyed — new key pair, same subject name — the old and new keys produce **different `issuerKeyHash` values**. Certificates issued under the old key will have requests with the old hash; certificates under the new key will use the new hash.

Configure both as separate `[[ca]]` entries:

```toml
[[ca]]
label  = "enterprise-issuing-01-2023"
source = { type = "crl", path = "/var/lib/hoike/crls/enterprise-2023.crl", issuer_cert = "/etc/hoike/trust/enterprise-2023.crt" }
# ... old key's signing config

[[ca]]
label  = "enterprise-issuing-01-2025"
source = { type = "crl", path = "/var/lib/hoike/crls/enterprise-2025.crl", issuer_cert = "/etc/hoike/trust/enterprise-2025.crt" }
# ... new key's signing config
```

Both entries are active simultaneously. As old certificates expire and are no longer queried, you can remove the old entry. Because the two keys produce different `issuerKeyHash` values, the entries do not collide; if two scopes ever do answer for the same serial under the same issuer hashes, that is a [routing collision](#routing-collisions).

## Cross-signed CAs

Cross-signing creates multiple issuer paths to the same CA subject. Each cross-signed variant has a different issuer key, producing a different `issuerKeyHash`. Clients may send requests using any of the cross-signed paths.

Handle this the same way as re-keyed CAs: one `[[ca]]` entry per cross-signed variant, each with its own signing configuration.

## Collision Resolution

The multimap is keyed by the CertID's issuer name and key hashes. Accidental hash collisions between CA keys do not occur in practice; the multi-value design exists for the cases where more than one configured scope legitimately answers for the same issuer hashes — the same CA appearing under both its SHA-1 and SHA-256 hashes with `certid_compat = "dual"`, or two loaded bundles covering the same CA. Within the matched scopes, the response is found by matching the full CertID against each bundle's index.

### Routing collisions

A **routing collision** is the case where *more than one* configured scope holds an entry for the same serial under the same issuer hashes — a re-keyed CA whose old and new bundles overlap, cross-signing, a key shared across a hierarchy migration, or simply two bundles claiming the same CA. It is a misconfiguration: the responder answers from the **first matching scope in configuration order**, which may not be the one you consider authoritative.

Since 0.3.0 a collision is visible in three places, not only in a log line a level filter may drop:

| Signal | Content |
|--------|---------|
| `hoike_routing_collisions_total{ca}` | Counter, incremented once per colliding request, labelled with the CA that answered |
| `hoike_routing_collision_scopes{ca}` | Gauge: how many scopes matched on the widest collision seen, so a two-scope re-key overlap can be told apart from something badly wrong |
| `routing_collision` audit event | `WARN` on the `audit` target, with `scopes`, `serial`, and `ca` (the label answered from) — see [Audit Logging](../security/audit-logging.md) |

The shipped Prometheus rule `HoikeRoutingCollision` fires when the counter increases. To resolve, decide which bundle is authoritative for that CA, and remove or re-scope the other — or reorder the `[[ca]]` sections if the first-match answer is the one you want during a deliberate overlap. The metrics need a build with the `metrics` feature and a configured `metrics_listen`.

## The `certid_compat` Setting

This setting controls which hash algorithms are used to index CertIDs in the ahu bundle:

| Value | Behavior | Use case |
|---|---|---|
| `"dual"` | Compute both SHA-1 and SHA-256 hashes; index and serve under both | Maximum compatibility (default) |
| `"sha256"` | SHA-256 only | Modern clients; smaller index |
| `"sha1"` | SHA-1 only | Legacy environments; **not recommended** for new deployments |

Most deployments should use `"dual"` to handle both legacy clients (which send SHA-1 CertIDs per RFC 6960) and modern clients (which use SHA-256 per RFC 9654). Use `"sha256"` only when you control all clients and can guarantee they use SHA-256 CertIDs.
