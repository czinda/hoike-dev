---
title: "Admin API and RBAC"
description: "The admin API is a JSON REST surface mounted at /api/admin on the admin listener (server.adminlisten) or, when no admin listener is configured, on the…"
---

The admin API is a JSON REST surface mounted at `/api/admin` on the admin listener (`server.admin_listen`) or, when no admin listener is configured, on the OCSP listener. The web UI at `/ui/` is a client of this API and has no capabilities beyond it. See [TLS and Mutual TLS](/deploy/tls/) for putting the listener behind TLS; do not expose it in cleartext.

## Operators and roles

Operators are defined statically in configuration. There are no built-in accounts and no self-registration.

```toml
[server.admin]
session_ttl_secs = 3600

[[server.admin.operators]]
name          = "alice"
password_hash = "$2b$12$…"      # bcrypt cost 12; see "Generating a password hash"
role          = "administrator"

[[server.admin.operators]]
name          = "noc"
password_hash = "$2b$12$…"
role          = "viewer"          # default when omitted
```

| Role | Can | Cannot |
|------|-----|--------|
| `viewer` | Read status, bundles, certificates, rotation state, gossip membership, signer state, effective config, anti-rollback state; run OCSP queries; extract a single entry from a bundle | Change anything |
| `operator` | Everything a viewer can, plus reload bundles, inspect/verify/diff bundles, apply deltas, trigger on-demand signing | Rotate keys; activate a signer or release its lease |
| `administrator` | Everything, including key rotation, signer activation and lease release | — |

Roles are strictly ordered (`viewer` < `operator` < `administrator`); a route's minimum role is checked on every request.

### Generating a password hash

hoike does not yet ship a hashing subcommand. Any bcrypt tool works; cost 12 is the value the server's timing decoy assumes:

```sh
# Apache htpasswd (httpd-tools)
htpasswd -nbBC 12 "" 'correct horse battery staple' | tr -d ':\n'

# Python
python3 -c 'import bcrypt,getpass; print(bcrypt.hashpw(getpass.getpass().encode(), bcrypt.gensalt(12)).decode())'
```

Never commit a hash from the documentation examples; the server should be treated as compromised if a documented hash is found in a live configuration.

## Session lifecycle

```mermaid
sequenceDiagram
    participant C as Client
    participant A as Admin API
    C->>A: POST /session {name, password}
    A-->>C: 200 {session_token, role, expires_in_secs}
    C->>A: GET /status  (Authorization: Bearer <token>)
    A-->>C: 200 …
    C->>A: DELETE /session
    A-->>C: 204
```

- Tokens are 32 random bytes, hex-encoded, presented as `Authorization: Bearer <token>`.
- A session lives for `session_ttl_secs` (default 3600) from login. There is no idle timeout; the lifetime is fixed.
- Logout (`DELETE /session`) invalidates the token immediately. Restarting the process invalidates all sessions; the session store is in memory only.
- The web UI stores the token in browser `sessionStorage`, which is cleared when the tab closes.

### Login limits

Login is deliberately expensive and bounded:

| Bound | Value |
|-------|-------|
| Request body | 4,096 bytes, 5-second read timeout |
| Concurrent password verifications | 4 |
| Process-wide login attempts | 60 per minute (`429 Too Many Requests` beyond that) |
| Active sessions | 4,096 (login fails with `503` when full; expired sessions are pruned first) |
| Unknown operator | Verified against a decoy hash so timing does not reveal whether the name exists |

There is **no per-account lockout** and **no password-complexity enforcement** in this release. Both are planned; see [DISA STIG Guidance](/evaluate/stig/). Until then, put the admin listener behind mutual TLS and a management network.

## Response headers

Since 0.3.2 the admin API and the web UI set these on every response, on a
dedicated admin listener and on the OCSP port alike; 0.3.1 and earlier sent
none of them. OCSP responses are not touched.

| Response | Headers |
|---|---|
| Everything under `/api/admin` and `/ui/` | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` |
| Admin API (`/api/admin/*`) | Also `Cache-Control: no-store` — responses include session tokens |
| Web UI (`/ui/*`) | Also `Cross-Origin-Opener-Policy: same-origin` and a `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` |
| Web UI application shell | `Cache-Control: no-cache` |
| Web UI assets, named by content hash | `Cache-Control: public, max-age=31536000, immutable` |

Scripts, fonts, images and API calls come from the same origin only, and the
console cannot be framed. Inline styles are allowed because the component
library sets `style` attributes; inline script is not. A request for a UI
asset that does not exist is answered 404, not with the application shell.

`Strict-Transport-Security` is not sent, including when `admin_tls` is on
([czinda/hoike#44](https://github.com/czinda/hoike/issues/44)). Sessions are
bearer tokens the UI keeps in `sessionStorage`, not cookies, so there is no
cookie to mark `Secure` or `SameSite`.

## Endpoints

All paths are relative to `/api/admin`. All require a bearer token except `POST /session`.

### Session

| Method | Path | Role | Description |
|--------|------|------|-------------|
| `POST` | `/session` | — | Log in; body `{"name": "...", "password": "..."}` |
| `DELETE` | `/session` | any | Log out |

### Read-only

| Method | Path | Role | Description |
|--------|------|------|-------------|
| `GET` | `/status` | viewer | `version`, `mode`, `listen`, `uptime_secs`, `bundle_count`, `total_entries`, `scope_count` |
| `GET` | `/bundles` | viewer | Loaded bundles per CA: `ca_label`, `producer_id`, `bundle_id`, `epoch`, `completeness`, `configured_completeness`, `entry_count`, the validity window, `newest_revocation` and `revocation_lag_secs`; see [Bundle fields](#bundle-fields) |
| `GET` | `/bundles/{label}` | viewer | Detail for one CA's bundle |
| `GET` | `/certs` | viewer | Responder and seal certificates with expiry |
| `GET` | `/rotation` | viewer | Key-rotation monitor state per CA |
| `GET` | `/gossip` | viewer | SWIM membership plus, per node and scope, the last announced epoch, `epochs_behind` and last-heard age, and since 0.4.0 one line per node under `nodes`; see [Fleet view](#fleet-view) |
| `GET` | `/signer` | viewer | Since 0.4.0. Whether this node is signing, every other signer it has seen, and the signer lease; see [Signer state, activation and lease](#signer-state-activation-and-lease) |
| `GET` | `/config` | viewer | Effective configuration with secrets redacted. Since 0.4.0 each CA whose CRL source is configured by `url` carries `crl_fetch`: the fetcher's last attempt and result, and the cached CRL's window and number |
| `GET` | `/state` | viewer | Anti-rollback high-water marks |
| `POST` | `/query` | viewer | Run an OCSP query against the local responder; body carries serial and issuer hashes |
| `POST` | `/bundles/extract` | viewer | Return one entry from a bundle by CertID |
| `GET` | `/serials?ca=&cursor=&limit=` | viewer | Enumerate a CA's issued serials from the issuance mirror (signer/combined nodes only) |
| `GET` | `/serials/{serial-hex}?ca=` | viewer | Point lookup for one serial, including `excluded` rows |
| `GET` | `/serials/changes?ca=&since=` | viewer | Cursor-based change feed over the mirror |

### Bundle fields

`GET /bundles` returns `{"bundles": [...], "total_entries": N}`, one entry
per loaded bundle. Three fields are new in 0.4.0, and one changed meaning:

| Field | Meaning |
|-------|---------|
| `completeness` | The completeness **in force**: `authoritative-complete` only when both the configuration and the admitted generation claim it. Since 0.4.0 this is the value in force; the configured value moved to the next field. |
| `configured_completeness` | Since 0.4.0. What the configuration asks for. It differs from `completeness` while a downgraded generation is in service. |
| `newest_revocation` | Since 0.4.0. The latest revocation time among the generation's entries, in Unix seconds, when the signer recorded one; otherwise `null`. Advisory: nothing admits, refuses or orders a bundle by it. |
| `revocation_lag_secs` | Since 0.4.0. Seconds from `newest_revocation` to this node serving it. `null` until a generation with a later revocation has arrived in this process, so the generation a node starts with is not measured. |

The same lag is exported as `hoike_revocation_propagation_seconds`; see
[Monitoring and Alerting](/operate/monitoring/).

### Fleet view

Since 0.4.0 every gossip node announces what it holds on an interval
(`gossip.reannounce_secs`), and `GET /gossip` reduces the announcements this
node has heard to one line for each other node under `nodes`:

| Field | Meaning |
|-------|---------|
| `node` | The announcing node's name |
| `epochs_behind` | How many epochs behind the newest announced generation the node is |
| `last_seen_unix`, `age_secs` | When the node last announced, and how long ago |

The per-scope detail stays under `generations` (`origin_node`,
`producer_id`, `issuer_key_hash`, `epoch`, `manifest_digest`,
`last_seen_unix`, `age_secs`, `epochs_behind`, `stale`), and membership
under `members`. Asking one node that hears the fleet covers every edge.
The view is built from announcements, so a node that is silent shows a
growing `age_secs`, not an error.

### Serials query routes

The three `/serials` routes are the external surface for proof-set tooling:
they answer from the signer's [issuance mirror](/evaluate/issuance-mirror/),
so tooling never queries the CA's directory directly. They exist only on
signer and combined nodes; an edge node answers all three with
`404 {"detail": "no issuance mirror on this node"}`.

Query parameters are length-capped (since 0.3.0): `?ca=` at 256 bytes, and `?cursor=`, `?since=` and the `{serial-hex}` path segment at 1 KiB. A longer value is rejected with `400` before the audit line is written and before any decoding, so one request cannot spend unbounded allocation or audit-log volume.

Every query is audit-logged (`event = "serials_query"`) and counted in
`hoike_serials_query_total{ca,kind}` under the **resolved** CA label —
unresolved labels count under a fixed `unknown` sentinel, so an
authenticated client cannot mint unbounded metric series.

| Route | Behaviour |
|-------|-----------|
| `/serials?ca=&cursor=&limit=` | Servable rows ordered by serial (hex); keyset pagination — `next_cursor` is the last returned serial, `null` when no page follows. `limit` defaults to 10,000, accepted range 1–50,000. Rows with `status: "excluded"` are filtered out. |
| `/serials/{serial-hex}?ca=` | One serial's status — `good`, `revoked` (with `revoked_on`, `rev_reason`), or `excluded`. Excluded rows **are** returned here: the diagnostic truth about an INVALID/EXPIRED serial is useful and the caller asked about exactly that serial. Missing serial: `404 {"detail": "serial not found"}`. |
| `/serials/changes?ca=&since=` | Rows ordered by `(changed_at, serial)`; pages of 10,000. `since` is `<changed_at>:<serial-hex>`; absent means "from the beginning". Errors: `404 {"detail": "unknown CA label"}` for a label not in this node's configuration; `404 {"detail": "CA scope has no issuance mirror"}` for a CRL-backed scope; `400` for malformed hex, cursor, or limit values. |

**Read this before writing a poller:** `next_cursor` means different things
on different routes. On `/serials` it means "more rows remain" — a `null`
cursor ends the walk. On `/serials/changes` it is the **resume position** of
the last returned row; it is `null` only for an empty page. An incremental
consumer should persist the changes cursor and poll from it; treating a
`null` changes cursor as "walk complete, stop polling" loses every change
that lands after the first empty poll. Deleted serials do not appear in
this feed — a serial that stops appearing in `/serials` is gone from the
population.

### Bundle operations

| Method | Path | Role | Description |
|--------|------|------|-------------|
| `POST` | `/bundles/reload` | operator | Re-read `bundle_dir`, applying seal trust and anti-rollback checks. Since 0.4.0 it writes a `bundle_reload` audit event with the operator's name |
| `POST` | `/bundles/inspect` | operator | Parse a bundle and return its manifest |
| `POST` | `/bundles/verify` | operator | Verify a bundle's seal against the configured trust policy; see the contract below |
| `POST` | `/bundles/diff` | operator | Compare two generations |
| `POST` | `/bundles/apply` | operator | Materialize deltas; output is **unsigned** unless a seal key is available on this node |

### Bundle verification contract

`POST /bundles/verify` uses the running server's trust policy and never conflates structural validity with authentication. The response reports:

| Field | Meaning |
|-------|---------|
| `trust_status` | `"authenticated"` when the CMS seal verifies under the configured pins/anchors and scope authorizations; `"failed"` otherwise |
| `trust_error` | `null` on success; the failure reason when `trust_status` is `"failed"` |
| `signer_sha256` | SHA-256 fingerprint (hex) of the DER signer certificate on authenticated input; `null` when the signer is untrusted |
| `seal_algorithm` | Since 0.3.2: the signature algorithm of the authenticated seal, for example `"ml-dsa-87"` or `"rsa-pss-sha256"`; `null` when the signer is untrusted |
| `overall_ok` | `true` only when the seal is authenticated **and** all structural checks pass |

A structurally valid but untrusted upload returns HTTP 200 with `overall_ok: false`, `trust_status: "failed"`, a `trust_error`, and a null `signer_sha256` — structure-only success never reports overall success. Malformed input returns HTTP 400. The demo admission flag (`storage.allow_unauthenticated_bundles`) cannot make this route claim authentication.

### Signing and rotation (signer or combined mode only)

| Method | Path | Role | Description |
|--------|------|------|-------------|
| `POST` | `/sign/{label}` | operator | Produce a new generation for one CA now |
| `POST` | `/sign/all` | operator | Produce new generations for every CA |
| `POST` | `/rotate/{label}` | administrator | Run the configured `rotation_command` and reload key material for one CA |

Signing routes share the signer mutex with scheduled production, so an on-demand run never interleaves with a scheduled one.

Since 0.4.0 both signing routes answer `409` while the node is not the one signing: a standby, a signer stalled by `on_foreign_signer = "stall"`, or a signer that does not hold the lease. The body is `{"detail": "...", "signer_state": "standby" | "stalled" | "no_lease"}`.

A successful `POST /sign/{label}` returns the identity of what it produced:

```json
{
  "status": "ok",
  "ca_label": "enterprise-issuing-01",
  "epoch": 43,
  "bundle_id": "01a281f7-472a-73ee-b212-d006a2c3f373",
  "entry_count": 100002,
  "completeness_downgrade": null,
  "bundle_count": 1,
  "total_entries": 100002
}
```

`bundle_id` (since 0.3.0) is the UUIDv7 assigned to the new generation — the same value `GET /bundles` reports once the generation is loaded, and the one logged in the `signer_generation` audit event. `completeness_downgrade` is non-null when a generation that claimed `authoritative-complete` was produced as `partial`. `POST /sign/all` returns the same fields per CA.

The `rotation_command` run by `POST /rotate/{label}` is executed through `sh -c` exactly as configured, with no arguments added.

### Signer state, activation and lease

Since 0.4.0, for the `[signer]` and `[signer.lease]` settings in the [Configuration Reference](/reference/configuration/#signer). The procedures that use these routes are in the [Operations Runbook](/operate/runbook/steady-state/).

| Method | Path | Role | Description |
|--------|------|------|-------------|
| `GET` | `/signer` | viewer | Whether this node is signing, and why not if it is not |
| `POST` | `/signer/activate` | administrator | Make a standby or stalled signer start signing without a restart |
| `POST` | `/signer/release` | administrator | Give the signer lease up on purpose, for a planned handover |

**`GET /signer`** answers `{"signs": false}` on an edge. On a signer or combined node:

| Field | Meaning |
|-------|---------|
| `signs` | `true` |
| `state` | `active`, `standby`, `stalled`, or `no_lease` (a node with a signer lease it does not hold) |
| `detail` | Why the node is not signing, as text; `null` when active |
| `stalled_by` | The foreign generation that stalled this node; `null` otherwise |
| `on_foreign_signer` | The configured policy, `alert` or `stall` |
| `chain_generations` | The configured `signer.chain_generations` |
| `foreign_generation_total` | How many times another node's generation for one of this node's CAs has been seen |
| `foreign_generations` | Those sightings |
| `behind_fleet` | Announcements for this node's CAs that are ahead of, or forked from, what it holds: `ca`, `origin_node`, `announced_epoch`, `local_epoch` |
| `lease` | `null` without `[signer.lease]`. Otherwise `holder` (this node's name in the lease), `held`, `ttl_secs`, `store_error` (set when the last renewal failed) and `scopes`, each CA's row in the lease store or the error reading it |

**`POST /signer/activate`** is the operator's statement that every other signer for these CAs is stopped. Nothing checks that for you. The body is optional: empty, or `{"force": true}`. Any other field is a `400`.

- Activation re-reads the bundle directory first, so the first epoch the node signs follows the newest generation delivered to it. If the bundles on disk cannot be loaded it answers `409`, unless forced.
- It answers `409` with a `behind_fleet` list if another node has announced a generation this node does not hold. Import the latest published bundle for each CA listed and retry. `{"force": true}` overrides the refusal: use it only when the other signer is known to be stopped and its last generation is to be superseded. Under a lease this check does not apply, because the lease store issues the epoch.
- On a node in `no_lease` it answers `409`: a lease is not granted by an operator, it is released by the holder.
- On a node that is already active it answers `200` with `"was": "active"` and changes nothing.
- On an edge it answers `400`.

A successful activation writes the audit event `signer_activated` with the operator's name and returns:

```json
{
  "status": "ok",
  "state": "active",
  "was": "standby",
  "forced": false,
  "behind_fleet": [],
  "next": "the next scheduled pass signs; POST /api/admin/sign/all signs now"
}
```

Activation lasts until the process restarts. Set `standby = false` in the configuration to make it permanent.

**`POST /signer/release`** takes no body. The node finishes any pass in progress, gives the lease up and becomes a standby, so another signer takes over within one renewal interval instead of a whole TTL. It writes the audit event `signer_lease_released` and returns `{"status": "ok", "state": "standby", "held": true|false, "next": "..."}`, where `held` says whether the node held the lease when it was called. The node competes for the lease again after `POST /signer/activate`, or after a restart unless `signer.standby = true`. On a node without `[signer.lease]`, or on an edge, it answers `400`.

Without a lease there is no election and no fencing: these routes move signing because an operator says so. Upstream has tested the lease with two signer processes on one host against single PostgreSQL and MariaDB servers: no clustered or managed database, no database failover and no real network partition.

## Routes outside `/api/admin`

Two sets of routes added in 0.4.0 are not part of the admin API. They take no bearer token and no role applies to them.

| Method | Path | Listener | Description |
|--------|------|----------|-------------|
| `GET` | `/healthz` | `server.health_listen`, and `server.metrics_listen` | `200` while the process serves HTTP |
| `GET` | `/readyz` | `server.health_listen`, and `server.metrics_listen` | `200` when every configured CA has a bundle loaded and the clock is inside its validity window; `503` with the reason for each CA otherwise |
| `GET` | `/.well-known/ahu/<label>.ahu` | OCSP listener, with `server.publish_bundles = true` | The bundle this node serves for that CA |
| `GET` | `/.well-known/ahu/by-digest/<manifest SHA-256 hex>` | as above | The bundle with that manifest digest |
| `GET` | `/.well-known/ahu/delta/<manifest SHA-256 hex>` | as above | The delta this node holds that produces that bundle, or `404` |

The health routes are never on the OCSP port, where every path is an OCSP request. The bundle routes are unauthenticated by design: a bundle is public, sealed data, and the reader authenticates it. Response bodies, headers and limits are in the [Configuration Reference](/reference/configuration/#health-probes).

## Errors

Errors are returned as short JSON strings with conventional status codes: `401` missing or expired token, `403` insufficient role, `409` signer busy, or (since 0.4.0) a signer that is in standby, stalled or without the lease, or an activation that was refused, `422` malformed input, `429` login rate exceeded, `503` feature not built or capacity exhausted. Error bodies never include stack traces, file paths, or key material.

## Audit trail

Bundle loads, installations, signing runs, routing collisions and serials queries emit [audit events](/operate/audit-logging/). Since 0.4.0 the admin API's own actions are audited with the operator's name: `operator_login`, `operator_login_failed` and `operator_logout` for sessions, `bundle_reload` for `POST /bundles/reload`, `key_rotation` for `POST /rotate/{label}`, `signer_activated` and `signer_lease_released` for the signer routes, and the `signer_generation` and `signer_generation_failed` events of on-demand signing carry `operator`. In 0.3.2 and earlier, logins were not audited and only `serials_query` carried the operator name.

With `[audit] path` set, every one of these is also appended to the chained audit file, which `hoike audit verify` checks; see the [hoike CLI Reference](/reference/hoike-cli/#hoike-audit).
