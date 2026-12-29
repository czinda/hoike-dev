---
title: Configuration Reference
description: "hoike is configured with a single TOML file, loaded once at
  startup. The default path is /etc/hoike/hoike.toml; override it with
  --config:"
slug: 0.3/reference/configuration
---

hoike is configured with a single TOML file, loaded once at startup. The default path is `/etc/hoike/hoike.toml`; override it with `--config`:

```sh
hoike serve --config /path/to/hoike.toml
```

Configuration is read from the file only — there is **no** environment-variable layering or `HOIKE_*` override mechanism for config keys. The only three values that may come from the environment are named *by* the config: the HSM PIN (`signing_key.pin_env`), the directory bind password (`source.bind_password_env`), and the SQL mirror DSN (`source.mirror_dsn_env`). Each names an environment variable to read; no other key has an environment override. Serving nodes additionally honor one process-level environment variable, `HOIKE_RELOAD_INTERVAL_SECS`, which controls the bundle hot-reload poll interval (see [Environment variables](#environment-variables)).

Every table below is parsed with `deny_unknown_fields`: an unrecognized or misspelled key is a **hard startup error**, not a silently ignored value. Run `hoike check --config <file>` to validate a file before deploying it.

***

## `[server]`

Top-level server settings that control the process mode, listener, and request limits.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `mode` | string | `"edge"` | Operating mode: `"signer"`, `"edge"`, or `"combined"`. See [Signer](/0.3/deploy/signer/), [Edge](/0.3/deploy/edge/), and [Combined](/0.3/deploy/combined/) mode pages. |
| `listen` | string | `"0.0.0.0:2560"` | Socket address for the plaintext OCSP HTTP listener. Port 2560 is the IANA-assigned port for OCSP over HTTP. The OCSP data plane is plaintext by design — every response is signed end to end. |
| `max_request` | integer | `8192` | Maximum OCSP request body size in bytes. Protects against oversized or malformed requests. |
| `admin_listen` | string | — | Dedicated listener for the admin API and web UI, e.g. `"127.0.0.1:2561"`. When unset the admin API rides `listen` for backward compatibility and `hoike check` warns. See [TLS and Mutual TLS](/0.3/deploy/tls/). |
| `admin_tls` | table | — | `{ cert, key, client_ca }` for the admin listener. Requires a build with `--features tls` **and** `admin_listen` set; startup fails otherwise. `client_ca` enables mutual TLS. |
| `metrics_listen` | string | — | Dedicated listener for Prometheus `/metrics`, e.g. `"127.0.0.1:9184"`. Requires a binary built with `--features metrics` (every release archive and the container image have it). Since 0.3.0, setting it in a build without the feature is a configuration error at startup and under `hoike check`; earlier releases bound the port and answered every scrape with HTTP 503. See [Monitoring and Alerting](/0.3/operate/monitoring/). |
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

There are no built-in accounts. See [Admin API and RBAC](/0.3/deploy/admin-api/) for roles and login limits.

### Mode validation

`mode` determines which code paths are active:

* **`signer`** — reads revocation sources and produces ahu bundles. It still answers OCSP on `listen` (edges relay nonce-bearing requests to it), but is not meant to face relying parties.
* **`edge`** — serves pre-signed responses from bundles, holds **no** private keys.
* **`combined`** — runs both signer and edge in one process.

> **An unrecognised `mode` is not rejected in 0.3.2 and earlier.** Only the exact strings `signer` and `combined` turn signing on; every other value — including a typo such as `"signr"` — passes validation (`hoike check` prints `Config: OK` and echoes the string back as `Mode:`) and runs as a serving-only node that never produces a bundle. Read the `Mode:` line of `hoike check` after every config change.
>
> **Fixed on `main`, not yet released.** There the value must be `edge`, `signer` or `combined`, exact lowercase; anything else, `Signer` included, fails `hoike check` and `hoike serve`. Check your configuration for a mistyped mode before the next upgrade. See [Release Notes](/0.3/project/release-notes/#unreleased).

"Enclave" is not a fourth mode: an [air-gapped](/0.3/deploy/air-gap/) node is `mode = "edge"` with no management listeners configured.

hoike validates mode-specific constraints at startup. `signer` and `combined` require every `[[ca]]` to have both a `source` and a `signing_key`. `nonce_policy = "live"` is only meaningful where a signing key is present.

***

## `[crypto]` (0.3.1)

Added in 0.3.1; a 0.3.0 binary rejects an unknown `[crypto]` section. The
optional `[crypto]` section restricts which signature algorithms, key sizes and curves a signer
may use — profiles `compatibility` (default), `enterprise`, `high-assurance`,
`cnsa-1.0`, `pqc-only` and `cnsa-2.0`, with `minimum_rsa_bits`,
`allowed_curves` and `allow_sha1_certid` overrides. 0.3.1 also adds `key_id`
and `session_pool_size` to a PKCS#11 `[ca.signing_key]`. All of it is on
[Signature Algorithms and Crypto Policy](/0.3/deploy/crypto-policy/).

## `[storage]`

Paths and limits for bundle storage and persistent state.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `bundle_dir` | string | **required** | Directory where ahu bundles are stored. The signer writes here; the edge reads from here. |
| `state_db` | string | `"/var/lib/hoike/state"` | Path to the persistent state **directory**: `state.json` (epoch high-water marks, manifest digests, active snapshots), the `.writer.lock`, committed bundle snapshots under `generations/` and, on a directory-backed signer, the issuance mirror under `mirror/`. **It must survive restarts**, must be an absolute path in production, must not be shared between hosts, and must not be nested with `bundle_dir` — `hoike init-state` refuses a directory that already contains anything. See [Anti-Rollback Protection](/0.3/operate/anti-rollback/). |
| `seal_trust_anchors` | array of strings | — | Paths to DER/PEM CA certificates. A bundle seal is accepted if its signer certificate was **directly issued** by one of these anchors. |
| `seal_signer_pins` | array of strings | — | Paths to exact seal-signer certificates (PEM or DER). A seal is accepted if its certificate matches one of these byte for byte. |
| `seal_authorizations` | array of tables | `[]` | `[[storage.seal_authorizations]]` entries with `producer_id`, `issuer_key_hash`, and `signer_sha256` restricting which trusted signer may seal which scope. When any entry exists, every scope needs a matching one. |
| `allow_unauthenticated_bundles` | boolean | `false` | Explicitly permit **structure-only demo admission** of unsealed bundles. Takes effect only when no seal trust (`seal_trust_anchors`, `seal_signer_pins`) and no `seal_authorizations` are configured — it never bypasses configured trust. |

Bundle admission is **fail-closed**: with seal trust configured, every bundle must carry a seal that satisfies it. When no trust is configured at all, admission fails unless `allow_unauthenticated_bundles = true` is set explicitly, which enables structure-only demo admission (verify the manifest structure, trust nothing). Configured trust is never downgraded by this flag. Every edge that receives bundles from another machine must configure seal trust rather than rely on the demo escape hatch. See [Seal Trust Policy](/0.3/deploy/seal-trust/).

```toml
[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db   = "/var/lib/hoike/state"
```

> **Operational note:** Back up the whole `state_db` directory as one unit and restore it as one unit, to the same absolute path: the marks and the committed snapshots refer to each other. State is never created implicitly — run `hoike init-state` once — and is never reset to recover. The [Operations Runbook](/0.3/operate/runbook/backup-and-restore/) has the procedure.

> **State initialization:** Run `hoike init-state --config /path/to/hoike.toml` once to bootstrap the state directory **before** the first `hoike serve`. `serve` never creates state implicitly, and only one writer process may hold a given state directory at a time (enforced with an OS lock held for the process lifetime).

***

## `[gossip]`

SWIM gossip protocol settings for edge fleet coordination. Gossip provides membership tracking, generation announcements (new bundles), and urgent revocation notices. See [Gossip Configuration](/0.3/deploy/gossip/) for a deep dive.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `enabled` | boolean | `false` | Enable or disable gossip. Set to `false` for air-gap/enclave deployments. See [Air-Gap Deployments](/0.3/deploy/air-gap/). |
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

When gossip is disabled, bundles must be delivered out-of-band (removable media, admin API upload, or a scheduled file copy). See [Air-Gap Deployments](/0.3/deploy/air-gap/).

***

## `[[ca]]`

Each `[[ca]]` section configures one CA whose certificates this responder handles. hoike supports multiple `[[ca]]` sections for multi-CA deployments. Requests are routed to the correct CA by `issuerKeyHash` (and `issuerNameHash`) lookup. See [Multi-CA Routing](/0.3/deploy/multi-ca/).

### Identity and routing

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `label` | string | **required** | Unique, non-empty label for this CA. Used in logs, metrics, and bundle filenames, so it may not be `.`, `..`, or contain `/` or `\`. |
| `bundle_file` | string | — | Explicit path to this CA's ahu bundle. When omitted, the edge locates the bundle within `bundle_dir` by `label`. |
| `issuer_name_hash` | string (hex) | — | **Do not set.** Parsed and never used in 0.3.2 and earlier: it restricts nothing. On `main`, not yet released, a configuration that sets it is refused. |
| `issuer_key_hash` | string (hex) | — | **Do not set.** As `issuer_name_hash`. |
| `source` | table | required for signer/combined | Revocation data source. See [Source types](#source-types). |

A CA is routed by the issuer hashes in its admitted bundle's manifest, and by
nothing in this table. To restrict which producer and seal signer may supply
a CA's scope, use `[[storage.seal_authorizations]]`
([Seal Trust](/0.3/deploy/seal-trust/)), which is enforced when a bundle is admitted.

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
type        = "pkcs11"
module      = "/usr/lib/libCryptoki2_64.so"   # Vendor PKCS#11 library
token_label = "hoike-partition"                # Token/partition name
key_label   = "ocsp-signing"                   # CKA_LABEL of the signing key
pin_env     = "HOIKE_HSM_PIN"                  # Read PIN from env var
# Set pin_env (or pin); the server never prompts and fails without one
```

**Demo key** (testing only — refuses to run in production intent):

```toml
[ca.signing_key]
type = "demo"
```

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `sig_alg` | string | `"ecdsa-p256"` | Signature algorithm: `"ecdsa-p256"`, `"ecdsa-p384"`, `"ecdsa-p521"`, `"rsa-pkcs1-sha256\|384\|512"`, `"rsa-pss-sha256\|384\|512"`, `"ml-dsa-44"`, `"ml-dsa-65"`, or `"ml-dsa-87"`. Any other value is a startup error, and the signing key's type must match. `nonce_policy = "live"` works with every algorithm on file and PKCS#11 keys. (0.3.0 accepted only `ecdsa-p256` and ML-DSA, and signed live responses with P-256 only.) See [Signature Algorithms and Crypto Policy](/0.3/deploy/crypto-policy/). |
| `responder_cert` | string | — | Path to the delegated OCSP signing certificate (DER or PEM). Embedded in each `BasicOCSPResponse.certs` per RFC 9919 §3.2.2. When set, `ResponderID` uses the cert's SPKI key hash. |
| `seal_key` | string | — | Path to the CMS bundle-seal signing key, a PKCS#8 PEM or DER file. ECDSA P-256, and since 0.3.2 also ML-DSA-44/65/87 or RSA (2048–8192 bits), detected from the file. The seal key is always a file, whatever the signing key's backend. **Paired with `seal_cert`**: the pair is mandatory for production (file or PKCS#11) signing keys and must be cryptographically distinct from the OCSP signing key — a domain-separated separation proof is enforced, so pointing both at the same key via different paths or symlinks is rejected. Demo signing may omit both (a distinct ephemeral pair is generated); configuring exactly one of the two is always an error. See [Seal Trust Policy](/0.3/deploy/seal-trust/). |
| `seal_cert` | string | — | Path to the seal signer's certificate (PEM or DER). Required together with `seal_key`. The key/cert pair is proven with a real CMS preflight seal on every load, so a mismatched or expired replacement fails closed before publication. |
| `seal_alg` | string | from the key | **Since 0.3.2.** The seal algorithm: `ecdsa-p256`, `rsa-pss-sha256\|384\|512`, `rsa-pkcs1-sha256\|384\|512` or `ml-dsa-44\|65\|87`. Only an RSA key has a choice: it seals with `rsa-pss-sha256` unless this names another form. For P-256 and ML-DSA the key decides and the setting can be omitted. A value that does not fit the key fails `hoike check` and the signing pass. `[crypto] policy` applies to the result. See [CMS Seals](/0.3/evaluate/cms-seals/#supported-seal-algorithms). |

### CertID compatibility

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `certid_compat` | string | `"dual"` | CertID hash coverage baked into produced bundles. `"dual"` indexes each response by **both** SHA-256 and SHA-1 `issuerKeyHash` (for clients that still send SHA-1) — this doubles the manifest entry count. `"sha256"` indexes by SHA-256 only; `"sha1"` by SHA-1 only (not recommended). Any other value is a startup error. **Keep `"dual"` unless every relying party is known to send SHA-256 CertIDs:** OpenSSL, NSS, Go and Java send SHA-1 by default and are answered `unauthorized` by a `"sha256"` bundle — see [Client Interoperability](/0.3/evaluate/client-interop/). |

### Nonce handling

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `nonce_policy` | string | `"ignore"` | `"ignore"` omits the nonce from responses (appropriate for pre-signed). `"forward"` proxies nonce-bearing requests to a signer. `"live"` signs a fresh response with the client's nonce on every request (needs a signing key). See [Nonce Policies](/0.3/deploy/nonce-policies/). |
| `forward_to` | string | — | URL of the signer to forward nonce-bearing requests to. **Required** when `nonce_policy = "forward"`. Must be `https://` unless `forward_insecure` is set; redirects are not followed. |
| `forward_insecure` | boolean | `false` | Permit an `http://` `forward_to` target. Lab use only; logged at startup. |
| `forward_ca` | string | — | PEM CA bundle that becomes the forwarding client's **only** root set for this CA's `forward_to` target — the bundled WebPKI roots are disabled while hostname and validity checks are kept. Must parse to at least one certificate: an unreadable, empty, or malformed file fails startup and `hoike check`, as does combining `forward_ca` with a non-HTTPS `forward_to`. Without `forward_ca`, the target is validated against the WebPKI roots bundled with hoike — **never** the operating-system trust store. |

### Timing and batch production

All timing keys are **integer seconds**, matching `session_ttl_secs`.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `validity_secs` | integer | `86400` | Response validity window (`nextUpdate − thisUpdate`), in seconds. Determines how long a cached response remains valid. |
| `batch_interval` | integer | `3600` | How often (seconds) the signer produces a new batch. With a directory source the **signer outage budget** is roughly `validity_secs − batch_interval`: if the signer is down longer, edges begin serving expired responses. With a CRL source the budget counts from the CRL's `thisUpdate` instead — see the [Operations Runbook](/0.3/operate/runbook/outage-budget/). |
| `jitter_secs` | integer | `7200` | Upper bound of the per-certificate jitter (deterministic, derived from a hash of the serial) added to `nextUpdate` so a fleet's responses do not all expire simultaneously (thundering-herd avoidance). Bounded by the source's own `nextUpdate`. |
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

Only complete, direct CRLs signed with ECDSA P-256, RSA PKCS#1 v1.5 (SHA-256/384/512), or ML-DSA are accepted. CRL sources carry no per-certificate expiry, so `archive_cutoff_secs` has no effect on them. See [Revocation Sources](/0.3/deploy/revocation-sources/).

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
| `tls` | string | `"ldaps"`, `"starttls"`, or `"none"`. **The default is `"none"`** (kept for backward compatibility), which sends the bind DN and password and every certificate record **in cleartext**. Set `ldaps` or `starttls` explicitly in production; StartTLS upgrades before the bind. `hoike check` reports the effective posture under the trusted-channel section. |
| `ca_cert` | string | PEM CA bundle used to validate the directory server's certificate instead of the system roots. |
| `feed` | string | Change feed: `"changelog"` (default), `"timestamp"`, `"syncrepl"`, or `"fullpoll"`. See [Revocation Sources](/0.3/deploy/revocation-sources/). |
| `reconcile_secs` | integer | Full-poll reconciliation bound. Required for `completeness = "authoritative-complete"` on the `timestamp` feed, whose delete visibility depends on it; accepted but unused by the other feeds in this build. |
| `mirror_backend` | string | `"sqlite"` (default) or `"postgres"` / `"mariadb"` with the matching build feature. |
| `mirror_dsn_env` | string | Env var **name** holding the SQL DSN; required for non-sqlite backends. The DSN needs an explicit TLS decision — see [Revocation Sources](/0.3/deploy/revocation-sources/). |

This source synchronizes the certificate repository into the signer's [issuance mirror](/0.3/evaluate/issuance-mirror/) through the configured change feed. It enumerates all issued certificates, supplies each certificate's `notAfter` (enabling `archive_cutoff_secs`), and — after a proven complete refresh — enables `authoritative-complete` bundles.

### Key rotation

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `key_rotation.renew_before_days` | integer | `7` | Days before cert expiry to trigger a rotation warning. |
| `key_rotation.check_interval_hours` | integer | `1` | **Parsed but not used in 0.3.2 and earlier** — setting it changes nothing. The certificate is checked before startup and before every generation pass, so the effective cadence is `batch_interval`. Fixed on `main`, not yet released: there it sets how often the certificate is checked between passes, and `0` is refused. |
| `key_rotation.rotation_command` | string | — | Shell command to execute when rotation is needed. Run as `sh -c "<command>"` with no arguments added — write the CA label, paths and anything else the script needs into the command string. |

```toml
[ca.key_rotation]
renew_before_days = 7
rotation_command  = "/usr/local/bin/renew-ocsp-cert.sh"
```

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

***

## Validation rules

hoike validates the configuration at startup (and under `hoike check`) and exits with a descriptive error if any rule is violated. Beyond `deny_unknown_fields` (any unknown key fails), the enforced rules are:

| Rule | Error (abridged) |
|------|------------------|
| Unknown key in any table (`deny_unknown_fields`) — including the removed `storage.max_chain` | *unknown field …* — configs still setting `max_chain` fail to parse |
| `admin_tls` or `metrics_tls` set on a binary built without `--features tls` | *TLS configured but this binary was built without the tls feature* |
| `admin_tls` set without `admin_listen` | *admin_tls requires admin_listen; refusing plaintext management fallback* |
| `metrics_tls` set without `metrics_listen` | *metrics_tls requires metrics_listen* |
| `metrics_listen` set on a binary built without `--features metrics` (since 0.3.0) | *metrics_listen configured but this binary was built without the metrics feature …* |
| `gossip.enabled` with a non-empty `peer_keys` | *replace gossip.peer_keys with peer_identities …* |
| Invalid `gossip.auth_mode` | *gossip.auth_mode must be "required" or "permissive" …* |
| `gossip` enabled with `auth_mode = "required"` but no `identity_key` | *gossip auth_mode "required" needs gossip.identity_key …* |
| Empty, reserved, path-bearing, or duplicate `label` | *CA labels must be unique nonempty file names* |
| `forward_to` not `https://` (and not `forward_insecure` + `http://`) | *forward_to requires https:// (or explicit forward_insecure for http://)* |
| `forward_ca` unreadable, empty, or malformed — or set with a non-HTTPS `forward_to` | fails startup and `hoike check` |
| Invalid `sig_alg` | *has invalid sig_alg … — expected one of: …* (0.3.0 listed only `ecdsa-p256` and the three ML-DSA names) |
| ML-DSA `sig_alg` with `nonce_policy = "live"` and a demo key | *nonce_policy=live with … requires a file-based or PKCS#11 signing key (the demo live key is ecdsa-p256 only)*. 0.3.0 refused ML-DSA live signing with every key. |
| `seal_key` or `seal_cert` configured without the other | *seal_key and seal_cert must be configured together — a half-configured seal pair is always an error* |
| Invalid `seal_alg` (0.3.2) | *has invalid seal_alg … — expected one of: …* |
| `seal_alg` without `seal_key` (0.3.2) | *seal_alg is set but no seal_key is configured — it selects the algorithm of a configured seal key* |
| Production (file/PKCS#11) `signing_key` without the `seal_key` + `seal_cert` pair | *production signing requires a persistent seal_key and seal_cert pair …* |
| Invalid `certid_compat` | *invalid certid_compat … expected one of: dual, sha256, sha1* |
| `max_age_fraction` outside `(0, 1]` | *invalid max_age_fraction … must be in the range (0, 1]* |
| signer/combined `[[ca]]` missing `source` | *has no source configured, required for … mode* |
| signer/combined `[[ca]]` missing `signing_key` | *has no signing_key configured, required for … mode* |
| signer/combined with no `[[ca]]` | *… mode requires at least one \[\[ca]] with a source* |

Bundle admission adds one more fail-closed rule at load time (startup, hot reload, recovery, `hoike check`, and `hoike import` share a single authenticated admission path): with no seal trust and no `seal_authorizations` configured, bundles are only admitted when `storage.allow_unauthenticated_bundles = true` (structure-only demo admission). Configured trust never downgrades.

***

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
validity_secs  = 86400           # 24h window, counted from the source's thisUpdate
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

***

## Environment variables

hoike reads exactly three config-named values from the environment, all secrets that should not be written to the config file:

| Config key | Environment variable |
|------------|---------------------|
| `signing_key.pin_env` | the variable it names, holding the HSM PIN |
| `source.bind_password_env` | the variable it names, holding the directory bind password |
| `source.mirror_dsn_env` | the variable it names, holding the SQL mirror DSN (non-SQLite backends only) |

Under the shipped systemd units these go in the optional environment file (`/etc/hoike/signer.env` or `/etc/hoike/hoike.env`), not on the command line.

Serving nodes also honor one process-level environment variable:

| Variable | Default | Purpose |
|----------|---------|---------|
| `HOIKE_RELOAD_INTERVAL_SECS` | `15` | Seconds between hot-reload polls of the bundle directory on serving-only (`edge`) nodes. See [Edge Mode](/0.3/deploy/edge/#hot-reload). |

No other configuration key can be set or overridden from the environment. For per-instance settings in containers, template the config file or mount an instance-specific `hoike.toml`.
