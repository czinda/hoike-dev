# Configuration Reference

hoike is configured with a single TOML file, loaded once at startup. The default path is `/etc/hoike/hoike.toml`; override it with `--config`:

```sh
hoike serve --config /path/to/hoike.toml
```

Configuration is read from the file only — there is **no** environment-variable layering or `HOIKE_*` override mechanism for config keys. The only three values that may come from the environment are named *by* the config: the HSM PIN (`signing_key.pin_env`), the directory bind password (`source.bind_password_env`), and the SQL mirror DSN (`source.mirror_dsn_env`). Each names an environment variable to read; no other key has an environment override. Serving nodes additionally honor one process-level environment variable, `HOIKE_RELOAD_INTERVAL_SECS`, which controls the bundle hot-reload poll interval (see [Environment variables](#environment-variables)).

Every table below is parsed with `deny_unknown_fields`: an unrecognized or misspelled key is a **hard startup error**, not a silently ignored value. Run `hoike check --config <file>` to validate a file before deploying it.

---

## `[server]`

Top-level server settings that control the process mode, listener, and request limits.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `mode` | string | `"edge"` | Operating mode: `"signer"`, `"edge"`, or `"combined"`. See [Signer](signer.md), [Edge](edge.md), and [Combined](combined.md) mode pages. **The value is not validated** — see [Mode validation](#mode-validation). |
| `listen` | string | `"0.0.0.0:2560"` | Socket address for the plaintext OCSP HTTP listener. Port 2560 is the IANA-assigned port for OCSP over HTTP. The OCSP data plane is plaintext by design — every response is signed end to end. |
| `max_request` | integer | `8192` | Maximum OCSP request body size in bytes. Protects against oversized or malformed requests. |
| `admin_listen` | string | — | Dedicated listener for the admin API and web UI, e.g. `"127.0.0.1:2561"`. When unset the admin API rides `listen` for backward compatibility and `hoike check` warns. See [TLS and Mutual TLS](tls.md). |
| `admin_tls` | table | — | `{ cert, key, client_ca }` for the admin listener. Requires a build with `--features tls` **and** `admin_listen` set; startup fails otherwise. `client_ca` enables mutual TLS. |
| `metrics_listen` | string | — | Dedicated listener for Prometheus `/metrics`, e.g. `"127.0.0.1:9184"`. Requires a build with `--features metrics`: since 0.3.0, configuring it on a binary without the feature is a startup error (and a `hoike check` failure), the same contract as `admin_tls`. Earlier builds bound the port and answered every scrape with HTTP 503. |
| `metrics_tls` | table | — | `{ cert, key, client_ca }` for the metrics listener. Requires `--features tls` and `metrics_listen`. |
| `admin` | table | — | Operator accounts and session settings; see [`[server.admin]`](#serveradmin). |
| `webui` | table | — | `{ static_dir }` to serve the web UI from a directory instead of the embedded build (`--features embed-webui`). Omit to disable the UI. |

```toml
[server]
mode           = "edge"
listen         = "0.0.0.0:2560"
max_request    = 8192
admin_listen   = "127.0.0.1:2561"
metrics_listen = "127.0.0.1:9184"

[server.admin_tls]
cert      = "/etc/hoike/tls/admin.crt"
key       = "/etc/hoike/tls/admin.key"
client_ca = "/etc/hoike/tls/mgmt-ca.pem"
```

### `[server.admin]`

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `session_ttl_secs` | integer | `3600` | Fixed lifetime of a login session, in seconds. There is no idle timeout. |
| `operators` | array of tables | `[]` | Named operator accounts. Each has `name`, `password_hash` (bcrypt), and `role` (`"viewer"`, `"operator"`, or `"administrator"`; default `"viewer"`). |

```toml
[server.admin]
session_ttl_secs = 900

[[server.admin.operators]]
name          = "alice"
password_hash = "$2b$12$…"
role          = "administrator"
```

There are no built-in accounts. See [Admin API and RBAC](../security/admin-api.md) for roles and login limits.

### Mode validation

`mode` determines which code paths are active:

- **`signer`** — reads revocation sources, produces ahu bundles, does **not** serve OCSP queries.
- **`edge`** — serves pre-signed responses from bundles, holds **no** private keys.
- **`combined`** — runs both signer and edge in one process.

hoike validates mode-specific constraints at startup. `signer` and `combined` require every `[[ca]]` to have both a `source` and a `signing_key`. `nonce_policy = "live"` is only meaningful where a signing key is present.

> **Known issue (gap analysis C17): an unrecognised `mode` is accepted.** Only `signer` and `combined` enable signing. Any other string — including a typo of either, such as `"singer"` — passes validation and runs as a serving-only node, so a misconfigured signer starts cleanly and never produces a generation. Until this is fixed, read the `Mode:` line of `hoike check` after every configuration change and confirm it names the mode you intended.

---

## `[storage]`

Paths and limits for bundle storage and persistent state.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `bundle_dir` | string | **required** | Directory where ahu bundles are stored. The signer writes here; the edge reads from here. |
| `state_db` | string | `"/var/lib/hoike/state"` | Path to the persistent state **directory**. Stores epoch high-water marks, manifest digests, and committed bundle snapshots for anti-rollback protection. **This path must survive restarts** — losing it resets rollback protection. Keep it absolute, and do not nest it with `bundle_dir` in either direction: `hoike init-state` refuses a directory that already contains anything but `.writer.lock`, so `state_db = "/var/lib/hoike"` with `bundle_dir = "/var/lib/hoike/bundles"` can never be initialized. `/var/lib/hoike/state` is both the built-in default and what the shipped units and RPM template use (the 0.3.0 RPM template fixed exactly this mistake). See [Anti-Rollback Protection](anti-rollback.md). |
| `seal_trust_anchors` | array of strings | — | Paths to DER/PEM CA certificates. A bundle seal is accepted if its signer certificate was **directly issued** by one of these anchors. |
| `seal_signer_pins` | array of strings | — | Paths to exact seal-signer certificates (PEM or DER). A seal is accepted if its certificate matches one of these byte for byte. |
| `seal_authorizations` | array of tables | `[]` | `[[storage.seal_authorizations]]` entries with `producer_id`, `issuer_key_hash`, and `signer_sha256` restricting which trusted signer may seal which scope. When any entry exists, every scope needs a matching one. |
| `allow_unauthenticated_bundles` | boolean | `false` | Explicitly permit **structure-only demo admission** of unsealed bundles. Takes effect only when no seal trust (`seal_trust_anchors`, `seal_signer_pins`) and no `seal_authorizations` are configured — it never bypasses configured trust. |

Bundle admission is **fail-closed**: with seal trust configured, every bundle must carry a seal that satisfies it. When no trust is configured at all, admission fails unless `allow_unauthenticated_bundles = true` is set explicitly, which enables structure-only demo admission (verify the manifest structure, trust nothing). Configured trust is never downgraded by this flag. Every edge that receives bundles from another machine must configure seal trust rather than rely on the demo escape hatch. See [Seal Trust Policy](seal-trust.md).

```toml
[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db   = "/var/lib/hoike/state"
```

> **Operational note:** Back up `state_db` alongside your bundle directory. If `state_db` is lost, the node cannot detect rollback or fork attacks until it re-establishes its high-water marks from a trusted source.

> **State initialization:** Run `hoike init-state --config /path/to/hoike.toml` once to bootstrap the state directory **before** the first `hoike serve`. `serve` never creates state implicitly, and only one writer process may hold a given state directory at a time (enforced with an OS lock held for the process lifetime).

---

## `[gossip]`

SWIM gossip protocol settings for edge fleet coordination. Gossip provides membership tracking, generation announcements (new bundles), and urgent revocation notices. See [Gossip Configuration](gossip.md) for a deep dive.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `enabled` | boolean | `false` | Enable or disable gossip. Set to `false` for air-gap/enclave deployments. See [Air-Gap Deployments](air-gap.md). |
| `bind` | string | `"0.0.0.0:7946"` | UDP/TCP address for the SWIM protocol listener. |
| `seeds` | array of strings | `[]` | Initial seed nodes for cluster join. Format: `"hostname:port"`. |
| `auth_mode` | string | `"required"` | Inbound broadcast authentication policy. `"required"` drops unsigned, unknown, or forged broadcasts; `"permissive"` is the rollout mode that still accepts unsigned legacy broadcasts while verifying signed ones. Any other value is a startup error. |
| `identity_key` | string | — | Path to this node's Ed25519 PKCS#8 private key, used to sign outbound generation and urgent-revocation broadcasts. **Required** when gossip is enabled with `auth_mode = "required"`; optional during a permissive rollout. |
| `peer_identities` | table | `{}` | Map of peer `node_name` → path of that peer's Ed25519 public key (named-origin authorization). Broadcasts are verified against the key filed under the origin they claim. |
| `peer_keys` | array | — | **Rejected.** A non-empty value fails startup with an error directing you to `peer_identities`. |
| `node_name` | string | `$HOSTNAME` or `"hoike-node"` | Node identifier used in membership and as the key in peers' `peer_identities` maps. Must be unique in the fleet. |

```toml
[gossip]
enabled        = true
bind           = "0.0.0.0:7946"
seeds          = ["edge-a.pki.example:7946", "edge-b.pki.example:7946"]
auth_mode      = "required"
identity_key   = "/etc/hoike/gossip/edge-01.key"
node_name      = "edge-01"

[gossip.peer_identities]
"edge-02"  = "/etc/hoike/gossip/edge-02.pub"
"signer-1" = "/etc/hoike/gossip/signer-1.pub"
```

Signing authenticates broadcast **origin**; SWIM liveness traffic (pings/acks) is not authenticated and nothing on the gossip channel is encrypted. Gossip never carries certificate status data.

### Disabling gossip

For air-gap or single-node deployments, disable gossip entirely:

```toml
[gossip]
enabled = false
```

When gossip is disabled, bundles must be delivered out-of-band (removable media, admin API upload, or a scheduled file copy). See [Air-Gap Deployments](air-gap.md).

---

## `[[ca]]`

Each `[[ca]]` section configures one CA whose certificates this responder handles. hoike supports multiple `[[ca]]` sections for multi-CA deployments. Requests are routed to the correct CA by `issuerKeyHash` (and `issuerNameHash`) lookup. See [Multi-CA Routing](multi-ca.md).

### Identity and routing

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `label` | string | **required** | Unique, non-empty label for this CA. Used in logs, metrics, and bundle filenames, so it may not be `.`, `..`, or contain `/` or `\`. |
| `bundle_file` | string | — | Explicit path to this CA's ahu bundle. When omitted, the edge locates the bundle within `bundle_dir` by `label`. |
| `issuer_name_hash` | string (hex) | — | Hex-encoded `issuerNameHash` for explicit routing. When absent it is extracted from the loaded bundle manifest. |
| `issuer_key_hash` | string (hex) | — | Hex-encoded `issuerKeyHash` for explicit routing. When absent it is extracted from the loaded bundle manifest. |
| `source` | table | required for signer/combined | Revocation data source. See [Source types](#source-types). |

### Signer identity inputs

Signer and combined nodes need the issuer DN and public key to compute each response's `CertID`. Supply them base64-encoded; they are decoded on load.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `issuer_name_der_b64` | string (base64) | — | DER of the issuer Distinguished Name. |
| `issuer_key_bytes_b64` | string (base64) | — | Raw issuer public-key bytes. |

### Signing key

The `[ca.signing_key]` table configures how OCSP responses are signed. Required for `signer` and `combined` modes. Three types:

**File-based (PKCS#8):**
```toml
[ca.signing_key]
type = "file"
path = "/etc/hoike/ocsp-signing.key"  # PKCS#8 PEM or DER
```

**PKCS#11 HSM** (requires `--features pkcs11`):
```toml
[ca.signing_key]
type              = "pkcs11"
module            = "/usr/lib/libCryptoki2_64.so"   # Vendor PKCS#11 library
token_label       = "hoike-partition"                # Token/partition name (or slot_id)
key_label         = "ocsp-signing"                   # CKA_LABEL of the signing key
# key_id          = "01a2"                           # hex CKA_ID; with key_label, both must match
pin_env           = "HOIKE_HSM_PIN"                  # Read PIN from env var
# session_pool_size = 4                              # pooled sessions per key (default 4)
```

| Field | Type | Description |
|-------|------|-------------|
| `module` | string | Path to the vendor's PKCS#11 shared library. |
| `token_label` / `slot_id` | string / integer | Select the token by label, or by explicit slot ID. |
| `key_label` | string | Find the private key by `CKA_LABEL`. |
| `key_id` | string (hex) | Find the private key by `CKA_ID`. At least one of `key_label` and `key_id` is required; with both, both must match. Zero or several matching keys is an error — hoike never signs with "whichever came first". Invalid hex fails. |
| `pin` | string | Login PIN in the config file. Works, but logs a warning — use `pin_env` in production. |
| `pin_env` | string | Name of the environment variable holding the PIN. |
| `session_pool_size` | integer | Maximum PKCS#11 sessions kept open on the token for this key (default `4`, must be at least `1`; `0` is a startup error). Signing blocks when every session is busy. |

The server never prompts for a PIN: `serve`, scheduled and on-demand signing resolve it from `pin`, then `pin_env`, and fail if neither yields one. Only the one-shot `hoike sign` command can prompt interactively. See [Signer Mode](signer.md#pkcs11--hsm-support) for mechanism discovery, the public-key self-test, and the startup probe.

**Demo key** (testing only — refuses to run in production intent):
```toml
[ca.signing_key]
type = "demo"
```

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `sig_alg` | string | `"ecdsa-p256"` | OCSP response signature algorithm: `"ecdsa-p256"`, `"ecdsa-p384"`, `"ecdsa-p521"`, `"rsa-pkcs1-sha256"`, `"rsa-pkcs1-sha384"`, `"rsa-pkcs1-sha512"`, `"rsa-pss-sha256"`, `"rsa-pss-sha384"`, `"rsa-pss-sha512"`, `"ml-dsa-44"`, `"ml-dsa-65"`, or `"ml-dsa-87"`. Any other value is a startup error. The P-384, P-521 and RSA values (added in 0.3.1) need a `file` or `pkcs11` key — a `demo` key with them is refused, never substituted. The signing key's type must match `sig_alg` exactly; a mismatch fails the signing pass. The configured `[crypto]` policy must also permit it. See [Signature Algorithms and Crypto Policy](../compliance/crypto-agility.md). |
| `responder_cert` | string | — | Path to the delegated OCSP signing certificate (DER or PEM). Embedded in each `BasicOCSPResponse.certs` per RFC 9919 §3.2.2. When set, `ResponderID` uses the cert's SPKI key hash. It must certify the configured signing key: since 0.3.1 a `responder_cert` that does not certify a file key fails the signing pass, and for a PKCS#11 key `hoike check` and startup refuse it. A PKCS#11 token that exposes no public-key object for a delegated responder key **requires** `responder_cert`, because hoike binds the key's public half by verifying an on-token self-test signature. |
| `seal_key` | string | — | Path to the CMS bundle-seal signing key (PKCS#8 PEM/DER for file keys). **Paired with `seal_cert`**: the pair is mandatory for production (file or PKCS#11) signing keys and must be cryptographically distinct from the OCSP signing key — a domain-separated separation proof is enforced, so pointing both at the same key via different paths or symlinks is rejected. Demo signing may omit both (a distinct ephemeral pair is generated); configuring exactly one of the two is always an error. See [Seal Trust Policy](seal-trust.md). |
| `seal_cert` | string | — | Path to the seal signer's certificate (PEM or DER). Required together with `seal_key`. The key/cert pair is proven with a real CMS preflight seal on every load, so a mismatched or expired replacement fails closed before publication. |

### CertID compatibility

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `certid_compat` | string | `"dual"` | CertID hash coverage baked into produced bundles. `"dual"` indexes each response by **both** SHA-256 and SHA-1 `issuerKeyHash` (for clients that still send SHA-1) — this doubles the manifest entry count. `"sha256"` indexes by SHA-256 only; `"sha1"` by SHA-1 only (not recommended). Any other value is a startup error. |

### Nonce handling

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `nonce_policy` | string | `"ignore"` | `"ignore"` omits the nonce from responses (appropriate for pre-signed). `"forward"` proxies nonce-bearing requests to a signer. `"live"` signs a fresh response with the client's nonce on every request (needs a signing key). See [Nonce Policies](nonce-policies.md). |
| `forward_to` | string | — | URL of the signer to forward nonce-bearing requests to. **Required** when `nonce_policy = "forward"`. Must be `https://` unless `forward_insecure` is set; redirects are not followed. |
| `forward_insecure` | boolean | `false` | Permit an `http://` `forward_to` target. Lab use only; logged at startup. |
| `forward_ca` | string | — | PEM CA bundle that becomes the forwarding client's **only** root set for this CA's `forward_to` target — the bundled WebPKI roots are disabled while hostname and validity checks are kept. Must parse to at least one certificate: an unreadable, empty, or malformed file fails startup and `hoike check`, as does combining `forward_ca` with a non-HTTPS `forward_to`. Without `forward_ca`, the target is validated against the WebPKI roots bundled with hoike — **never** the operating-system trust store. |

### Timing and batch production

All timing keys are **integer seconds**, matching `session_ttl_secs`.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `validity_secs` | integer | `86400` | Response validity window (`nextUpdate − thisUpdate`), in seconds. Determines how long a cached response remains valid. |
| `batch_interval` | integer | `3600` | How often (seconds) the signer produces a new batch. The **signer outage budget** is roughly `validity_secs − batch_interval`: if the signer is down longer, edges begin serving expired responses. |
| `jitter_secs` | integer | `7200` | Upper bound of randomized jitter added to `nextUpdate` so a fleet's responses do not all expire simultaneously (thundering-herd avoidance). Bounded by the source's own `nextUpdate`. |
| `max_age_fraction` | float | `0.5` | Fraction of a response's validity window advertised as the edge's HTTP `Cache-Control: max-age`. Must be in the range `(0, 1]`; any other value is a startup error. |
| `urgent_revocation` | boolean | `true` | When `true`, the signer produces an off-cycle bundle **immediately** on detecting a newly revoked certificate, instead of waiting for the next `batch_interval`. The off-cycle run emits a `signer_generation` audit event with `trigger = "urgent"`. |
| `archive_cutoff_secs` | integer | `0` (disabled) | Drop entries for certificates that expired more than this many seconds ago, bounding bundle size. **Requires per-certificate `notAfter`, which only the 389 DS syncrepl source supplies — it is a no-op for CRL sources**, and `hoike check` warns if you set it on a CRL-backed CA. Entries with unknown expiry are never dropped, so a revoked certificate can never silently degrade to "unknown". |

### Completeness

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `completeness` | string | `"partial"` | Declares whether the producer asserts a complete directory enumeration for this CA. `"partial"` (default) means the bundle covers only the certificates it lists. `"authoritative-complete"` may only be produced from a proven full directory snapshot (389 DS syncrepl after a complete refresh); it is metadata on the bundle, not a serve-time switch. |

> **Serve-time semantics.** Regardless of `completeness`, a serial with **no entry** in the loaded bundle is answered `unauthorized` — the edge never fabricates a `good` for an unknown serial. `completeness` governs which bundles the *signer* is permitted to stamp as authoritative-complete, not whether the *edge* invents statuses.

### Source types

The `[ca.source]` table specifies where revocation data comes from.

**CRL source** (implemented):

```toml
[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/enterprise.crl"
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"
```

| Field | Type | Description |
|-------|------|-------------|
| `type` | string | Must be `"crl"`. |
| `path` | string | Path to the CRL file (DER or PEM). Re-read at each batch interval and on an admin-triggered signing run; there is no file watcher. |
| `issuer_cert` | string | Certificate of the CRL issuer, used to verify the CRL signature and issuer binding. Independently provisioned trusted configuration, not discovered from the CRL. |

Only complete, direct CRLs are accepted, signed with ECDSA (P-256, P-384 or P-521, with SHA-256/384/512), RSA PKCS#1 v1.5 or RSASSA-PSS (SHA-256/384/512), or ML-DSA. P-384, P-521 and PSS issuers are accepted since 0.3.1. CRL sources carry no per-certificate expiry, so `archive_cutoff_secs` has no effect on them. See [Revocation Sources](revocation-sources.md).

**Dogtag syncrepl source** (requires `--features dogtag-sync`):

```toml
[ca.source]
type              = "dogtag-sync"
ldap_url          = "ldaps://ds.pki.example:636"
base_dn           = "ou=certificateRepository,ou=ca,o=pki-iot-ca-CA"
bind_dn           = "uid=hoike-reader,ou=people,o=pki-iot-ca-CA"
bind_password_env = "HOIKE_LDAP_PASSWORD"
tls               = "ldaps"
ca_cert           = "/etc/hoike/tls/ds-ca.pem"
feed              = "changelog"
mirror_backend    = "sqlite"
```

| Field | Type | Description |
|-------|------|-------------|
| `type` | string | Must be `"dogtag-sync"`. |
| `ldap_url` | string | LDAP URL for the Dogtag 389 DS instance. |
| `base_dn` | string | Search base for the certificate repository. |
| `bind_dn` | string | Bind DN (default `cn=Directory Manager`). |
| `bind_password` | string | Bind password (prefer `bind_password_env`). |
| `bind_password_env` | string | Env var containing the bind password. |
| `cookie_path` | string | Path to the pre-mirror JSON checkpoint, consulted once at first mirror open for migration (default: `state_db`-relative). Ignored after import. |
| `filter` | string | LDAP filter (default `(objectClass=certificateRecord)`). |
| `tls` | string | `"ldaps"`, `"starttls"`, or `"none"`. **The default is `"none"`**, kept for backward compatibility, which sends the bind password to the directory **in cleartext** with no warning required. This is inconsistent with the explicit opt-outs cleartext forwarding (`forward_insecure`) and the SQL mirror backends (`sslmode=disable`) demand; making `"none"` an explicit opt-in is a breaking change upstream has deferred to a decision. Always set `ldaps` or `starttls` in production; StartTLS upgrades before the bind. |
| `ca_cert` | string | PEM CA bundle used to validate the directory server's certificate instead of the system roots. |
| `feed` | string | Change feed: `"changelog"` (default), `"timestamp"`, `"syncrepl"`, or `"fullpoll"`. See [Revocation Sources](revocation-sources.md). |
| `reconcile_secs` | integer | Full-poll reconciliation bound. Required for `completeness = "authoritative-complete"` on the `timestamp` feed, whose delete visibility depends on it; accepted but unused by the other feeds in this build. |
| `mirror_backend` | string | `"sqlite"` (default) or `"postgres"` / `"mariadb"` with the matching build feature. |
| `mirror_dsn_env` | string | Env var **name** holding the SQL DSN; required for non-sqlite backends. The DSN needs an explicit TLS decision — see [Revocation Sources](revocation-sources.md). |

This source synchronizes the certificate repository into the signer's [issuance mirror](../architecture/issuance-mirror.md) through the configured change feed. It enumerates all issued certificates, supplies each certificate's `notAfter` (enabling `archive_cutoff_secs`), and — after a proven complete refresh — enables `authoritative-complete` bundles.

### Key rotation

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `key_rotation.renew_before_days` | integer | `7` | Days before `responder_cert` expiry to warn and run `rotation_command`. The 7-day default applies even with no `[ca.key_rotation]` table. |
| `key_rotation.check_interval_hours` | integer | `1` | **Parsed but not used.** Setting it changes nothing; the check runs before every signing pass, so the effective cadence is `batch_interval`. |
| `key_rotation.rotation_command` | string | — | Command run as `sh -c <command>` when the certificate is inside the renewal window or already expired. It receives **no arguments** — the command itself must know which CA and certificate it renews. |

```toml
[ca.key_rotation]
renew_before_days = 7
rotation_command  = "/usr/local/bin/renew-ocsp-cert.sh enterprise-issuing-01"
```

See [Key Rotation](key-rotation.md).

### Good serials

There is **no `good_serials` configuration key**. A CRL enumerates revocations, not issuances, so a CRL-backed signer has no way to learn that a serial was ever issued; the only way to give it a good-serial population is the `hoike sign --good-serials FILE` CLI flag. A `partial`, CRL-backed CA configured here therefore answers `unauthorized` for every certificate that is not on the CRL, including every valid one. Use a directory source (which populates the [issuance mirror](../architecture/issuance-mirror.md)) when the responder must answer `good`.

### Full example (signer with HSM)

```toml
[[ca]]
label                = "enterprise-issuing-01"
nonce_policy         = "live"
completeness         = "authoritative-complete"
sig_alg              = "ecdsa-p256"
responder_cert       = "/etc/hoike/ocsp-signing.pem"
seal_key             = "/etc/hoike/seal/seal-signing.key"   # Mandatory pair for
seal_cert            = "/etc/hoike/seal/seal-signing.pem"   # production signing keys
issuer_name_der_b64  = "MEUx…"   # DER of the issuer DN, base64
issuer_key_bytes_b64 = "A0IA…"   # issuer public-key bytes, base64

[ca.source]
type              = "dogtag-sync"
ldap_url          = "ldaps://ds.pki.example:636"
base_dn           = "ou=certificateRepository,ou=ca,o=pki-ca-CA"
bind_password_env = "HOIKE_LDAP_PASSWORD"
tls               = "ldaps"

[ca.signing_key]
type        = "pkcs11"
module      = "/usr/lib/libCryptoki2_64.so"
token_label = "hoike-partition"
key_label   = "ocsp-signing"
pin_env     = "HOIKE_HSM_PIN"

[ca.key_rotation]
renew_before_days = 7
rotation_command  = "/usr/local/bin/renew-ocsp-cert.sh"
```

---

## `[crypto]`

An optional top-level section that restricts which algorithms the signer will use, independently of where keys live (added in 0.3.1). Omitting it means the `compatibility` profile, which admits everything a pre-0.3 configuration could express, so existing configurations behave as before.

```toml
[crypto]
policy = "enterprise"            # default: "compatibility"
# Optional overrides on top of the profile:
# minimum_rsa_bits  = 4096
# allowed_curves    = ["p384", "p521"]
# allow_sha1_certid = false      # then set certid_compat = "sha256" on every CA
```

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `policy` | string | `"compatibility"` | Built-in profile: `"compatibility"`, `"enterprise"`, `"high-assurance"`, `"cnsa-1.0"`, `"pqc-only"`, or `"cnsa-2.0"`. Any other name is a startup error. |
| `minimum_rsa_bits` | integer | per profile | Override the profile's minimum RSA modulus. It cannot re-enable RSA in a profile that disables it (`pqc-only`, `cnsa-2.0`); trying is an error. There is no maximum beyond the provider's 8192-bit bound. |
| `allowed_curves` | array of strings | per profile | Override the ECDSA curves permitted: any of `"p256"`, `"p384"`, `"p521"`. An unknown curve is a startup error; an empty list disables ECDSA. |
| `allow_sha1_certid` | boolean | per profile | Whether SHA-1 CertIDs may be produced. Independent of signature digests — SHA-1 *signatures* are never generated under any profile. |

| Profile | RSA minimum | Curves | ML-DSA | Signature digests | SHA-1 CertIDs |
|---------|-------------|--------|--------|-------------------|---------------|
| `compatibility` | 2048 | P-256, P-384, P-521 | 44, 65, 87 | SHA-256/384/512 | allowed |
| `enterprise` | 3072 | P-256, P-384, P-521 | 44, 65, 87 | SHA-256/384/512 | allowed |
| `high-assurance` | 4096 | P-384, P-521 | 44, 65, 87 | SHA-384/512 | allowed |
| `cnsa-1.0` | 3072 | P-384 | — | SHA-384 | **refused** |
| `pqc-only` | RSA disabled | — | 44, 65, 87 | — | allowed |
| `cnsa-2.0` | RSA disabled | — | 87 | — | **refused** |

Any override renames the effective policy `<profile> (customized)` in errors and status output.

The profile name and curve names are checked at startup. The policy itself is enforced **on every signing pass, for every key backend, before a key is used**: a `sig_alg` the policy rules out, an RSA key below the minimum, or a `certid_compat` of `"dual"` or `"sha1"` under a profile that refuses SHA-1 CertIDs fails that CA's pass with an error naming the policy. Note that `certid_compat` defaults to `"dual"`, so `cnsa-1.0` and `cnsa-2.0` need `certid_compat = "sha256"` on every CA. The policy does not yet govern CMS seals (P-256 or ML-DSA) or CRL signature verification, and `hoike sign` has no policy flag.

> **A profile restricts algorithms; it does not make a deployment CNSA or FIPS 140-3 compliant.** Compliance depends on the cryptographic module actually deployed, and no provider in this build is a validated module. See [FIPS 140-3 Status](../compliance/fips.md) and [Signature Algorithms and Crypto Policy](../compliance/crypto-agility.md).

---

## Validation rules

hoike validates the configuration at startup (and under `hoike check`) and exits with a descriptive error if any rule is violated. Beyond `deny_unknown_fields` (any unknown key fails), the enforced rules are:

| Rule | Error (abridged) |
|------|------------------|
| Unknown key in any table (`deny_unknown_fields`) — including the removed `storage.max_chain` | *unknown field …* — configs still setting `max_chain` fail to parse |
| `admin_tls` or `metrics_tls` set on a binary built without `--features tls` | *TLS configured but this binary was built without the tls feature* |
| `admin_tls` set without `admin_listen` | *admin_tls requires admin_listen; refusing plaintext management fallback* |
| `metrics_listen` set on a binary built without `--features metrics` | *metrics_listen configured but this binary was built without the metrics feature; rebuild with --features metrics or remove metrics_listen* |
| `metrics_tls` set without `metrics_listen` | *metrics_tls requires metrics_listen* |
| `gossip.enabled` with a non-empty `peer_keys` | *replace gossip.peer_keys with peer_identities …* |
| Invalid `gossip.auth_mode` | *gossip.auth_mode must be "required" or "permissive" …* |
| `gossip` enabled with `auth_mode = "required"` but no `identity_key` | *gossip auth_mode "required" needs gossip.identity_key …* |
| Empty, reserved, path-bearing, or duplicate `label` | *CA labels must be unique nonempty file names* |
| `forward_to` not `https://` (and not `forward_insecure` + `http://`) | *forward_to requires https:// (or explicit forward_insecure for http://)* |
| `forward_ca` unreadable, empty, or malformed — or set with a non-HTTPS `forward_to` | fails startup and `hoike check` |
| Unknown `[crypto] policy` | *[crypto] policy '…' is not a known profile — expected one of: compatibility, enterprise, high-assurance, cnsa-1.0, pqc-only, cnsa-2.0* |
| Unknown curve in `[crypto] allowed_curves` | *[crypto] allowed_curves: unknown curve '…' — expected p256, p384 or p521* |
| Invalid `sig_alg` | *invalid sig_alg … expected one of: ecdsa-p256, ecdsa-p384, ecdsa-p521, rsa-pkcs1-sha256, …, ml-dsa-87* |
| `ecdsa-p384`, `ecdsa-p521`, or an RSA `sig_alg` with `signing_key.type = "demo"` | *sig_alg '…' requires a file-based or PKCS#11 signing key (demo keys support ecdsa-p256 and ML-DSA only)* |
| ML-DSA `sig_alg` with `nonce_policy = "live"` and a `demo` key | *nonce_policy=live with … requires a file-based or PKCS#11 signing key (the demo live key is ecdsa-p256 only)* |
| PKCS#11 `session_pool_size = 0` | *session_pool_size must be at least 1* |
| `seal_key` or `seal_cert` configured without the other | *seal_key and seal_cert must be configured together — a half-configured seal pair is always an error* |
| Production (file/PKCS#11) `signing_key` without the `seal_key` + `seal_cert` pair | *production signing requires a persistent seal_key and seal_cert pair …* |
| Invalid `certid_compat` | *invalid certid_compat … expected one of: dual, sha256, sha1* |
| `max_age_fraction` outside `(0, 1]` | *invalid max_age_fraction … must be in the range (0, 1]* |
| signer/combined `[[ca]]` missing `source` | *has no source configured, required for … mode* |
| signer/combined `[[ca]]` missing `signing_key` | *has no signing_key configured, required for … mode* |
| signer/combined with no `[[ca]]` | *… mode requires at least one [[ca]] with a source* |

Two rules are not configuration errors at all and deserve their own mention: an unrecognised `server.mode` is accepted and runs serving-only (see [Mode validation](#mode-validation)), and `key_rotation.check_interval_hours` is accepted and ignored.

A further set of checks runs on every signing pass rather than at load — the `[crypto]` policy, `sig_alg` against the key's actual type, and `responder_cert` against the signing key — and, for PKCS#11 keys, in `hoike check` and the `hoike serve` startup probe as well.

Bundle admission adds one more fail-closed rule at load time (startup, hot reload, recovery, `hoike check`, and `hoike import` share a single authenticated admission path): with no seal trust and no `seal_authorizations` configured, bundles are only admitted when `storage.allow_unauthenticated_bundles = true` (structure-only demo admission). Configured trust never downgrades.

---

## Complete annotated example

```toml
# /etc/hoike/hoike.toml — Edge node serving two CAs with gossip

[server]
mode        = "edge"           # Keyless serving from pre-signed bundles
listen      = "0.0.0.0:2560"   # IANA-assigned OCSP port, plaintext by design
max_request = 8192

[storage]
bundle_dir = "/var/lib/hoike/bundles"   # Where ahu bundles are read from
state_db   = "/var/lib/hoike/state"     # Epoch high-water marks — MUST persist across restarts
seal_trust_anchors = ["/etc/hoike/trust/producer-ca.pem"]  # Admit only sealed bundles from this CA

[gossip]
enabled      = true
bind         = "0.0.0.0:7946"
seeds        = ["edge-a.pki.example:7946", "edge-b.pki.example:7946"]
identity_key = "/etc/hoike/gossip/edge-01.key"
node_name    = "edge-01"

[gossip.peer_identities]
"edge-02"  = "/etc/hoike/gossip/edge-02.pub"
"signer-1" = "/etc/hoike/gossip/signer-1.pub"

# Enterprise issuing CA — CRL-based, pre-signed responses
[[ca]]
label          = "enterprise-issuing-01"
nonce_policy   = "ignore"        # Pre-signed — nonce omitted from responses
certid_compat  = "dual"          # Index by both SHA-256 and SHA-1 CertID hashes
validity_secs  = 86400           # 24h window; outage budget ≈ 86400 − 3600
batch_interval = 3600            # New batch hourly
jitter_secs    = 7200            # Up to 2h of expiry spread
completeness   = "partial"       # CRL may not list every certificate

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/enterprise.crl"
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"

# Partner issuing CA — nonces forwarded to a signer
[[ca]]
label            = "partner-issuing-01"
nonce_policy     = "forward"     # Proxy nonce-bearing requests to the signer
forward_to       = "https://signer.pki.example:2560"
certid_compat    = "sha256"      # Partner clients all support SHA-256
validity_secs    = 43200         # 12h
batch_interval   = 1800          # 30m
max_age_fraction = 0.5
completeness     = "partial"

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/partner.crl"
issuer_cert = "/etc/hoike/trust/partner-ca.crt"
```

---

## Environment variables

hoike reads exactly three config-named values from the environment, all secrets that should not be written to the config file:

| Config key | Environment variable |
|------------|---------------------|
| `signing_key.pin_env` | the variable it names, holding the HSM PIN |
| `source.bind_password_env` | the variable it names, holding the directory bind password |
| `source.mirror_dsn_env` | the variable it names, holding the SQL issuance-mirror DSN (non-sqlite backends) |

Serving nodes also honor one process-level environment variable:

| Variable | Default | Purpose |
|----------|---------|---------|
| `HOIKE_RELOAD_INTERVAL_SECS` | `15` | Seconds between hot-reload polls of the bundle directory on edge/enclave nodes. See [Edge Mode](edge.md#hot-reload). |

No other configuration key can be set or overridden from the environment. For per-instance settings in containers, template the config file or mount an instance-specific `hoike.toml`.
