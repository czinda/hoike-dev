---
title: The Issuance Mirror
description: "The issuance mirror is the signer's persistent copy of a
  directory-backed CA's certificate population: every issued serial with its
  status, revocation…"
slug: 0.3/evaluate/issuance-mirror
---

The issuance mirror is the signer's persistent copy of a directory-backed
CA's certificate population: every issued serial with its status, revocation
details, and expiry. It replaced the JSON checkpoint that earlier builds
wrote for the `dogtag-sync` source. One database holds one CA scope; there
is no second copy of the data to drift — bundle generation, the
[serials query API](/0.3/deploy/admin-api/), and the completeness proof
all read the same rows.

```mermaid
graph LR
    DS[389 DS directory] -->|feed: changelog / timestamp / syncrepl / fullpoll| M[Issuance mirror]
    M -->|snapshot| S[Bundle generation]
    M -->|read-only pages| Q[Serials query API]
    M -->|completeness()| P[Completeness proof]
```

## Backends

| Backend | Feature | DSN | Notes |
|---------|---------|-----|-------|
| SQLite | none — builds everywhere | none; `state_db/mirror/<label>.sqlite3` | Default. Bundled SQLite, WAL journaling. |
| PostgreSQL | `mirror-postgres` | `mirror_dsn_env` names an environment variable holding the DSN | TLS requires an explicit decision in the DSN. |
| MariaDB | `mirror-mariadb` | same | Same TLS contract; the session pins `STRICT_TRANS_TABLES` so oversized values fail loudly instead of truncating. |

The DSN never appears in a configuration file. `mirror_dsn_env` holds an
environment-variable *name*, following the same indirection as
`bind_password_env`.

Both non-sqlite backends gate TLS at open: cleartext requires an explicit
opt-out (`sslmode=disable` / `ssl-mode=DISABLED`) and logs a loud warning;
TLS-requesting values fail with a connector-not-implemented error rather
than downgrading. There is no silent cleartext default.

## Write semantics

All changes apply through value-diffing upserts. A row is written only when
one of its value columns actually changes; `changed_at` records when the
row's values changed at the source (the changelog's `changetime` or the
entry's `modifyTimestamp`), never the signer's wall clock. Reconciliations
therefore do not rewrite a silent population, and the change feed the query
API exposes stays meaningful for every feed.

Crash ordering is deliberate: a full rebuild degrades the feed position
*before* clearing the population, so a crash mid-rebuild restarts the
rebuild instead of resuming deltas over an empty mirror.

## Duplicate serials

The mirror is keyed by serial within a CA scope. The same serial arriving
twice in one sync batch — two directory entries under different UUIDs, which
is what a clone misconfiguration produces — is rejected before any write.
The conflict surfaces as a loud error naming the serial instead of one
entry silently overwriting the other's status.

## What reads the mirror

* **Bundle generation** — the signer's snapshot streams from the mirror
  ordered by serial; scope completeness comes from the mirror's metadata,
  not from in-process state.
* **Serials query API** — read-only, paginated routes for proof-set
  tooling; see [Admin API and RBAC](/0.3/deploy/admin-api/).
* **The completeness proof** — `authoritative-complete` is asserted only
  from mirror metadata, and a missed `reconcile_secs` bound on the
  timestamp feed downgrades the generation to `partial` loudly. See
  [Revocation Sources](/0.3/deploy/revocation-sources/).
