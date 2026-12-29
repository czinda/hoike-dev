---
title: Admin API and RBAC
description: The admin API is a JSON REST surface mounted at /api/admin on the
  admin listener (server.adminlisten) or, when no admin listener is configured,
  on the…
slug: 0.3/deploy/admin-api
---

The admin API is a JSON REST surface mounted at `/api/admin` on the admin listener (`server.admin_listen`) or, when no admin listener is configured, on the OCSP listener. The web UI at `/ui/` is a client of this API and has no capabilities beyond it. See [TLS and Mutual TLS](/0.3/deploy/tls/) for putting the listener behind TLS; do not expose it in cleartext.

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

* Tokens are 32 random bytes, hex-encoded, presented as `Authorization: Bearer <token>`.
* A session lives for `session_ttl_secs` (default 3600) from login. There is no idle timeout; the lifetime is fixed.
* Logout (`DELETE /session`) invalidates the token immediately. Restarting the process invalidates all sessions; the session store is in memory only.
* The web UI stores the token in browser `sessionStorage`, which is cleared when the tab closes.

### Login limits

Login is deliberately expensive and bounded:

| Bound | Value |
|-------|-------|
| Request body | 4,096 bytes, 5-second read timeout |
| Concurrent password verifications | 4 |
| Process-wide login attempts | 60 per minute (`429 Too Many Requests` beyond that) |
| Active sessions | 4,096 (login fails with `503` when full; expired sessions are pruned first) |
| Unknown operator | Verified against a decoy hash so timing does not reveal whether the name exists |

There is **no per-account lockout** and **no password-complexity enforcement** in this release. Both are planned; see [DISA STIG Guidance](/0.3/evaluate/stig/). Until then, put the admin listener behind mutual TLS and a management network.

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
| `GET` | `/status` | viewer | Process mode, uptime, loaded CAs, generation, freshness |
| `GET` | `/bundles` | viewer | Loaded bundles per CA: `ca_label`, `producer_id`, `bundle_id`, `epoch`, `completeness`, `entry_count` and the validity window |
| `GET` | `/bundles/{label}` | viewer | Detail for one CA's bundle |
| `GET` | `/certs` | viewer | Responder and seal certificates with expiry |
| `GET` | `/rotation` | viewer | Key-rotation monitor state per CA |
| `GET` | `/gossip` | viewer | SWIM membership plus, per node and scope, the last announced epoch, `epochs_behind` and last-heard age |
| `GET` | `/config` | viewer | Effective configuration with secrets redacted |
| `GET` | `/state` | viewer | Anti-rollback high-water marks |
| `POST` | `/query` | viewer | Run an OCSP query against the local responder; body carries serial and issuer hashes |
| `POST` | `/bundles/extract` | viewer | Return one entry from a bundle by CertID |
| `GET` | `/serials?ca=&cursor=&limit=` | viewer | Enumerate a CA's issued serials from the issuance mirror (signer/combined nodes only) |
| `GET` | `/serials/{serial-hex}?ca=` | viewer | Point lookup for one serial, including `excluded` rows |
| `GET` | `/serials/changes?ca=&since=` | viewer | Cursor-based change feed over the mirror |

### Serials query routes

The three `/serials` routes are the external surface for proof-set tooling:
they answer from the signer's [issuance mirror](/0.3/evaluate/issuance-mirror/),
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
| `POST` | `/bundles/reload` | operator | Re-read `bundle_dir`, applying seal trust and anti-rollback checks |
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

## Errors

Errors are returned as short JSON strings with conventional status codes: `401` missing or expired token, `403` insufficient role, `409` signer busy, `422` malformed input, `429` login rate exceeded, `503` feature not built or capacity exhausted. Error bodies never include stack traces, file paths, or key material.

## Audit trail

Bundle loads, installations, signing runs, routing collisions and serials queries emit [audit events](/0.3/operate/audit-logging/). Login success and failure are not yet audited, and only `serials_query` carries the operator name; both gaps are tracked.
