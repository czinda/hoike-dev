---
title: "The Issuance Mirror"
description: "The issuance mirror is the signer's persistent copy of a directory-backed CA's certificate population: every issued serial with its status, revocation…"
---

The issuance mirror is the signer's persistent copy of a directory-backed
CA's certificate population: every issued serial with its status, revocation
details, and expiry. It replaced the JSON checkpoint that earlier builds
wrote for the `dogtag-sync` source. One database holds one CA scope; there
is no second copy of the data to drift — bundle generation, the
[serials query API](/deploy/admin-api/), and the completeness proof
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
| PostgreSQL | `mirror-postgres` | `mirror_dsn_env` names an environment variable holding the DSN | TLS requires an explicit decision in the DSN. Trusts only `mirror_tls_ca`. |
| MariaDB | `mirror-mariadb` | same | Same TLS contract, with one difference in trust (below); the session pins `STRICT_TRANS_TABLES` so oversized values fail loudly instead of truncating. |

Since 0.4.0 `mirror-postgres` and `mirror-mariadb` are features of the
`hoike` binary (`cargo build --features mirror-postgres`). In 0.3.2 and
earlier they existed on the `hoike-sign` crate only. The same connection
code carries the [signer lease](/operate/runbook/steady-state/#signer-lease).

The DSN never appears in a configuration file. `mirror_dsn_env` holds an
environment-variable *name*, following the same indirection as
`bind_password_env`.

Both non-sqlite backends gate TLS at open, and there is no silent cleartext
default:

| DSN value (PostgreSQL / MariaDB) | Result |
|---|---|
| `sslmode=verify-full` / `ssl-mode=VERIFY_IDENTITY` | Connects over TLS 1.2 or 1.3 and verifies the server certificate and host name against the CA named by `mirror_tls_ca`. *0.4.0* |
| `sslmode=verify-ca` / `ssl-mode=VERIFY_CA` | Accepted with a warning: the certificate is verified, the host name is not. *0.4.0* |
| `sslmode=require` / `ssl-mode=REQUIRED` | Refused, with an error that names the verifying mode: they encrypt without authenticating the server. |
| `sslmode=disable` / `ssl-mode=DISABLED` | Cleartext, by explicit opt-out, with a loud warning. |

`mirror_tls_cert` and `mirror_tls_key` present a client certificate.
`hoike check` reports the channel each mirror would use. `mirror_tls_*`
with the SQLite mirror, or with a cleartext DSN, is a configuration error,
and a MariaDB DSN carrying the client library's own TLS parameters
(`root_cert_path`, `danger_accept_invalid_certs` and the like) is refused:
trust material comes from the configuration file.

In 0.3.2 and earlier every TLS-requesting value was refused with a
connector-not-implemented error, so cleartext was the only way to connect.

**The MariaDB client also accepts a certificate from a public web CA**, not
only one issued by `mirror_tls_ca`: the `mysql` client library adds the
public web roots unconditionally. PostgreSQL trusts only `mirror_tls_ca`.
Neither connection checks certificate revocation, and the trust anchor is a
CA bundle: pinning one leaf certificate is not offered.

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

- **Bundle generation** — the signer's snapshot streams from the mirror
  ordered by serial; scope completeness comes from the mirror's metadata,
  not from in-process state.
- **Serials query API** — read-only, paginated routes for proof-set
  tooling; see [Admin API and RBAC](/deploy/admin-api/).
- **The completeness proof** — `authoritative-complete` is asserted only
  from mirror metadata, and a missed `reconcile_secs` bound on the
  timestamp feed downgrades the generation to `partial` loudly. See
  [Revocation Sources](/deploy/revocation-sources/).

## What has been run against real servers

This records test evidence. It is not a statement that a production
database or Dogtag deployment is qualified.

### PostgreSQL and MariaDB

Since 0.4.0 the CI job `sql-mirrors` runs on every change against
PostgreSQL 14 and 17 and MariaDB 10.11 and 11.4, on x86-64 Linux, in three
parts: the store suite in cleartext; a TLS lab
(`scripts/sql-mirror-tls-lab.sh`) with a throwaway CA; and the store suite
again over `verify-full` / `VERIFY_IDENTITY`. The TLS lab checks that the
right CA and name connect and the server reports a TLS 1.2 or 1.3 session,
and that a wrong host name, a CA that did not issue the certificate, an
expired certificate, and a server with TLS off are each refused with no
fallback to cleartext. A user that requires a client certificate is admitted
with one and refused without. Both backends pass every case.

Not tested:

- Managed database services, connection poolers (PgBouncer, ProxySQL,
  MaxScale) and clustered or replicated servers, including failover while
  the signer is connected.
- MySQL itself. Only MariaDB was run.
- RSA server certificates (the lab issues ECDSA P-256 only), and servers
  limited to TLS 1.1 or older, to which rustls will not connect.
- Server versions other than the four above, and platforms other than
  x86-64 Linux.
- Throughput, large populations, and behaviour when the connection drops
  mid-sync or the server runs out of space.
- Certificate rotation on a running signer. The CA and client certificate
  are read when the store opens.

The MariaDB client connects to the first address a host name resolves to
and does not try the others.

### 389 DS change feeds

Since 0.4.0 the CI job `dogtag-live` runs all four feeds against a live
389 DS 2.5 and 3.1 (`crates/hoike-sign/tests/dogtag_live.rs`, thirteen
tests; `scripts/389ds-lab.sh` starts the servers). The scenarios cover a
first load, issue / revoke / release from hold, deletion, a trimmed or
emptied changelog, a change missing from the middle of the changelog,
directories without the retro changelog or Content Synchronization plugin, a
server restart between syncs, 2,500 records against the 2,000-entry default
size limit, and LDAPS and StartTLS. Both server versions pass every one.

**There is no Dogtag CA in the lab.** The tests write the certificate
records themselves, in the form Dogtag's record mappers use. That leaves
unchecked the full attribute set a CA writes, the order and grouping of the
modifications a revocation makes, records written by PKI 10.x, and the v3
random serial number scheme end to end.

The live runs found seven defects that the unit tests could not see, all
fixed in 0.4.0 and all affecting signers with a `dogtag-sync` source on
0.3.2 and earlier:

- Revocation times were read as milliseconds where Dogtag writes a date, so
  every revocation was dated in January 1970, and OCSP responses carried
  that time.
- Revocation reasons were never read. Every revocation was served as
  `unspecified`.
- The syncrepl feed dropped every unchanged certificate on its second sync,
  leaving the signer to answer *unknown* for them.
- The changelog feed missed deletions when the retro changelog records
  `targetUniqueId`.
- The changelog feed did not notice a change missing from the middle of the
  changelog.
- A repository above the directory's size limit (2,000 entries by default)
  failed to load. The changelog, timestamp and full-poll feeds now page
  their searches. The syncrepl feed cannot; it stops with an error naming
  `nsSizeLimit`.
- The `serialno` fallback did not strip that attribute's two-digit length
  prefix.

Two consequences for an upgrade:

- **A signer with a `dogtag-sync` source re-reads the whole directory on its
  first sync after the upgrade**, which also replaces the wrong times and
  reasons already stored. Plan for one full read per CA.
- The syncrepl feed on 389 DS needs the retro changelog to record
  `nsuniqueid:targetUniqueId`. Without it the server reports no changes and
  no error, and **hoike cannot detect this**: the feed serves its first load
  forever.

Not tested: a directory populated by a Dogtag CA, on any PKI version;
anything above 2,500 records; a connection cut in the middle of a refresh; a
directory restored from an older backup; replicated topologies; TLS on the
changelog, timestamp and syncrepl feeds (they share the connection code the
full-poll TLS test uses); 389 DS 1.4 (RHEL 8); and any directory server
other than 389 DS. The full list is in
[`docs/qualification/389ds.md`](https://github.com/czinda/hoike/blob/main/docs/qualification/389ds.md)
and
[`docs/qualification/sql-mirrors.md`](https://github.com/czinda/hoike/blob/main/docs/qualification/sql-mirrors.md).
