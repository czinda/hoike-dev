# Admin API and RBAC

The admin API is a JSON REST surface mounted at `/api/admin` on the admin listener (`server.admin_listen`) or, when no admin listener is configured, on the OCSP listener. The web UI at `/ui/` is a client of this API and has no capabilities beyond it. See [TLS and Mutual TLS](../operator/tls.md) for putting the listener behind TLS; do not expose it in cleartext.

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
| `viewer` | Read status, bundles, certificates, rotation state, gossip membership, effective config, anti-rollback state; run OCSP queries; extract a single entry from a bundle | Change anything |
| `operator` | Everything a viewer can, plus reload bundles, inspect/verify/diff bundles, apply deltas, trigger on-demand signing | Rotate keys |
| `administrator` | Everything | — |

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

There is **no per-account lockout** and **no password-complexity enforcement** in this release. Both are planned; see [DISA STIG Guidance](../compliance/stig.md). Until then, put the admin listener behind mutual TLS and a management network.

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
| `GET` | `/status` | viewer | Process mode, uptime, loaded CAs, generation, freshness |
| `GET` | `/bundles` | viewer | Loaded bundles per CA: `ca_label`, `producer_id`, `bundle_id`, `epoch`, `completeness`, `entry_count`, `window` |
| `GET` | `/bundles/{label}` | viewer | Detail for one CA's bundle |
| `GET` | `/certs` | viewer | Responder and seal certificates with expiry |
| `GET` | `/rotation` | viewer | Key-rotation monitor state per CA |
| `GET` | `/gossip` | viewer | SWIM membership and last generation announcements |
| `GET` | `/config` | viewer | Effective configuration with secrets redacted |
| `GET` | `/state` | viewer | Anti-rollback high-water marks |
| `POST` | `/query` | viewer | Run an OCSP query against the local responder; body carries serial and issuer hashes |
| `POST` | `/bundles/extract` | viewer | Return one entry from a bundle by CertID |
| `GET` | `/serials?ca=&cursor=&limit=` | viewer | Enumerate a CA's issued serials from the issuance mirror (signer/combined nodes only) |
| `GET` | `/serials/{serial-hex}?ca=` | viewer | Point lookup for one serial, including `excluded` rows |
| `GET` | `/serials/changes?ca=&since=` | viewer | Cursor-based change feed over the mirror |

`bundle_id` (since 0.3.0) is the bundle's identity as a hyphenated UUID string: a UUIDv7 assigned by the signer to each generation, or a UUIDv8 derived from the delta-chain head for a bundle materialized by `ahu apply`. Bundles produced before 0.3.0 report the nil UUID. Compare `bundle_id` across nodes to see which generation each is serving.

### Serials query routes

The three `/serials` routes are the external surface for proof-set tooling:
they answer from the signer's [issuance mirror](../architecture/issuance-mirror.md),
so tooling never queries the CA's directory directly. They exist only on
signer and combined nodes; an edge node answers all three with
`404 {"detail": "no issuance mirror on this node"}`.

**Parameter bounds.** `?ca=` is capped at **256 bytes**; `?cursor=`, `?since=` and the `/{serial}` path segment at **1 KiB** each. An over-long value is answered `400` (`invalid <name>: longer than <max> bytes`) **before** the audit line is written and before any hex decode — the HTTP stack applies no default URI-length cap, so without these bounds an authenticated viewer could spend arbitrary allocation and audit-log volume on a single request (LOW-1 of the 2026-12-09 differential review, closed in 0.3.0).

Every query is audit-logged (`event = "serials_query"`, with `kind` of `enumerate`, `point`, or `changes` and the operator's name) and counted in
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
| `POST` | `/bundles/reload` | operator | Re-read `bundle_dir`, applying seal trust and anti-rollback checks |
| `POST` | `/bundles/inspect` | operator | Parse a bundle and return its manifest, including `bundle_id` |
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
| `overall_ok` | `true` only when the seal is authenticated **and** all structural checks pass |

A structurally valid but untrusted upload returns HTTP 200 with `overall_ok: false`, `trust_status: "failed"`, a `trust_error`, and a null `signer_sha256` — structure-only success never reports overall success. Malformed input returns HTTP 400. The demo admission flag (`storage.allow_unauthenticated_bundles`) cannot make this route claim authentication.

### Signing and rotation (signer or combined mode only)

| Method | Path | Role | Description |
|--------|------|------|-------------|
| `POST` | `/sign/{label}` | operator | Produce a new generation for one CA now |
| `POST` | `/sign/all` | operator | Produce new generations for every CA |
| `POST` | `/rotate/{label}` | administrator | Run the configured `rotation_command` and reload key material for one CA |

The all-CA route is `/sign/all`; there is no bare `POST /sign`. Signing routes share the signer mutex with scheduled production, so an on-demand run never interleaves with a scheduled one, and each successful run is audited as `signer_generation` with `trigger` `on_demand` or `on_demand_all`.

Both signing routes report the new generation's `bundle_id`:

`POST /api/admin/sign/{label}`:

```json
{
  "status": "ok",
  "ca_label": "enterprise-issuing-01",
  "epoch": 42,
  "bundle_id": "0193f2c4-7a1e-7c3b-9d2f-5b8e1a6c4d0f",
  "entry_count": 50000,
  "completeness_downgrade": null,
  "bundle_count": 1,
  "total_entries": 100000
}
```

`POST /api/admin/sign/all`:

```json
{
  "status": "ok",
  "signed_count": 2,
  "scopes": [
    { "ca_label": "...", "epoch": 42, "bundle_id": "...", "entry_count": 50000, "completeness_downgrade": null }
  ],
  "bundle_count": 2,
  "total_entries": 160000
}
```

(Values illustrative; `completeness_downgrade` carries the reason when an `authoritative-complete` generation was downgraded to `partial`.)

## Errors

Errors are returned as short JSON strings with conventional status codes: `401` missing or expired token, `403` insufficient role, `409` signer busy, `422` malformed input, `429` login rate exceeded, `503` feature not built or capacity exhausted. Error bodies never include stack traces, file paths, or key material.

## Audit trail

Bundle loads, signing runs, and rotation attempts emit [audit events](audit-logging.md); `serials_query` events carry the operator name. Login success and failure are not yet audited, and the other events do not yet carry the operator name; both are tracked for a later release.
