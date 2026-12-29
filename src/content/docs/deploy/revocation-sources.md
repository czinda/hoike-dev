---
title: "Revocation Sources"
description: "A signer produces bundles from one revocation source per CA. Since 0.2.0 every source is authenticated: a CRL must carry a signature that verifies…"
---

A signer produces bundles from one revocation source per CA. Since 0.2.0 every source is **authenticated**: a CRL must carry a signature that verifies under an independently configured issuer certificate, and a directory population is bound to the identity of the directory it came from. A source that cannot be authenticated never becomes a bundle.

| Source | `type` | Provides | Bundle completeness it can support |
|--------|--------|----------|------------------------------------|
| CRL file | `crl` with `path` | revoked serials | `partial` only |
| CRL by URL (0.4.0) | `crl` with `url` — `http://`, `https://`, or `ldap://` / `ldaps://` (builds with `dogtag-sync`) | revoked serials | `partial` only |
| 389 DS syncrepl | `dogtag-sync` | every issued certificate with status | `partial` or `authoritative-complete` |

## CRL sources

```toml
[[ca]]
label = "enterprise-ca"

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crl/enterprise-ca.crl"   # DER or PEM
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"      # required
```

> **With `path`, hoike does not fetch the CRL.** Something you operate — a timer, the CA's publisher, a transfer job — must place each new CRL at `path` (write to a temporary name and rename, so the signer never reads a partial file). A CRL that stops arriving is not an error until its `nextUpdate` passes; then generations stop and bundles age out. Alert on bundle age ([Monitoring and Alerting](/operate/monitoring/)). Since 0.4.0 the source takes `url` in place of `path` and the signer fetches the CRL itself — see [CRL by URL](#crl-by-url). 0.3.2 and earlier read a file only. hoike never follows a CRL distribution point taken from a certificate.

`issuer_cert` is **trusted configuration**, not a certificate discovered alongside the CRL. Its subject and public key must match the CA identity the bundle is scoped to; a mismatch is a configuration error. The standalone `hoike sign` command takes the same certificate through `--issuer`.

### CRL by URL

New in 0.4.0. With `url` in place of `path` — exactly one of the two — the signer fetches the CRL itself, on every signing pass and every urgent-revocation poll (at most once in ten seconds):

```toml
[ca.source]
type        = "crl"
url         = "http://crl.pki.example/enterprise.crl"
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"
# fetch_timeout_secs = 30         # total time for one fetch (default 30)
# max_bytes = 268435456           # largest CRL accepted (default 256 MiB)
# ca_cert = "/etc/hoike/crl-host-ca.pem"   # https only: the only CA trusted for the CRL host
```

- The fetched bytes go through the same checks as a file: issuer, signature, extensions and validity. Plain `http://` is acceptable for a CRL — it is signed. The URL is operator configuration, never taken from a request or a certificate.
- The last accepted CRL is cached in `state_db/crl-cache/<label>.crl`. Requests are conditional, so an unchanged CRL costs a `304`.
- **If the CRL host is down, signing continues from the cached CRL until its `nextUpdate`.** After that a pass fails exactly as it does with a stale file.
- A fetched CRL is cached only if it verifies and is valid now, and is **refused if it is older than the cached one** (by `cRLNumber`, else `thisUpdate`), so a replayed CRL cannot un-revoke a certificate.
- At most three redirects, never from `https` to `http`. Proxy environment variables are ignored and there is no proxy setting. `https://` trusts the public web roots unless `ca_cert` is set. Delta CRLs are not fetched.
- `hoike check` shows the URL and the cached CRL's remaining validity; `hoike check --online` also fetches and verifies it, writing nothing. `hoike sign --crl-url URL` fetches once for a one-shot bundle.

Metrics: `hoike_crl_fetch_total{ca,result}` (`fetched`, `not_modified`, `error`, `rejected`, `replayed`), `hoike_crl_fetch_age_seconds{ca}` and `hoike_crl_next_update_seconds{ca}`. Alerts: `HoikeCrlFetchFailing` and `HoikeCrlExpiringSoon` ([runbook](/operate/runbook/steady-state/#monitoring)). Audit events: `crl_fetched`, `crl_fetch_rejected`, `crl_fetch_replayed`.

Upstream tested the HTTP fetch against a test HTTP server only — no real CA's CRL host, and not over TLS.

### CRL from a directory

A CRL published in an LDAP directory is read the same way, from an RFC 4516 URL (0.4.0; needs a build with `dogtag-sync`):

```toml
[ca.source]
type        = "crl"
url         = "ldaps://ldap.pki.example/cn=Example%20CA,o=pki?certificateRevocationList;binary"
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"
# ca_cert = "/etc/hoike/ldap-host-ca.pem"        # the only CA trusted for the directory
# ldap_bind_dn = "uid=hoike,ou=services,o=pki"   # anonymous without it
# ldap_bind_password_env = "HOIKE_CRL_LDAP_PASSWORD"   # a variable name, never the password
# ldap_tls = "none"   # ldap:// only: stay in cleartext (default "starttls"); refused with a bind
```

- `ldaps://` is TLS from the start; `ldap://` upgrades with StartTLS before anything is sent, unless `ldap_tls = "none"`. A bind never goes over cleartext.
- The attribute is `certificateRevocationList` or `authorityRevocationList`, with or without `;binary`; `deltaRevocationList` is refused. Scope and filter are taken from the URL, base scope by default; at most 16 entries; referrals are not followed.
- The entry's `modifyTimestamp` is read first and the CRL only when it has changed. Where the attribute holds several CRLs, the newest one that verifies under `issuer_cert` is used.
- The cache, the fallback while the directory is down, the refusal of an older CRL, the metrics and the audit events are the same as for HTTP.

Upstream runs this against 389 DS in its `dogtag-live` CI job.

### Verification profile

0.3.1 widened the signature row: CRLs signed with ECDSA P-384 or P-521 and with RSASSA-PSS are accepted, where 0.3.0 rejected them — see [Signature Algorithms and Crypto Policy](/deploy/crypto-policy/#verification).

| Check | Behaviour |
|-------|-----------|
| Signature | Must verify under `issuer_cert`. Supported: ECDSA on P-256, P-384 and P-521 with SHA-256/384/512; RSA PKCS#1 v1.5 and RSASSA-PSS (MGF1, salt = digest length) with SHA-256/384/512 and 2048–8192-bit keys; ML-DSA-44/65/87. P-384, P-521 and PSS issuers are accepted from 0.3.1; other algorithms are rejected explicitly. |
| Issuer binding | CRL issuer name must equal the certificate subject; the authority key identifier, when present, must match. |
| Validity window | `thisUpdate` must be in the past and `nextUpdate` in the future, with a small clock-skew allowance. An expired or future-dated CRL is rejected; the previous bundle stays in service. |
| Delta and indirect CRLs | Rejected. hoike only consumes complete, direct CRLs. |
| Critical extensions | Unknown critical extensions cause rejection rather than being ignored. |

### Freshness and response validity

The signed response window is derived from the source, never the other way round. `validity_secs` and batch jitter can shorten a response's `nextUpdate` but cannot extend it past the CRL's own `nextUpdate`. A response's `thisUpdate` is the CRL's own `thisUpdate`, so its validity counts from when the CA issued the CRL, not from when hoike signed: `validity_secs` must be longer than the CA's CRL publication interval, and signing the same CRL again does not extend the window. Nothing in `hoike check` warns about a `validity_secs` that is too short; a CRL older than `validity_secs` makes the signing pass fail with `generated response would already be expired`. See the [Operations Runbook](/operate/runbook/outage-budget/).

### Why a CRL is always `partial`

A CRL enumerates revocations; it says nothing about which serials were ever issued. hoike therefore cannot distinguish "issued and good" from "never issued" and marks CRL-derived bundles `completeness = "partial"`. A serial with no entry is answered with the unsigned `unauthorized` error at serve time — never a fabricated `good`. Do not set `authoritative-complete` on a CRL source; the signer refuses it.

## 389 DS sources

The `dogtag-sync` source (build with `--features dogtag-sync`) synchronizes a Dogtag or Red Hat Certificate System certificate repository in 389 Directory Server. Since the issuance-mirror build, the signer's persistent state for this source is a **SQL mirror** (see [The Issuance Mirror](/evaluate/issuance-mirror/)): one database per CA label under `state_db`, populated by a configurable change feed.

```toml
[ca.source]
type              = "dogtag-sync"
ldap_url          = "ldaps://ds.pki.example.com:636"
base_dn           = "ou=certificateRepository,ou=ca,o=pki-ca-CA"
bind_dn           = "uid=hoike-reader,ou=people,o=pki-ca-CA"
bind_password_env = "HOIKE_LDAP_PASSWORD"          # prefer over bind_password
filter            = "(objectClass=certificateRecord)"
tls               = "ldaps"                        # see TLS and Mutual TLS
ca_cert           = "/etc/hoike/tls/ds-ca.pem"

feed              = "changelog"   # changelog | timestamp | syncrepl | fullpoll (default: changelog)
reconcile_secs    = 86400         # full-poll reconciliation bound (required for
                                  # authoritative-complete on the timestamp feed)
mirror_backend    = "sqlite"      # sqlite (default) | postgres | mariadb (build features)
mirror_dsn_env    = "HOIKE_MIRROR_DSN"  # env var NAME for the DSN; non-sqlite only
# mirror_tls_ca   = "/etc/hoike/db-ca.pem"      # postgres/mariadb: CA of the database server (required for TLS)
# mirror_tls_cert = "/etc/hoike/db-client.pem"  # optional client certificate, with
# mirror_tls_key  = "/etc/hoike/db-client.key"  # its private key
```

Grant the bind identity **read-only** access to the repository subtree: `read`, `search` and `compare` on the certificate repository, and on `cn=changelog` for the changelog feed. hoike reads Dogtag certificate records — `cn` (the decimal serial; `serialno` is a fallback), `certStatus`, `revokedOn`, `revInfo` (which holds the revocation reason) and `notAfter` — and, for the changelog and timestamp feeds, the directory's change metadata; it does not need the certificate blobs. `notAfter` supplies each certificate's expiry, which is what makes `archive_cutoff_secs` effective on this source.

### Status mapping

| Directory `certStatus` | Bundle entry |
|------------------------|--------------|
| `VALID` | `good` |
| `REVOKED`, `REVOKED_EXPIRED` | `revoked`, with `revokedOn` as the revocation time and the `CRLReasonExtension=<n>` field of `revInfo` as the reason; a missing or unparsable time, or an unparsable reason, fails the refresh |
| `INVALID`, `EXPIRED` | excluded from the snapshot entirely — no bundle entry is produced, so requests for these serials are answered like any other no-entry serial (the unsigned `unauthorized` error, or the signed unknown under `authoritative-complete` with a nonce) |
| missing or unrecognised | error — the refresh fails and no bundle is published |

A missing or unknown status is never treated as `good`.

Dogtag writes `revokedOn` as a date (`yyyyMMddHHmmssZ`, for example `20261030173328Z`) and has no separate reason attribute: the reason is inside `revInfo` (`20261030173328Z;CRLReasonExtension=1`). A bare integer in `revokedOn` is still taken as milliseconds.

> **0.3.2 and earlier got both wrong.** `revokedOn` was read as a count of milliseconds, which put every revocation in January 1970, and OCSP responses carried that time; the reason was asked for in a `revReason` attribute Dogtag does not have, so every revocation was served as `unspecified`. Both are fixed in 0.4.0. The set of attributes read is part of each mirror's binding, so **a signer with a `dogtag-sync` source re-reads the whole directory on its first sync after the upgrade**, which replaces the wrong times and reasons already stored. Plan for one full read per CA. See [Release Notes](/project/release-notes/#040--2026-12-28).

### Change feeds

`feed` selects how the mirror is kept current. Every feed applies changes through value-diffing upserts — identical rows are not rewritten and `changed_at` records when a row's values changed at the source, not when the signer last saw it.

| Feed | Steady-state cost | Delete visibility | Notes |
|------|-------------------|-------------------|-------|
| `changelog` (default) | Proportional to change rate | Direct | Reads the 389 DS retro changelog (`cn=changelog`). Two-sided gap detection: a trimmed log or a changenumber gap — at the start or, since 0.4.0, anywhere in a read — forces a full-poll reconciliation before any incremental state is trusted. Requires the retro changelog plugin; a directory without it (`rc 32`) escalates every sync to a full poll with a warning — set `feed = "timestamp"` or `"fullpoll"` there instead. |
| `timestamp` | Proportional to change rate | Via reconciliation only | Searches `modifyTimestamp` incrementals. Never deletes. **`authoritative-complete` requires `reconcile_secs`**, and a generation whose delete view is older than that bound downgrades to `partial` loudly (audit event, metric, admin field) instead of silently claiming completeness. |
| `syncrepl` | Proportional to change rate | Direct | The RFC 4533 path for directories that support the Sync Request control. On 389 DS it needs the Content Synchronization plugin **and** a retro changelog that records `nsuniqueid:targetUniqueId`; without that attribute the server reports no changes and no error, and hoike cannot tell. Content synchronisation cannot be paged: above the server's size limit (2,000 entries by default) the sync user needs `nsSizeLimit: -1`, and hoike stops with an error naming the limit otherwise. |
| `fullpoll` | One full directory search per batch | Direct | The fallback and the reconciliation vehicle. A 389 DS without the Content Synchronization plugin — the default install — rejects the sync control with `rc 12`, and the source detects that and falls back automatically. |

Any feed failure — protocol error, detected gap, changelog unavailable at migration time — resolves to a full-poll reconciliation for that sync. An interrupted reconciliation self-heals: the source degrades its feed position before clearing the population, so a crash restarts the rebuild instead of resuming deltas over a wiped mirror.

The changelog, timestamp and full-poll feeds page their searches (500 entries a page), so the directory's default 2,000-entry size limit does not stop them; in 0.3.2 and earlier a repository above that limit failed to load. 0.4.0 also fixes the syncrepl feed dropping every unchanged certificate on its second sync against 389 DS, and the changelog feed missing deletions when the retro changelog records `targetUniqueId`.

Upstream runs all four feeds against 389 DS 2.5 and 3.1 in CI, on records the tests write in Dogtag's form. No Dogtag CA has been used, and nothing has run at more than 2,500 records: check the chosen feed against your directory before relying on it.

Migrating from an older build (or starting a `changelog` feed with no cursor) costs exactly one full-poll reconciliation, not a re-bootstrap: the directory's current changelog position is read first, the population is reconciled second, and the durable cursor is written only once both succeed. The `rc 12` syncrepl fallback was verified against Dogtag 11.10 with 389-ds-base 2.4.6.

### State and migration

The mirror is the signer's single copy of truth for this source: bundle generation, the serials query API, and the completeness proof all read the same rows. SQLite (the default) stores one file per CA label at `state_db/mirror/<label>.sqlite3` and needs no DSN. PostgreSQL and MariaDB require their build features (`mirror-postgres`, `mirror-mariadb`) and a DSN supplied by **`mirror_dsn_env` — an environment-variable name; DSNs never appear in config files**.

The SQL backends take the channel from the DSN and the trust material from the configuration file (`mirror_tls_ca`, `mirror_tls_cert`, `mirror_tls_key`). There is no silent cleartext default:

| PostgreSQL `sslmode` | MariaDB `ssl-mode` | Result |
|---|---|---|
| `verify-full` | `VERIFY_IDENTITY` | TLS 1.2 or 1.3; the server certificate must chain to `mirror_tls_ca` and name the host in the DSN. Use this. |
| `verify-ca` | `VERIFY_CA` | TLS; chain checked, host name not. Accepted with a warning. |
| `require` | `REQUIRED` | Refused: encrypts without authenticating the server. |
| `prefer`, absent | `PREFERRED`, absent | Refused: the server could choose cleartext. |
| `disable` | `DISABLED` | Cleartext, with a loud warning at open — lab use only. Refused if `mirror_tls_*` is set. |

`mirror_tls_cert` and `mirror_tls_key` present a client certificate to a server that asks for one. `mirror_tls_*` with the SQLite mirror is a configuration error, and a MariaDB DSN carrying the client library's own TLS parameters is refused. `hoike check` reports the channel each mirror would use. In 0.3.2 and earlier every TLS-requesting value was refused, so cleartext was the only way to reach a SQL mirror.

**The MariaDB client trusts more than `mirror_tls_ca`**: it also accepts a server certificate from a public web CA for the DSN's host name. PostgreSQL trusts `mirror_tls_ca` and nothing else. Upstream tested mirror TLS against PostgreSQL 14 and 17 and MariaDB 10.11 and 11.4 containers in CI; managed and clustered databases are not tested.

| Migration case | What happens |
|----------------|--------------|
| Legacy JSON checkpoint (pre-mirror build) | Imports into the mirror on first open — no data loss. A `changelog`-feed CA then runs the one reconciliation described above to close the delete gap and establish the cursor. An interrupted import re-runs on the next open. |
| Legacy cookie-only file from 0.1.x | Ignored; a full refresh runs. |
| Upgrade from 0.3.2 or earlier to 0.4.0 | The set of attributes read changed, and it is part of the binding: one full re-read of the directory per CA on the first sync. |
| Changed source identity (endpoint, base, filter, bind identity, transport, CA identity — never the password) | New binding: the mirror is rebuilt from scratch. |

Operational consequences:

- Size the signer's storage and refresh window for a **full** repository load; it will happen after migration and after any source-identity change.
- Back up and restore the state directory as one unit; the mirror and the anti-rollback marks must stay consistent.
- Run one writer process per state directory — a second process holding the exclusive `.writer.lock` is rejected immediately (see [Anti-Rollback Protection](/operate/anti-rollback/)) — and one active signer per CA.

### `authoritative-complete`

Because directory feeds deliver positive issuance data, a directory-backed CA may set:

```toml
[[ca]]
label        = "enterprise-ca"
completeness = "authoritative-complete"
```

With this setting a serial that is absent from the population is provably never issued. A nonce-bearing request for such a serial gets a freshly signed RFC 6960 `certStatus: unknown` response — on the live path directly, or via a forwarding edge — which downstream tooling can treat as "not issued" because the bundle's manifest asserts that the population is complete. Without a nonce the provable answer degrades to the unsigned `unauthorized` error: a pre-signed bundle cannot carry a nonce.

The claim also follows the generation a node is serving. A scope counts as `authoritative-complete` only when the configuration **and** the admitted bundle's manifest both say so, and a signed `unknown` never outlives the generation's `nextUpdate`; a downgraded generation is answered `unauthorized` on every node that admits it until a complete one replaces it. In 0.3.2 and earlier the configured value alone decided ([#59](https://github.com/czinda/hoike/issues/59)).

The claim is feed-dependent. `changelog`, `syncrepl`, and `fullpoll` see deletions in the normal course of a sync, so the claim retains its meaning. The `timestamp` feed never sees deletions between reconciliations, so it may assert `authoritative-complete` only with `reconcile_secs` set — and the signer downgrades a generation to `partial`, loudly, when the bound is missed. No feed extension changes the bundle format: a downgraded generation carries the same `partial` value a CRL-sourced bundle does.

The completeness assertion is only made when a refresh **succeeds**; a failed or partial refresh keeps the previous generation and its completeness claim. Set it only when the bind identity's scope, base DN, and filter demonstrably cover every certificate the CA issues.

### Pruning expired entries (`archive_cutoff_secs`)

Because syncrepl delivers each certificate's `notAfter`, a directory-backed CA can bound bundle size by dropping long-expired certificates:

```toml
[[ca]]
label               = "enterprise-ca"
archive_cutoff_secs = 2592000   # drop entries expired more than 30 days ago
```

An entry is pruned only when its `notAfter` is known **and** `notAfter + archive_cutoff_secs` is already in the past. Entries with unknown expiry are never dropped, so a revoked certificate can never silently degrade to `unknown`. This is why the feature is a **no-op for CRL sources** (a CRL carries no per-certificate expiry) — `hoike check` warns if you set `archive_cutoff_secs > 0` on a CRL-backed CA. The default `0` disables pruning.

### `authoritative-complete`

Because syncrepl delivers positive issuance data, a directory-backed CA may set:

```toml
[[ca]]
label        = "enterprise-ca"
completeness = "authoritative-complete"
```

With this setting a serial that is absent from the population is provably never issued. A nonce-bearing request for such a serial gets a freshly signed RFC 6960 `certStatus: unknown` response — on the live path directly, or via a forwarding edge — which downstream tooling can treat as "not issued" because the bundle's manifest asserts that the population is complete. Without a nonce the provable answer degrades to the unsigned `unauthorized` error: a pre-signed bundle cannot carry a nonce. The completeness assertion is only made when a refresh **succeeds**; a failed or partial refresh keeps the previous generation and its completeness claim. Set it only when the bind identity's scope, base DN, and filter demonstrably cover every certificate the CA issues.

## Migration from 0.1.x

| Change | Action |
|--------|--------|
| `issuer_cert` is mandatory for CRL sources | Add it, or the signer refuses to start |
| Cookie-only sync files are ignored | Expect one full directory refresh after upgrade |
| `partial` is now the default completeness | Explicitly set `authoritative-complete` where it was previously implied |
| Delta and indirect CRLs no longer accepted | Point `path` at the complete CRL |
