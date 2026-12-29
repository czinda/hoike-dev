---
title: Revocation Sources
description: "A signer produces bundles from one revocation source per CA. Since
  0.2.0 every source is authenticated: a CRL must carry a signature that
  verifies…"
slug: 0.3/deploy/revocation-sources
---

A signer produces bundles from one revocation source per CA. Since 0.2.0 every source is **authenticated**: a CRL must carry a signature that verifies under an independently configured issuer certificate, and a directory population is bound to the identity of the directory it came from. A source that cannot be authenticated never becomes a bundle.

| Source | `type` | Provides | Bundle completeness it can support |
|--------|--------|----------|------------------------------------|
| CRL file | `crl` | revoked serials | `partial` only |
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

> **hoike does not fetch CRLs.** `path` is a local file; nothing in hoike downloads from a CRL distribution point, and there is no HTTP source type. Something you operate — a timer, the CA's publisher, a transfer job — must place each new CRL at `path` (write to a temporary name and rename, so the signer never reads a partial file). A CRL that stops arriving is not an error until its `nextUpdate` passes; then generations stop and bundles age out. Alert on bundle age ([Monitoring and Alerting](/0.3/operate/monitoring/)).

`issuer_cert` is **trusted configuration**, not a certificate discovered alongside the CRL. Its subject and public key must match the CA identity the bundle is scoped to; a mismatch is a configuration error. The standalone `hoike sign` command takes the same certificate through `--issuer`.

### Verification profile

0.3.1 widened the signature row: CRLs signed with ECDSA P-384 or P-521 and with RSASSA-PSS are accepted, where 0.3.0 rejected them — see [Signature Algorithms and Crypto Policy](/0.3/deploy/crypto-policy/#verification).

| Check | Behaviour |
|-------|-----------|
| Signature | Must verify under `issuer_cert`. Supported: ECDSA on P-256, P-384 and P-521 with SHA-256/384/512; RSA PKCS#1 v1.5 and RSASSA-PSS (MGF1, salt = digest length) with SHA-256/384/512 and 2048–8192-bit keys; ML-DSA-44/65/87. P-384, P-521 and PSS issuers are accepted from 0.3.1; other algorithms are rejected explicitly. |
| Issuer binding | CRL issuer name must equal the certificate subject; the authority key identifier, when present, must match. |
| Validity window | `thisUpdate` must be in the past and `nextUpdate` in the future, with a small clock-skew allowance. An expired or future-dated CRL is rejected; the previous bundle stays in service. |
| Delta and indirect CRLs | Rejected. hoike only consumes complete, direct CRLs. |
| Critical extensions | Unknown critical extensions cause rejection rather than being ignored. |

### Freshness and response validity

The signed response window is derived from the source, never the other way round. `validity_secs` and batch jitter can shorten a response's `nextUpdate` but cannot extend it past the CRL's own `nextUpdate`. A response's `thisUpdate` is the CRL's own `thisUpdate`, so its validity counts from when the CA issued the CRL, not from when hoike signed: `validity_secs` must be longer than the CA's CRL publication interval, and signing the same CRL again does not extend the window. Nothing in `hoike check` warns about a `validity_secs` that is too short; a CRL older than `validity_secs` makes the signing pass fail with `generated response would already be expired`. See the [Operations Runbook](/0.3/operate/runbook/outage-budget/).

### Why a CRL is always `partial`

A CRL enumerates revocations; it says nothing about which serials were ever issued. hoike therefore cannot distinguish "issued and good" from "never issued" and marks CRL-derived bundles `completeness = "partial"`. A serial with no entry is answered with the unsigned `unauthorized` error at serve time — never a fabricated `good`. Do not set `authoritative-complete` on a CRL source; the signer refuses it.

## 389 DS sources

The `dogtag-sync` source (build with `--features dogtag-sync`) synchronizes a Dogtag or Red Hat Certificate System certificate repository in 389 Directory Server. Since the issuance-mirror build, the signer's persistent state for this source is a **SQL mirror** (see [The Issuance Mirror](/0.3/evaluate/issuance-mirror/)): one database per CA label under `state_db`, populated by a configurable change feed.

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
```

Grant the bind identity **read-only** access to the repository subtree. hoike requests only `cn`, `serialno`, `certStatus`, `revokedOn`, `revReason`, `notAfter`, and (for the changelog and timestamp feeds) the directory's change metadata; it does not need the certificate blobs. `notAfter` supplies each certificate's expiry, which is what makes `archive_cutoff_secs` effective on this source.

### Status mapping

| Directory `certStatus` | Bundle entry |
|------------------------|--------------|
| `VALID` | `good` |
| `REVOKED`, `REVOKED_EXPIRED` | `revoked`, with `revokedOn` as the revocation time and `revReason` as the reason; a missing or unparsable time or reason fails the refresh |
| `INVALID`, `EXPIRED` | excluded from the snapshot entirely — no bundle entry is produced, so requests for these serials are answered like any other no-entry serial (the unsigned `unauthorized` error, or the signed unknown under `authoritative-complete` with a nonce) |
| missing or unrecognised | error — the refresh fails and no bundle is published |

A missing or unknown status is never treated as `good`.

Dogtag stores `revokedOn` as an LDAP GeneralizedTime (`20261030173328Z`), not epoch seconds. Both forms are accepted; any other format fails the refresh.

### Change feeds

`feed` selects how the mirror is kept current. Every feed applies changes through value-diffing upserts — identical rows are not rewritten and `changed_at` records when a row's values changed at the source, not when the signer last saw it.

| Feed | Steady-state cost | Delete visibility | Notes |
|------|-------------------|-------------------|-------|
| `changelog` (default) | Proportional to change rate | Direct | Reads the 389 DS retro changelog (`cn=changelog`). Two-sided gap detection: a trimmed log or a changenumber gap forces a full-poll reconciliation before any incremental state is trusted. Requires the retro changelog plugin; a directory without it (`rc 32`) escalates every sync to a full poll with a warning — set `feed = "timestamp"` or `"fullpoll"` there instead. |
| `timestamp` | Proportional to change rate | Via reconciliation only | Searches `modifyTimestamp` incrementals. Never deletes. **`authoritative-complete` requires `reconcile_secs`**, and a generation whose delete view is older than that bound downgrades to `partial` loudly (audit event, metric, admin field) instead of silently claiming completeness. |
| `syncrepl` | Proportional to change rate | Direct | The retained RFC 4533 path for directories that support the Sync Request control. |
| `fullpoll` | One full directory search per batch | Direct | The fallback and the reconciliation vehicle. This is what 389 DS actually does in practice: it rejects the sync control with `rc 12`, and the source detects that and falls back automatically. |

Any feed failure — protocol error, detected gap, changelog unavailable at migration time — resolves to a full-poll reconciliation for that sync. An interrupted reconciliation self-heals: the source degrades its feed position before clearing the population, so a crash restarts the rebuild instead of resuming deltas over a wiped mirror.

Migrating from an older build (or starting a `changelog` feed with no cursor) costs exactly one full-poll reconciliation, not a re-bootstrap: the directory's current changelog position is read first, the population is reconciled second, and the durable cursor is written only once both succeed. The `rc 12` syncrepl fallback was verified against Dogtag 11.10 with 389-ds-base 2.4.6.

### State and migration

The mirror is the signer's single copy of truth for this source: bundle generation, the serials query API, and the completeness proof all read the same rows. SQLite (the default) stores one file per CA label at `state_db/mirror/<label>.sqlite3` and needs no DSN. PostgreSQL and MariaDB require their build features (`mirror-postgres`, `mirror-mariadb`) and a DSN supplied by **`mirror_dsn_env` — an environment-variable name; DSNs never appear in config files**.

The SQL backends require an explicit TLS decision in the DSN. Cleartext needs an explicit opt-out (`sslmode=disable` / `ssl-mode=DISABLED`) and logs a loud FTP-ITT.1 warning at open; TLS-requesting values fail with a connector-not-implemented error (a rustls connector is a tracked follow-up). There is no silent cleartext default.

| Migration case | What happens |
|----------------|--------------|
| Legacy JSON checkpoint (pre-mirror build) | Imports into the mirror on first open — no data loss. A `changelog`-feed CA then runs the one reconciliation described above to close the delete gap and establish the cursor. An interrupted import re-runs on the next open. |
| Legacy cookie-only file from 0.1.x | Ignored; a full refresh runs. |
| Changed source identity (endpoint, base, filter, bind identity, transport, CA identity — never the password) | New binding: the mirror is rebuilt from scratch. |

Operational consequences:

* Size the signer's storage and refresh window for a **full** repository load; it will happen after migration and after any source-identity change.
* Back up and restore the state directory as one unit; the mirror and the anti-rollback marks must stay consistent.
* Run one writer process per state directory — a second process holding the exclusive `.writer.lock` is rejected immediately (see [Anti-Rollback Protection](/0.3/operate/anti-rollback/)) — and one active signer per CA.

### `authoritative-complete`

Because directory feeds deliver positive issuance data, a directory-backed CA may set:

```toml
[[ca]]
label        = "enterprise-ca"
completeness = "authoritative-complete"
```

With this setting a serial that is absent from the population is provably never issued. A nonce-bearing request for such a serial gets a freshly signed RFC 6960 `certStatus: unknown` response — on the live path directly, or via a forwarding edge — which downstream tooling can treat as "not issued" because the bundle's manifest asserts that the population is complete. Without a nonce the provable answer degrades to the unsigned `unauthorized` error: a pre-signed bundle cannot carry a nonce.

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
