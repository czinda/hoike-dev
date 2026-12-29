---
title: "Configuration Reference"
description: "hoike is configured with a single TOML file, loaded once at startup. The default path is /etc/hoike/hoike.toml; override it with --config:"
---

hoike is configured with a single TOML file, loaded once at startup. The default path is `/etc/hoike/hoike.toml`; override it with `--config`:

```sh
hoike serve --config /path/to/hoike.toml
```

Configuration is read from the file only — there is **no** environment-variable layering or `HOIKE_*` override mechanism for config keys. The only values that may come from the environment are secrets named *by* the config: the HSM PIN (`signing_key.pin_env`), the directory bind password (`source.bind_password_env`), the SQL mirror DSN (`source.mirror_dsn_env`) and, since 0.4.0, the bind password for a CRL fetched over LDAP (`source.ldap_bind_password_env`) and the signer lease DSN (`signer.lease.dsn_env`). Each names an environment variable to read; no other key has an environment override. Two process-level environment variables are also honored: `HOIKE_RELOAD_INTERVAL_SECS`, the bundle hot-reload poll interval, and `HOIKE_URGENT_POLL_SECS`, the signer's urgent-revocation poll interval (see [Environment variables](#environment-variables)).

Every table below is parsed with `deny_unknown_fields`: an unrecognized or misspelled key is a **hard startup error**, not a silently ignored value. Run `hoike check --config <file>` to validate a file before deploying it.

0.4.0 adds the [`[signer]`](#signer), [`[signer.lease]`](#signerlease), [`[audit]`](#audit) and [`[gossip.pull]`](#gossippull) tables and a number of keys in the existing ones. Every new feature is off until it is configured. A 0.3.2 binary rejects all of them as unknown keys.

---

## `[server]`

Top-level server settings that control the process mode, listener, and request limits.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `mode` | string | `"edge"` | Operating mode: `"signer"`, `"edge"`, or `"combined"`. See [Signer](/deploy/signer/), [Edge](/deploy/edge/), and [Combined](/deploy/combined/) mode pages. |
| `listen` | string | `"0.0.0.0:2560"` | Socket address for the plaintext OCSP HTTP listener. Port 2560 is the IANA-assigned port for OCSP over HTTP. The OCSP data plane is plaintext by design — every response is signed end to end. |
| `max_request` | integer | `8192` | Maximum OCSP request body size in bytes. Protects against oversized or malformed requests. |
| `multi_certid` | string | `"first"` | **Since 0.4.0.** What happens to an OCSP request that carries more than one `CertID`. `"first"` answers for the first and ignores the rest, which is what every earlier release did. `"reject"` answers `malformedRequest`, including for a request that `nonce_policy = "forward"` would otherwise send upstream. Either way the request is counted in `hoike_requests_multi_certid_total{ca,handling}` and logged at most once every ten seconds. Exact lowercase; any other value is a startup error. |
| `publish_bundles` | boolean | `false` | **Since 0.4.0.** Serve the bundles this node holds at `GET /.well-known/ahu/…` on the OCSP listener, for other nodes to pull. Unauthenticated: a bundle is public, sealed data. At most 8 transfers at once. See [Bundle retrieval routes](#bundle-retrieval-routes). |
| `admin_listen` | string | — | Dedicated listener for the admin API and web UI, e.g. `"127.0.0.1:2561"`. When unset the admin API rides `listen` for backward compatibility and `hoike check` warns. See [TLS and Mutual TLS](/deploy/tls/). |
| `admin_tls` | table | — | `{ cert, key, client_ca }` for the admin listener. Requires a build with `--features tls` **and** `admin_listen` set; startup fails otherwise. `client_ca` enables mutual TLS. |
| `metrics_listen` | string | — | Dedicated listener for Prometheus `/metrics`, e.g. `"127.0.0.1:9184"`. Requires a binary built with `--features metrics` (every release archive and the container image have it). Since 0.3.0, setting it in a build without the feature is a configuration error at startup and under `hoike check`; earlier releases bound the port and answered every scrape with HTTP 503. See [Monitoring and Alerting](/operate/monitoring/). |
| `metrics_tls` | table | — | `{ cert, key, client_ca }` for the metrics listener. Requires `--features tls` and `metrics_listen`. |
| `health_listen` | string | — | **Since 0.4.0.** Dedicated plain-HTTP listener for the health probes, e.g. `"127.0.0.1:2563"`: `GET /healthz` and `GET /readyz`. Needs no build feature and has no authentication. The same two routes are also on `metrics_listen`, and never on the OCSP port. See [Health probes](#health-probes). |
| `admin` | table | — | Operator accounts and session settings; see [`[server.admin]`](#serveradmin). |
| `webui` | table | — | `{ static_dir }` to serve the web UI from a directory instead of the embedded build (`--features embed-webui`). Omit to disable the UI. |

```toml
[server]
mode           = "edge"
listen         = "0.0.0.0:2560"
max_request    = 8192
admin_listen   = "127.0.0.1:2561"
metrics_listen = "127.0.0.1:9184"
health_listen  = "127.0.0.1:2563"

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

There are no built-in accounts. See [Admin API and RBAC](/deploy/admin-api/) for roles and login limits.

### Health probes

Since 0.4.0. `health_listen` opens a listener with two routes, in every build. They are also served on `metrics_listen`.

| Route | 200 means | Otherwise |
|-------|-----------|-----------|
| `GET /healthz` | The process is serving HTTP. Body `ok`. | No answer. |
| `GET /readyz` | Every configured CA has a bundle loaded and the clock is inside its validity window. | `503`, with the reason for each CA. |

The `/readyz` body is JSON either way:

```json
{"ready":false,"cas":[{"ca":"issuing-ca","state":"expired","valid_until":1797800000}]}
```

`state` is `ready`, `expired`, `not_yet_valid` (clock skew, or a post-dated generation) or `no_bundle`. `valid_until` is the end of the loaded bundle's validity window in Unix seconds, `null` without a bundle. A node past its bundle's `nextUpdate` keeps answering OCSP with responses clients reject as stale; `/readyz` is what lets a load balancer take it out of rotation. Readiness does not say the bundle is the newest one. Do not point a liveness probe at `/readyz`: restarting a node does not give it a fresh bundle. See [Monitoring and Alerting](/operate/monitoring/).

### Bundle retrieval routes

Since 0.4.0. With `publish_bundles = true` the OCSP listener also answers:

| Route | Serves |
|-------|--------|
| `GET /.well-known/ahu/<label>.ahu` | The bundle this node serves for that CA now. `Cache-Control: no-cache`. |
| `GET /.well-known/ahu/by-digest/<manifest SHA-256 hex>` | The bundle whose manifest has that digest. This is the URL a generation announcement carries. Immutable. |
| `GET /.well-known/ahu/delta/<manifest SHA-256 hex>` | The delta this node holds that produces the bundle with that manifest digest (`<label>.delta.ahu` beside the CA's bundle), or `404`. |

The media type is `application/vnd.hoike.ahu`. The two bundle routes send an `ETag`, honour `If-None-Match`, and accept a single byte range. A ninth concurrent transfer is answered `503` with `Retry-After: 5`. What is sent is the committed snapshot under `state_db/generations/`, not the file in `bundle_dir`. There is a concurrency cap and no per-client rate limit; each transfer holds a whole bundle in memory. Pulling is configured under [`[gossip.pull]`](#gossippull).

### Mode validation

`mode` determines which code paths are active:

- **`signer`** — reads revocation sources and produces ahu bundles. It still answers OCSP on `listen` (edges relay nonce-bearing requests to it), but is not meant to face relying parties.
- **`edge`** — serves pre-signed responses from bundles, holds **no** private keys.
- **`combined`** — runs both signer and edge in one process.

The value must be `edge`, `signer` or `combined`, exact lowercase. Anything else, `Signer` included, fails `hoike check` and `hoike serve` with `invalid server.mode "signr" — expected one of: edge, signer, combined (exact lowercase)`. `hoike check` prints what the mode implies on its `Mode:` line (`produces bundles: yes` or `produces bundles: no, holds no signing key`).

> **Upgrading from 0.3.2 or earlier.** Those releases did not reject an unrecognised `mode`: a typo such as `"signr"` passed validation and ran as a serving-only node that never produced a bundle. A configuration with a mistyped mode now stops the node. Run the 0.4.0 `hoike check` on every node before upgrading it. See [Release Notes](/project/release-notes/#040--2026-12-28).

"Enclave" is not a fourth mode: an [air-gapped](/deploy/air-gap/) node is `mode = "edge"` with no management listeners configured.

hoike validates mode-specific constraints at startup. `signer` and `combined` require every `[[ca]]` to have both a `source` and a `signing_key`. `nonce_policy = "live"` is only meaningful where a signing key is present. Any `[signer]` setting on an `edge` node is a startup error.

Since 0.4.0 a `combined` node whose first signing pass fails keeps serving the generation it has and retries at the next `batch_interval`; 0.3.2 and earlier exited. A `signer` still exits, as does a combined node with no loadable generation.

---

## `[signer]`

Since 0.4.0. Settings for running more than one signer host for a CA, for signer and combined nodes only. Omitted, the node is an active signer that reports a second signer and keeps signing. See [Signer Mode](/deploy/signer/) and the [Operations Runbook](/operate/runbook/steady-state/).

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `standby` | boolean | `false` | Start without signing. The node loads and checks everything a signing pass needs, follows the bundles delivered to its bundle directory as an edge does, and signs nothing (at startup, on schedule, on a new revocation or on demand) until an administrator calls `POST /api/admin/signer/activate`, or it is restarted without this setting. A standby needs a bundle to start from. |
| `on_foreign_signer` | string | `"alert"` | What to do when another node announces a generation for a CA this node signs, ahead of or forked from its own. `"alert"` logs it, writes the audit event `foreign_signer_seen`, counts it in `hoike_signer_foreign_generation_total{ca}` and keeps signing. `"stall"` does the same and stops signing until the node is activated again. `"stall"` needs gossip enabled. Exact lowercase; any other value is a startup error. |
| `chain_generations` | boolean | `false` | Put the digest of the previous generation's manifest in every generation, so an edge refuses a next-epoch generation built on a different predecessor. **Upgrade every edge before switching it on**: readers from 0.3.2 and earlier refuse every chained generation after one they missed. |
| `sign_threads` | integer | `1` | Threads that sign responses in a pass, for scheduled, on-demand and delta passes. Unset, `0` or `1` signs on one thread. The bundle does not depend on the thread count. With a PKCS#11 key the session pool (`session_pool_size`) bounds the useful count. |
| `lease` | table | — | Hold a lease in a shared database before signing; see [`[signer.lease]`](#signerlease). |

```toml
[signer]
standby           = true      # sign nothing until activated
on_foreign_signer = "stall"   # or "alert" (default); "stall" needs gossip
chain_generations = false     # true only after every edge is upgraded
sign_threads      = 8
```

Without a lease there is no election: one signer is active because an operator made it so, and proving the old signer is stopped before activating a standby is the operator's step.

### `[signer.lease]`

Since 0.4.0. With a lease, several signer hosts for a CA all run as active signers and one row per CA in a shared database decides which one signs. The database hands out every epoch and clears every sealed bundle for publication, to the current holder only, so a signer that was paused or partitioned past its lease discards the bundle it signed. Needs a build with `--features mirror-postgres` or `mirror-mariadb`; a build without the feature refuses to start with this table.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `backend` | string | **required** | `"postgres"` or `"mariadb"`. SQLite is refused: a lease is shared between hosts. |
| `dsn_env` | string | **required** | The **name** of the environment variable holding the DSN. The DSN itself never appears in configuration. It follows the SQL mirror's TLS rules (see [Revocation Sources](/deploy/revocation-sources/)). |
| `tls_ca` | string | — | PEM bundle the database server's certificate must chain to. |
| `tls_cert` | string | — | PEM client certificate. Set together with `tls_key`. |
| `tls_key` | string | — | PEM private key for `tls_cert`. |
| `holder` | string | `gossip.node_name` | This node's name in the lease. Must be unique per signer host, non-empty and at most 128 bytes. Required when there is no `[gossip]` table to take a name from. |
| `ttl_secs` | integer | `60` | How long a grant lasts without being renewed, 15 to 3600. A node renews every third of this. |
| `margin_secs` | integer | `15` | How long before its own deadline a node stops relying on the lease. 1 to a third of `ttl_secs`. |

```toml
[signer.lease]
backend     = "postgres"
dsn_env     = "HOIKE_LEASE_DSN"
tls_ca      = "/etc/hoike/lease-ca.pem"
holder      = "signer-1"
ttl_secs    = 60
margin_secs = 15
```

A node without the lease behaves like a standby (state `no_lease`) and signs a whole generation the moment it gains it. An unplanned takeover takes up to `ttl_secs` plus one renewal interval, 80 seconds with the defaults. `POST /api/admin/signer/release` hands the lease over on purpose. `signer.standby = true` still means "do not compete".

**The lease database becomes a signing dependency.** While it is unreachable no signer signs; serving is unaffected. It must not lose acknowledged writes on failover, and its clock must not jump. Upstream has tested the lease with two signer processes on one host against single PostgreSQL and MariaDB servers: no clustered or managed database, no database failover and no real network partition.

---

## `[audit]`

Since 0.4.0. A second copy of every audit event in a file of its own: one JSON record per line, each carrying a sequence number and the SHA-256 of the line before, whatever `RUST_LOG` says. Omitted, audit events go to the diagnostic stream only, as in earlier releases. `hoike audit verify` checks the file. See [Audit Logging](/operate/audit-logging/).

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `path` | string | **required** | The file to append to. Created if absent; its directory must exist. A node that cannot open it does not start. |
| `checkpoint_key` | string | — | Path to an Ed25519 PKCS#8 private key. With it the node writes `audit_checkpoint` records, each signing for every record before it: one at each start, then at most `checkpoint_secs` after a record that has none over it. It must be a key for this and nothing else; the gossip identity key is refused. |
| `checkpoint_secs` | integer | `300` | The longest that records wait for a checkpoint. `0` is a configuration error. |
| `journal` | boolean | `false` | Also hand every record to journald under the identifier `hoike-audit`, to be forwarded off the host (for example by `systemd-journal-upload`). hoike opens no connection itself. A node told to use journald and finding no journald socket does not start. |

```toml
[audit]
path           = "/var/log/hoike/audit.jsonl"
checkpoint_key = "/etc/hoike/audit-checkpoint.key"
journal        = true
```

A write that fails after startup loses that record from the file; the node keeps serving and counts it in `hoike_audit_log_write_failures_total`. The chain alone does not show a file cut short or written again from the start: that takes a head kept elsewhere (`hoike audit verify --expect-head`) or the journald copy. The checkpoint key is a file the node reads, so it does not hold against someone who can run as the service account or as root.

---

## `[crypto]` (0.3.1)

Added in 0.3.1; a 0.3.0 binary rejects an unknown `[crypto]` section. The
optional `[crypto]` section restricts which signature algorithms, key sizes and curves a signer
may use — profiles `compatibility` (default), `enterprise`, `high-assurance`,
`cnsa-1.0`, `pqc-only` and `cnsa-2.0`, with `minimum_rsa_bits`,
`allowed_curves` and `allow_sha1_certid` overrides. 0.3.1 also adds `key_id`
and `session_pool_size` to a PKCS#11 `[ca.signing_key]`. All of it is on
[Signature Algorithms and Crypto Policy](/deploy/crypto-policy/).

## `[storage]`

Paths and limits for bundle storage and persistent state.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `bundle_dir` | string | **required** | Directory where ahu bundles are stored. The signer writes here; the edge reads from here. |
| `state_db` | string | `"/var/lib/hoike/state"` | Path to the persistent state **directory**: `state.json` (epoch high-water marks, manifest digests, active snapshots), the `.writer.lock`, committed bundle snapshots under `generations/` and, on a directory-backed signer, the issuance mirror under `mirror/`. **It must survive restarts**, must be an absolute path in production, must not be shared between hosts, and must not be nested with `bundle_dir` — `hoike init-state` refuses a directory that already contains anything. See [Anti-Rollback Protection](/operate/anti-rollback/). |
| `seal_trust_anchors` | array of strings | — | Paths to DER/PEM CA certificates. A bundle seal is accepted if its signer certificate was **directly issued** by one of these anchors. |
| `seal_signer_pins` | array of strings | — | Paths to exact seal-signer certificates (PEM or DER). A seal is accepted if its certificate matches one of these byte for byte. |
| `seal_authorizations` | array of tables | `[]` | `[[storage.seal_authorizations]]` entries with `producer_id`, `issuer_key_hash`, and `signer_sha256` restricting which trusted signer may seal which scope. When any entry exists, every scope needs a matching one. |
| `allow_unauthenticated_bundles` | boolean | `false` | Explicitly permit **structure-only demo admission** of unsealed bundles. Takes effect only when no seal trust (`seal_trust_anchors`, `seal_signer_pins`) and no `seal_authorizations` are configured — it never bypasses configured trust. |

Bundle admission is **fail-closed**: with seal trust configured, every bundle must carry a seal that satisfies it. When no trust is configured at all, admission fails unless `allow_unauthenticated_bundles = true` is set explicitly, which enables structure-only demo admission (verify the manifest structure, trust nothing). Configured trust is never downgraded by this flag. Every edge that receives bundles from another machine must configure seal trust rather than rely on the demo escape hatch. See [Seal Trust Policy](/deploy/seal-trust/).

```toml
[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db   = "/var/lib/hoike/state"
```

> **Operational note:** Back up the whole `state_db` directory as one unit and restore it as one unit, to the same absolute path: the marks and the committed snapshots refer to each other. State is never created implicitly — run `hoike init-state` once — and is never reset to recover. The [Operations Runbook](/operate/runbook/backup-and-restore/) has the procedure.

> **State initialization:** Run `hoike init-state --config /path/to/hoike.toml` once to bootstrap the state directory **before** the first `hoike serve`. `serve` never creates state implicitly, and only one writer process may hold a given state directory at a time (enforced with an OS lock held for the process lifetime).

---

## `[gossip]`

SWIM gossip protocol settings for edge fleet coordination. Gossip provides membership tracking, generation announcements (new bundles), and urgent revocation notices. See [Gossip Configuration](/deploy/gossip/) for a deep dive.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `enabled` | boolean | `false` | Enable or disable gossip. Set to `false` for air-gap/enclave deployments. See [Air-Gap Deployments](/deploy/air-gap/). |
| `bind` | string | `"0.0.0.0:7946"` | UDP/TCP address for the SWIM protocol listener. |
| `seeds` | array of strings | `[]` | Initial seed nodes for cluster join. Format: `"hostname:port"`. |
| `auth_mode` | string | `"required"` | Inbound broadcast authentication policy. `"required"` drops unsigned, unknown, or forged broadcasts; `"permissive"` is the rollout mode that still accepts unsigned legacy broadcasts while verifying signed ones. Any other value is a startup error. |
| `identity_key` | string | — | Path to this node's Ed25519 PKCS#8 private key, used to sign outbound generation and urgent-revocation broadcasts. **Required** when gossip is enabled with `auth_mode = "required"`; optional during a permissive rollout. |
| `peer_identities` | table | `{}` | Map of peer `node_name` → path of that peer's Ed25519 public key (named-origin authorization). Broadcasts are verified against the key filed under the origin they claim. |
| `peer_keys` | array | — | **Rejected.** A non-empty value fails startup with an error directing you to `peer_identities`. |
| `node_name` | string | `$HOSTNAME` or `"hoike-node"` | Node identifier used in membership and as the key in peers' `peer_identities` maps. Must be unique in the fleet. |
| `advertise_bundle_url` | string | — | **Since 0.4.0.** The base URL other nodes fetch this node's bundles from, for example `"https://ocsp-1.example"`: `http://` or `https://`, host and optional port, with no path, query or credentials. When set, every generation this node announces carries `<base>/.well-known/ahu/by-digest/<manifest digest>`. Needs `server.publish_bundles = true` and `enabled = true`. |
| `reannounce_secs` | integer | `300` | **Since 0.4.0.** How often this node announces the generations it holds. The fleet view is built from these announcements, and a node that was down catches up from them. |
| `pull` | table | — | **Since 0.4.0.** Fetch and install the generations other nodes announce; see [`[gossip.pull]`](#gossippull). |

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

Since 0.4.0 every gossip node announces what it holds every `reannounce_secs`, with a URL only when it advertises one. Announcements carry a time, and a receiver drops one dated more than an hour back or five minutes ahead. Nodes on 0.3.2 interoperate: their undated announcements are handled as before.

### `[gossip.pull]`

Since 0.4.0. Pull-on-announce: a node fetches a generation a peer announces when it is newer than the one it holds for that CA, checks that the bytes are the announced manifest, and installs them with the same admission `hoike import` performs (seal trust, scope authorization, rollback and continuity). Off by default.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `enabled` | boolean | `false` | Turn pulling on. Needs `gossip.enabled = true`. |
| `allowed_hosts` | array of strings | **required when enabled** | The hosts a bundle may be fetched from, as `host` or `host:port`, exactly as they appear in the announced URL. A URL on any other host is not requested. This is the security boundary of the fetch: gossip membership is not authenticated, so the list is never derived from it. |
| `max_bundle_bytes` | integer | **required when enabled** | The largest bundle this node will download, in bytes. There is no default. The download is held in memory. |
| `insecure` | boolean | `false` | Allow `http://` URLs. The seal authenticates the bundle either way; TLS keeps the transfer private and the peer identified. Cannot be combined with `ca_cert`. |
| `ca_cert` | string | — | PEM roots for `https://` peers, replacing the public web roots. |
| `timeout_secs` | integer | `120` | Whole-transfer timeout. At least 1. |
| `anti_entropy_secs` | integer | `300` | How often this node compares what peers have announced with what it holds and fetches anything it is behind on. At least 1. |
| `jitter_secs` | integer | `5` | Upper bound of the random delay before an announced generation is fetched, so a fleet does not arrive at one node together. Not applied to an urgent revocation. |

```toml
[server]
publish_bundles = true

[gossip]
advertise_bundle_url = "https://edge-01.pki.example"

[gossip.pull]
enabled          = true
allowed_hosts    = ["signer-1.pki.example", "edge-02.pki.example"]
max_bundle_bytes = 268435456
ca_cert          = "/etc/hoike/fleet-ca.pem"
```

Only `http(s)` URLs under `/.well-known/ahu/` are fetched; redirects are not followed and no proxy is used. A failing host is left alone for 30 seconds, doubling to 10 minutes. An active signer never pulls; a standby signer, and a signer without the lease, pulls like an edge. Limits upstream states: a node's first bundle still arrives by file or `hoike import`; one download at a time, with no resume; a late node catches up from repeated announcements (kept for an hour), not from a catalog. Pull has been tested between processes on one host over `http://`; the TLS fetch path and a real network are not exercised. See [Gossip Configuration](/deploy/gossip/).

### Disabling gossip

For air-gap or single-node deployments, disable gossip entirely:

```toml
[gossip]
enabled = false
```

When gossip is disabled, or enabled without `[gossip.pull]`, bundles must be delivered out-of-band (removable media, admin API upload, or a scheduled file copy). See [Air-Gap Deployments](/deploy/air-gap/).

---

## `[[ca]]`

Each `[[ca]]` section configures one CA whose certificates this responder handles. hoike supports multiple `[[ca]]` sections for multi-CA deployments. Requests are routed to the correct CA by `issuerKeyHash` (and `issuerNameHash`) lookup. See [Multi-CA Routing](/deploy/multi-ca/).

### Identity and routing

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `label` | string | **required** | Unique, non-empty label for this CA. Used in logs, metrics, and bundle filenames, so it may not be `.`, `..`, or contain `/` or `\`. |
| `bundle_file` | string | — | Explicit path to this CA's ahu bundle. When omitted, the edge locates the bundle within `bundle_dir` by `label`. |
| `issuer_name_hash` | — | — | **Removed in 0.4.0; a configuration that sets it is refused**, whatever the value, by `hoike check`, `hoike serve` and reload. The error points at `[[storage.seal_authorizations]]`. 0.3.2 and earlier parsed it and never used it, so deleting the line changes nothing about routing. |
| `issuer_key_hash` | — | — | **Removed in 0.4.0.** As `issuer_name_hash`. (`issuer_key_hash` inside `[[storage.seal_authorizations]]` is a different setting and stays.) |
| `source` | table | required for signer/combined | Revocation data source. See [Source types](#source-types). |

A CA is routed by the issuer hashes in its admitted bundle's manifest, and by
nothing in this table. To restrict which producer and seal signer may supply
a CA's scope, use `[[storage.seal_authorizations]]`
([Seal Trust](/deploy/seal-trust/)), which is enforced when a bundle is admitted.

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
| `sig_alg` | string | `"ecdsa-p256"` | Signature algorithm: `"ecdsa-p256"`, `"ecdsa-p384"`, `"ecdsa-p521"`, `"rsa-pkcs1-sha256\|384\|512"`, `"rsa-pss-sha256\|384\|512"`, `"ml-dsa-44"`, `"ml-dsa-65"`, or `"ml-dsa-87"`. Any other value is a startup error, and the signing key's type must match. `nonce_policy = "live"` works with every algorithm on file and PKCS#11 keys. (0.3.0 accepted only `ecdsa-p256` and ML-DSA, and signed live responses with P-256 only.) See [Signature Algorithms and Crypto Policy](/deploy/crypto-policy/). |
| `responder_cert` | string | — | Path to the delegated OCSP signing certificate (DER or PEM). Embedded in each `BasicOCSPResponse.certs` per RFC 9919 §3.2.2. When set, `ResponderID` uses the cert's SPKI key hash. |
| `seal_key` | string | — | Path to the CMS bundle-seal signing key, a PKCS#8 PEM or DER file. ECDSA P-256, and since 0.3.2 also ML-DSA-44/65/87 or RSA (2048–8192 bits), detected from the file. The seal key is always a file, whatever the signing key's backend. **Paired with `seal_cert`**: the pair is mandatory for production (file or PKCS#11) signing keys and must be cryptographically distinct from the OCSP signing key — a domain-separated separation proof is enforced, so pointing both at the same key via different paths or symlinks is rejected. Demo signing may omit both (a distinct ephemeral pair is generated); configuring exactly one of the two is always an error. See [Seal Trust Policy](/deploy/seal-trust/). |
| `seal_cert` | string | — | Path to the seal signer's certificate (PEM or DER). Required together with `seal_key`. The key/cert pair is proven with a real CMS preflight seal on every load, so a mismatched or expired replacement fails closed before publication. |
| `seal_alg` | string | from the key | **Since 0.3.2.** The seal algorithm: `ecdsa-p256`, `rsa-pss-sha256\|384\|512`, `rsa-pkcs1-sha256\|384\|512` or `ml-dsa-44\|65\|87`. Only an RSA key has a choice: it seals with `rsa-pss-sha256` unless this names another form. For P-256 and ML-DSA the key decides and the setting can be omitted. A value that does not fit the key fails `hoike check` and the signing pass. `[crypto] policy` applies to the result. See [CMS Seals](/evaluate/cms-seals/#supported-seal-algorithms). |

### CertID compatibility

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `certid_compat` | string | `"dual"` | CertID hash coverage baked into produced bundles. `"dual"` indexes each response by **both** SHA-256 and SHA-1 `issuerKeyHash` (for clients that still send SHA-1) — this doubles the manifest entry count. `"sha256"` indexes by SHA-256 only; `"sha1"` by SHA-1 only (not recommended). Any other value is a startup error. **Keep `"dual"` unless every relying party is known to send SHA-256 CertIDs:** OpenSSL, NSS, Go and Java send SHA-1 by default and are answered `unauthorized` by a `"sha256"` bundle — see [Client Interoperability](/evaluate/client-interop/). |

### Nonce handling

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `nonce_policy` | string | `"ignore"` | `"ignore"` omits the nonce from responses (appropriate for pre-signed). `"forward"` proxies nonce-bearing requests to a signer. `"live"` signs a fresh response with the client's nonce on every request (needs a signing key). See [Nonce Policies](/deploy/nonce-policies/). |
| `forward_to` | string | — | URL of the signer to forward nonce-bearing requests to. **Required** when `nonce_policy = "forward"`. Must be `https://` unless `forward_insecure` is set; redirects are not followed. |
| `forward_insecure` | boolean | `false` | Permit an `http://` `forward_to` target. Lab use only; logged at startup. |
| `forward_ca` | string | — | PEM CA bundle that becomes the forwarding client's **only** root set for this CA's `forward_to` target — the bundled WebPKI roots are disabled while hostname and validity checks are kept. Must parse to at least one certificate: an unreadable, empty, or malformed file fails startup and `hoike check`, as does combining `forward_ca` with a non-HTTPS `forward_to`. Without `forward_ca`, the target is validated against the WebPKI roots bundled with hoike — **never** the operating-system trust store. |

### Timing and batch production

All timing keys are **integer seconds**, matching `session_ttl_secs`.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `validity_secs` | integer | `86400` | Response validity window (`nextUpdate − thisUpdate`), in seconds. Determines how long a cached response remains valid. |
| `batch_interval` | integer | `3600` | How often (seconds) the signer produces a new batch. With a directory source the **signer outage budget** is roughly `validity_secs − batch_interval`: if the signer is down longer, edges begin serving expired responses. With a CRL source the budget counts from the CRL's `thisUpdate` instead — see the [Operations Runbook](/operate/runbook/outage-budget/). |
| `jitter_secs` | integer | `7200` | Upper bound of the per-certificate jitter (deterministic, derived from a hash of the serial) added to `nextUpdate` so a fleet's responses do not all expire simultaneously (thundering-herd avoidance). Bounded by the source's own `nextUpdate`. |
| `max_age_fraction` | float | `0.5` | Fraction of a response's validity window advertised as the edge's HTTP `Cache-Control: max-age`. Must be in the range `(0, 1]`; any other value is a startup error. |
| `urgent_revocation` | boolean or string | `true` | What the signer does between scheduled passes when it sees a newly revoked certificate. `true` or `"full"` signs a whole off-cycle generation. `"delta"` (since 0.4.0) signs only the newly revoked certificates, keeps every other response of the current generation, and writes the result as a full bundle and as `<label>.delta.ahu` beside it. `false` waits for the next `batch_interval`. Any other value is a startup error. The off-cycle run emits a `signer_generation` audit event with `trigger = "urgent"`. See [Delta generations](#delta-generations). |
| `incremental_signing` | boolean | `false` | **Since 0.4.0.** Scheduled and on-demand passes keep the responses of the current generation that still state the source's status and have at least half of a new response's validity left, and sign only the rest. The bundle published is still whole. Needs `batch_interval` under half of `validity_secs`; the configuration is refused otherwise. See [Incremental signing](#incremental-signing). |
| `archive_cutoff_secs` | integer | `0` (disabled) | Drop entries for certificates that expired more than this many seconds ago, bounding bundle size. **Requires per-certificate `notAfter`, which only the 389 DS syncrepl source supplies — it is a no-op for CRL sources**, and `hoike check` warns if you set it on a CRL-backed CA. Entries with unknown expiry are never dropped, so a revoked certificate can never silently degrade to "unknown". |

The signer looks for new revocations every 300 seconds (see `HOIKE_URGENT_POLL_SECS` under [Environment variables](#environment-variables)). Since 0.4.0 a scheduled pass runs `batch_interval` seconds after the previous one; in 0.3.2 and earlier the interval was rounded up to a multiple of the 300-second poll when `urgent_revocation` was on.

#### Delta generations

With `urgent_revocation = "delta"`, the delta is a way to carry the new bundle, not something a node serves. A node that holds the previous generation rebuilds the signer's full bundle from the delta and that generation, byte for byte or not at all, and admits it like any other bundle. There is no new trust rule and nothing to configure on an edge. A delta reaches a node by pull-on-announce, as a `<label>.delta.ahu` file in the bundle directory, or through `hoike import`.

- A delta applies only to the generation immediately before it. A node holding anything else ignores it and needs the full bundle, which is always published alongside.
- The kept responses are not re-signed, so a delta generation **expires when the generation it was built on does**. The scheduled pass must still run.
- The signer signs a whole generation instead when it holds no generation of its own to build on, when that one has under five minutes left, or when the responder certificate or algorithm changed.
- A node on 0.3.2 applies no delta; it needs the full bundle delivered as before.

Upstream has tested delta generations between processes on one host; nothing here has run at scale or across hosts.

#### Incremental signing

With `incremental_signing = true`, each pass also signs the oldest responses it would otherwise keep, up to the share that renews everything once per half validity, so the work does not arrive all at once.

- **Outage tolerance is about half the validity, not all of it.** A generation always has at least half of `validity_secs` ahead of it and no more is promised. Raise `validity_secs` if that matters more than the signing saved.
- The signer signs a whole generation when it holds none of its own to build on, when that one was signed by another key, responder certificate or algorithm, when a signer has just taken the lease, and when nothing would be kept.
- The source is still read in full and the whole bundle is still written: this saves signatures, not I/O.

Upstream has tested it in one process with a few hundred certificates; it is not measured on a large CA or an HSM.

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
path        = "/var/lib/hoike/crls/enterprise.crl"   # a file, read on every pass, or:
# url       = "http://crl.pki.example/enterprise.crl"  # fetched by the signer
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"
```

| Field | Type | Description |
|-------|------|-------------|
| `type` | string | Must be `"crl"`. |
| `path` | string | Path to the CRL file (DER or PEM). Re-read at each batch interval and on an admin-triggered signing run; there is no file watcher. Exactly one of `path` and `url` is required. |
| `url` | string | **Since 0.4.0.** A URL the signer fetches the CRL from: `http://`, `https://`, or an RFC 4516 `ldap://` / `ldaps://` URL naming the entry and attribute that hold the CRL in a directory (LDAP needs a build with `dogtag-sync`). Any other scheme is a startup error. |
| `issuer_cert` | string | Certificate of the CRL issuer, used to verify the CRL signature and issuer binding. Independently provisioned trusted configuration, not discovered from the CRL. |
| `fetch_timeout_secs` | integer | `url` only. Total seconds allowed for one fetch (default `30`). At least 1. |
| `max_bytes` | integer | `url` only. Largest CRL accepted, in bytes (default 256 MiB). At least 1. |
| `ca_cert` | string | `https://`, `ldaps://` and StartTLS `ldap://` URLs. The CA or CAs the host's certificate must chain to, PEM or DER. Without it the public web roots (HTTPS) or the platform's trust store (LDAP) are trusted. Refused with an `http://` URL or with `ldap_tls = "none"`. |
| `ldap_bind_dn` | string | LDAP URLs only. Simple bind as this DN; anonymous without it. Set together with `ldap_bind_password_env`. |
| `ldap_bind_password_env` | string | LDAP URLs only. The **name** of the environment variable holding the bind password. |
| `ldap_tls` | string | `ldap://` URLs only. `"starttls"` (default) upgrades before anything else is sent; `"none"` stays in cleartext and is refused together with a bind. Not accepted with `ldaps://`, which is always TLS. |

The fetch settings and the `ldap_*` settings are refused on a source with `path`.

**CRL by URL (0.4.0).** The signer fetches the CRL on every signing pass and every urgent-revocation poll, at most once in ten seconds.

- The fetched bytes go through the same checks as a file: issuer, signature, extensions and validity. Plain `http://` is acceptable for a CRL, which is signed.
- The last accepted CRL is cached in `state_db/crl-cache/<label>.crl`. HTTP requests are conditional, so an unchanged CRL costs a `304`.
- **If the CRL host is down, signing continues from the cached CRL until its `nextUpdate`.** After that a pass fails exactly as it does with a stale file.
- A fetched CRL is cached only if it verifies and is valid now, and is refused if it is older than the cached one (by `cRLNumber`, else `thisUpdate`).
- At most three redirects, never from https to http. Proxy environment variables are ignored and there is no proxy setting. CRL distribution points are not followed and delta CRLs are not fetched.
- For an LDAP URL the attribute is `certificateRevocationList` or `authorityRevocationList`, with or without `;binary`; `deltaRevocationList` is refused. Scope and filter come from the URL, base scope by default; at most 16 entries; referrals are not followed.
- `hoike check` shows the URL and the cached CRL's remaining validity; `hoike check --online` also fetches and verifies it, writing nothing.

Upstream has tested HTTP fetching against a test HTTP server only (no real CA's CRL host, and not over TLS) and LDAP against 389 DS over LDAPS and StartTLS with CRLs the tests publish.

Only complete, direct CRLs signed with ECDSA P-256, RSA PKCS#1 v1.5 (SHA-256/384/512), or ML-DSA are accepted. CRL sources carry no per-certificate expiry, so `archive_cutoff_secs` has no effect on them. See [Revocation Sources](/deploy/revocation-sources/).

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
| `feed` | string | Change feed: `"changelog"` (default), `"timestamp"`, `"syncrepl"`, or `"fullpoll"`. See [Revocation Sources](/deploy/revocation-sources/). |
| `reconcile_secs` | integer | Full-poll reconciliation bound. Required for `completeness = "authoritative-complete"` on the `timestamp` feed, whose delete visibility depends on it; accepted but unused by the other feeds in this build. |
| `mirror_backend` | string | `"sqlite"` (default) or `"postgres"` / `"mariadb"` with the matching build feature. |
| `mirror_dsn_env` | string | Env var **name** holding the SQL DSN; required for non-sqlite backends. The DSN needs an explicit TLS decision — see [Revocation Sources](/deploy/revocation-sources/). |
| `mirror_tls_ca` | string | **Since 0.4.0.** PEM bundle of the CA certificates the SQL mirror server's certificate must chain to. Required when the DSN requests TLS (`sslmode=verify-full` for PostgreSQL, `ssl-mode=VERIFY_IDENTITY` for MariaDB): the DSN chooses the mode, this names what is trusted. |
| `mirror_tls_cert` | string | **Since 0.4.0.** PEM client certificate chain for a mirror server that authenticates clients by certificate. Set together with `mirror_tls_key`; needs `mirror_tls_ca`. |
| `mirror_tls_key` | string | **Since 0.4.0.** PEM private key for `mirror_tls_cert`. |

The `mirror_tls_*` settings apply to the `postgres` and `mariadb` backends; with the SQLite mirror, or with a cleartext DSN, they are a configuration error. `sslmode=verify-ca` / `ssl-mode=VERIFY_CA` is accepted with a warning; `sslmode=require` / `ssl-mode=REQUIRED` is refused because it encrypts without authenticating the server. **The MariaDB client also accepts a server certificate from a public web CA**, not only `mirror_tls_ca`; PostgreSQL trusts `mirror_tls_ca` and nothing else. Upstream has tested mirror TLS against PostgreSQL 14 and 17 and MariaDB 10.11 and 11.4 in CI; managed and clustered databases are not tested.

This source synchronizes the certificate repository into the signer's [issuance mirror](/evaluate/issuance-mirror/) through the configured change feed. It enumerates all issued certificates, supplies each certificate's `notAfter` (enabling `archive_cutoff_secs`), and — after a proven complete refresh — enables `authoritative-complete` bundles.

A signer with a `dogtag-sync` source re-reads its whole directory on its first sync after upgrading to 0.4.0. Plan for one full read per CA.

### Key rotation

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `key_rotation.renew_before_days` | integer | `7` | Days before cert expiry to trigger a rotation warning. |
| `key_rotation.check_interval_hours` | integer | `1` | Hours between checks of the responder certificate's expiry between signing passes, for a CA with a `responder_cert`; `rotation_command` runs when a check finds rotation due. A signing pass also checks, so the certificate is never checked less often than once per `batch_interval`. Must be at least 1: `0` is a configuration error. `hoike check` prints the resulting cadence. 0.3.2 and earlier parsed this setting and ignored it, so the cadence there was `batch_interval`. |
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

---

## Validation rules

hoike validates the configuration at startup (and under `hoike check`) and exits with a descriptive error if any rule is violated. Beyond `deny_unknown_fields` (any unknown key fails), the enforced rules are:

| Rule | Error (abridged) |
|------|------------------|
| Unknown key in any table (`deny_unknown_fields`) — including the removed `storage.max_chain` | *unknown field …* — configs still setting `max_chain` fail to parse |
| `admin_tls` or `metrics_tls` set on a binary built without `--features tls` | *TLS configured but this binary was built without the tls feature* |
| `admin_tls` set without `admin_listen` | *admin_tls requires admin_listen; refusing plaintext management fallback* |
| `metrics_tls` set without `metrics_listen` | *metrics_tls requires metrics_listen* |
| `metrics_listen` set on a binary built without `--features metrics` (since 0.3.0) | *metrics_listen configured but this binary was built without the metrics feature …* |
| `server.mode` not `edge`, `signer` or `combined`, exact lowercase (0.4.0) | *invalid server.mode "…" — expected one of: edge, signer, combined (exact lowercase)* |
| Invalid `server.multi_certid` (0.4.0) | *invalid server.multi_certid "…" — expected one of: first, reject (exact lowercase)* |
| Any `[signer]` setting on an `edge` node (0.4.0) | *[signer] settings apply to signer and combined nodes only …* |
| Invalid `signer.on_foreign_signer` (0.4.0) | *invalid signer.on_foreign_signer "…" — expected one of: alert, stall (exact lowercase)* |
| `signer.on_foreign_signer = "stall"` without gossip enabled (0.4.0) | *signer.on_foreign_signer = "stall" needs gossip …* |
| `signer.lease.backend` not `postgres` or `mariadb` (0.4.0) | *signer.lease.backend "…" — expected one of: postgres, mariadb …* |
| `signer.lease.ttl_secs` outside 15–3600, or `margin_secs` outside 1 to a third of `ttl_secs` (0.4.0) | *signer.lease.ttl_secs = … — expected 15 to 3600* / *signer.lease.margin_secs = … — expected 1 to …* |
| `signer.lease` with no `holder` and no `gossip.node_name` (0.4.0) | *signer.lease.holder is not set and there is no gossip.node_name to use …* |
| `signer.lease.tls_cert` without `tls_key`, or the reverse (0.4.0) | *signer.lease.tls_cert and tls_key are set together* |
| `audit.checkpoint_secs = 0` (0.4.0) | *audit.checkpoint_secs must be at least 1* |
| `gossip.advertise_bundle_url` without `server.publish_bundles = true`, without `gossip.enabled`, or not `scheme://host[:port]` (0.4.0) | *gossip.advertise_bundle_url needs server.publish_bundles = true …* |
| `gossip.pull` enabled with gossip disabled, an empty `allowed_hosts`, or no `max_bundle_bytes` (0.4.0) | *gossip.pull.allowed_hosts is empty …* / *gossip.pull.max_bundle_bytes is required …* |
| `gossip.pull.ca_cert` together with `gossip.pull.insecure` (0.4.0) | *gossip.pull.ca_cert pins TLS trust and gossip.pull.insecure allows cleartext: set one* |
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
| `issuer_name_hash` or `issuer_key_hash` under `[[ca]]`, whatever the value (0.4.0) | *`issuer_name_hash` and `issuer_key_hash` are not CA settings: remove them …* |
| Invalid `urgent_revocation` (0.4.0) | *invalid urgent_revocation "…" — expected true, false, "full" or "delta"* |
| `incremental_signing` with `batch_interval` not under half of `validity_secs` (0.4.0) | *incremental_signing needs batch_interval (…) under half of validity_secs (…) …* |
| `key_rotation.check_interval_hours = 0` (0.4.0) | *key_rotation.check_interval_hours must be at least 1 …* |
| CRL source with both `path` and `url`, or neither (0.4.0) | *a crl source needs exactly one of path (a file) and url (fetched by the signer)* |
| CRL `url` with a scheme other than `http`, `https`, `ldap` or `ldaps` (0.4.0) | *crl url "…" must start with http://, https://, ldap:// or ldaps://* |
| `mirror_tls_*` with the SQLite mirror; `mirror_tls_cert` without `mirror_tls_key` or without `mirror_tls_ca` (0.4.0) | *mirror_tls_* applies to the postgres and mariadb mirror backends …* |
| signer/combined `[[ca]]` missing `source` | *has no source configured, required for … mode* |
| signer/combined `[[ca]]` missing `signing_key` | *has no signing_key configured, required for … mode* |
| signer/combined with no `[[ca]]` | *… mode requires at least one [[ca]] with a source* |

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

---

## Environment variables

hoike reads these config-named values from the environment, all secrets that should not be written to the config file:

| Config key | Environment variable |
|------------|---------------------|
| `signing_key.pin_env` | the variable it names, holding the HSM PIN |
| `source.bind_password_env` | the variable it names, holding the directory bind password |
| `source.mirror_dsn_env` | the variable it names, holding the SQL mirror DSN (non-SQLite backends only) |
| `source.ldap_bind_password_env` (0.4.0) | the variable it names, holding the bind password for a CRL fetched from an LDAP URL |
| `signer.lease.dsn_env` (0.4.0) | the variable it names, holding the signer lease database DSN |

Under the shipped systemd units these go in the optional environment file (`/etc/hoike/signer.env` or `/etc/hoike/hoike.env`), not on the command line.

Two process-level environment variables are also honored:

| Variable | Default | Purpose |
|----------|---------|---------|
| `HOIKE_RELOAD_INTERVAL_SECS` | `15` | Seconds between hot-reload polls of the bundle directory on serving-only (`edge`) nodes and, since 0.4.0, on a standby signer and a signer without the lease. Since 0.4.0 the poll loads a bundle only when its file changed. See [Edge Mode](/deploy/edge/#hot-reload). |
| `HOIKE_URGENT_POLL_SECS` | `300` | **Since 0.4.0.** Seconds between a signer's checks for new revocations between scheduled passes. Any positive integer. Each poll reads the revocation source in full. |

No other configuration key can be set or overridden from the environment. For per-instance settings in containers, template the config file or mount an instance-specific `hoike.toml`.
