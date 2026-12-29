---
title: Feature index
description: Every hoike feature in one list, grouped by area, each with a link to the page that documents it.
---

Every feature, grouped by area. "Implemented" here means the code exists and its tests pass; it is not a claim of production qualification. For what has and has not been qualified, see [What is and is not built](/project/delivery-status/).

## Serving

### Pre-Signed Responses

Responses are batch-signed by the signer tier and sealed into ahu bundles. Edge nodes serve stored bytes verbatim — no keys, no signing, no HSM access on the hot path.

[Read more](/evaluate/response-production/)

### Keyless Edge Nodes

Edge nodes hold no signing keys. An edge compromise cannot produce a false `good` — only denial of service or stale replay within `nextUpdate`.

[Read more](/deploy/edge/)

### Multi-CA Routing

One responder instance serves many CAs. Routing uses the `issuerKeyHash` multimap from each OCSP request's `CertID`, handling re-keyed and cross-signed CAs correctly.

[Read more](/deploy/multi-ca/)

### Hot-Reloadable Edges

Serving nodes re-read the bundle directory on a poll loop (`HOIKE_RELOAD_INTERVAL_SECS`, default 15s) with anti-rollback checks and atomic swap. A failed reload keeps the previous generation serving. Since 0.4.0 the poll loads a bundle only when its file changed.

[Read more](/deploy/edge/)

### Nonce Policies

Per-CA nonce handling: `ignore` for pre-signed, `forward` to proxy upstream, `live` for on-demand signing with the client's nonce on signer nodes. Configuring `live` on an edge is a startup error.

[Read more](/deploy/nonce-policies/)

### Signed Unknown

Never-issued serials get freshly signed RFC 6960 `unknown` responses when the CA scope is `authoritative-complete` and the request carries a nonce. Keyless edges forward such requests to the signer. Since 0.4.0 the answer follows the generation being served: a downgraded generation is answered `unauthorized`, an expired one `tryLater`.

[Read more](/evaluate/request-path/)

### Dual CertID

One `BasicOCSPResponse` carries both SHA-1 and SHA-256 `CertID` entries per RFC 9919. One signature, one payload, two index records. Log SHA-1 usage to track migration.

[Read more](/evaluate/rfc-support/)

### CertID Matching With or Without NULL

New in 0.4.0. A CertID finds its entry whether or not its digest algorithm carries a NULL parameter, for SHA-1 and the SHA-2 family, pre-signed and live. Bundles do not change.

[Read more](/evaluate/request-path/)

### Multi-CertID Handling

New in 0.4.0. `server.multi_certid` decides what a request with more than one `CertID` gets: an answer for the first (the default) or `malformedRequest`. Either way the request is counted and logged. One `CertID` per request is the RFC 9919 profile and the design.

[Read more](/evaluate/request-path/)

### Health Probes

New in 0.4.0. `server.health_listen` serves `GET /healthz` and `GET /readyz` on a plain-HTTP listener, never on the OCSP port. `/readyz` is 503 when a CA has no bundle or the clock is outside its validity window, so a load balancer can take a node with an expired bundle out of rotation. Readiness does not say the bundle is the newest one.

[Read more](/operate/monitoring/)

### Less Work per Request

New in 0.4.0. A node answering from a bundle no longer decodes the stored response or formats its cache headers for every request: about 2.0 µs of its own time where it took 4.6 µs (ECDSA P-256), and 18 allocations where it made 62. Measured in process on one laptop; what is sent is unchanged, octet for octet.

[Read more](/evaluate/request-path/)

## Bundles

### ahu Bundle Format

Self-describing containers with CBOR manifest, CMS `SignedData` seal, and a sorted index for O(log n) binary search. Seal verified on load against configured trust anchors.

[Read more](/evaluate/ahu-format/)

### Bundle Identity

Every generation carries a unique bundle ID that shows up in `ahu inspect`, `hoike check`, the admin API and the audit log — so “the file on this edge” and “the generation the signer produced” can be matched during an incident.

[Read more](/evaluate/ahu-format/)

### Anti-Rollback

Epoch chain with persisted high-water marks prevents replay of older generations. Fork detection catches duplicate signers immediately. Stale-generation alerts before `nextUpdate` expires.

[Read more](/operate/anti-rollback/)

### Chained Generations

New in 0.4.0, off by default. With `signer.chain_generations = true` each generation carries the digest of the manifest it follows, so an edge refuses a next-epoch generation built on a different predecessor. A chained full bundle may skip generations but not fork. Upgrade every edge first: readers from 0.3.2 and earlier refuse every chained generation after one they missed.

[Read more](/operate/anti-rollback/)

### Delta Generations

New in 0.4.0, off by default. With `urgent_revocation = "delta"` an off-cycle pass signs only the newly revoked certificates and writes the result as a full bundle and as a delta. A node never serves a delta: it rebuilds the signer's full bundle from the delta and the generation it holds, byte for byte or not at all, and admits that bundle as it would any other. Not run at scale or across hosts.

[Read more](/deploy/signer/)

### Deltas Between Any Two Generations

New in 0.4.0. `ahu delta BASE TARGET` builds, without a key, the delta that carries one full bundle to a holder of an earlier one, and `hoike sign --config` runs one signing pass and can write that delta. Together they carry a later generation across an air gap as only what changed. The saving needs `incremental_signing`: a delta between two whole generations is larger than the bundle.

[Read more](/deploy/air-gap/)

### Air-Gap Ready

Bundles are sealed files that cross air gaps on removable media. An enclave node is an ordinary edge with no management plane — byte-identical code, only acquisition differs. The whole offline path (sign, carry, `hoike import`, serve) runs in CI on every pull request, and since 0.4.0 it carries the later generation as a delta.

[Read more](/deploy/air-gap/)

### Zero-Copy Library

Serving nodes load full bundles into memory and answer lookups by binary search over the sorted index. For custom integrations, the ahu library offers `MmapBundle` zero-copy mmap access.

[Read more](/reference/rust-api/)

## Cryptography

### Post-Quantum Ready

ML-DSA-44, ML-DSA-65, and ML-DSA-87 signing as first-class configurations, not patches. Dual-algorithm bundles carry classical and post-quantum responses side by side, so there is no flag day.

[Read more](/evaluate/post-quantum/)

### Dual-Algorithm Bundles

One bundle carries both ECDSA and ML-DSA responses. Clients select via RFC 6960 §4.4.7.1 `PreferredSignatureAlgorithms`. No flag day needed for PQC migration.

[Read more](/evaluate/dual-algorithm/)

### Crypto Agility

Released in 0.3.1: OCSP signing with RSA (PKCS#1 v1.5 and PSS), P-384 and P-521 on file keys and PKCS#11 tokens, a `[crypto]` policy with CNSA-style profiles, and a token probe in `hoike check`. A profile restricts algorithms; it is not a compliance claim.

[Read more](/deploy/crypto-policy/)

### HSM Signing (PKCS#11)

OCSP responses signed via hardware security modules through `cryptoki` — batch signing and live nonce signing (`nonce_policy = "live"`) with PKCS#11 keys; the private key never leaves the module. Tested with Kryoptic; documented paths for Thales Luna, Entrust nShield, Utimaco, and FutureX. The server reads the PIN from an environment variable (`pin_env`) and never prompts.

[Read more](/deploy/signer/)

### Key Rotation

Checks the OCSP signing certificate before every generation and, since 0.4.0, on the `key_rotation.check_interval_hours` interval between passes. Warns before the deadline and runs a configurable `rotation_command` for CA-specific renewal. Delegated certs embedded per RFC 9919 §3.2.2.

[Read more](/operate/key-rotation/)

## Signing

### Standby Signer and Failover

New in 0.4.0. `[signer] standby = true` starts a node that loads and checks all its signing material, follows the bundles delivered to it, and signs nothing until an Administrator activates it. A signer that hears another node's generation for a CA it signs records it, and can be set to stop signing. There is no election in this mode: proving the old signer is stopped is the operator's step.

[Read more](/deploy/signer/)

### Signer Lease

New in 0.4.0, off by default. `[signer.lease]` lets several signer hosts for a CA run as active signers, with one row per CA in a shared PostgreSQL or MariaDB database deciding which one signs. A signer paused or partitioned past its lease discards the bundle it signed instead of publishing it. The lease database becomes a signing dependency. Tested with two signer processes on one host; no clustered or managed database and no real partition.

[Read more](/deploy/signer/)

### Incremental Signing

New in 0.4.0, off by default. With `incremental_signing = true` a scheduled pass keeps a certificate's responses when they still state the source's status and have half their validity left, signs the rest, and publishes a whole bundle. It saves signatures, which is HSM time, not I/O, and outage tolerance becomes about half the validity. Not measured on a large CA or an HSM.

[Read more](/deploy/signer/)

### Parallel Signing

New in 0.4.0. `[signer] sign_threads` signs a pass on several threads (default 1); the bundle does not depend on the thread count. One million ECDSA P-256 entries on one laptop, single runs: 47.2 s on one thread, 10.0 s on eight. With a PKCS#11 key the session pool bounds the useful count.

[Read more](/deploy/signer/)

## Revocation and issuance data

### CRL From a URL or a Directory

New in 0.4.0. A CRL source takes `url` in place of `path`: `http://` or `https://`, or `ldap://` and `ldaps://` in builds with `dogtag-sync`. The signer fetches the CRL itself, caches the last accepted one, and signs from the cache while the CRL host is down, until the CRL's `nextUpdate`. A fetched CRL that does not verify, or is older than the cached one, is refused. HTTP is tested against a test server only; LDAP against 389 DS.

[Read more](/deploy/revocation-sources/)

### 389 DS Syncrepl

RFC 4533 Content Synchronization source for Dogtag certificate databases. Persistent sync cookie across signer cycles, with a full-poll fallback when the directory rejects the sync control. Provides positive issuance data for `authoritative-complete` bundles.

[Read more](/deploy/revocation-sources/)

### SQL Issuance Mirror

The signer's copy of truth for directory-backed CAs lives in a SQL mirror (SQLite by default; PostgreSQL and MariaDB behind build features, with verified TLS since 0.4.0). Four change feeds keep it current — retro changelog, modifyTimestamp, syncrepl, or full poll — with gap detection that falls back to a full reconciliation rather than trusting a hole in the change history. Since 0.4.0 the feeds run against a live 389 DS in CI; no Dogtag CA has been used.

[Read more](/evaluate/issuance-mirror/)

### Serials Query API

Read-only admin routes enumerate the issued-serial population over the mirror — paginated, with point lookups and a cursor-based change feed — so proof-set tooling never queries the CA's directory directly. Viewer role, audit-logged, cardinality-bounded metrics.

[Read more](/deploy/admin-api/)

## Fleet and management

### SWIM Gossip

Fleet visibility via the SWIM protocol (foca): membership, generation announcements, and a per-node view of which edges are behind. By default gossip does not carry bundles — distribution is a shared volume, a copy job, or removable media — and it is never authoritative for status.

[Read more](/deploy/gossip/)

### Bundles Over Gossip (Pull-on-Announce)

New in 0.4.0, off by default. A node with `server.publish_bundles` serves the bundles it holds; a node with `[gossip.pull]` fetches an announced generation newer than its own and installs it with the admission `hoike import` performs. A node's first bundle still arrives by file or `hoike import`. Tested between processes on one host over `http://`; the TLS fetch and a real network are not.

[Read more](/deploy/gossip/)

### Fleet Freshness From One Node

New in 0.4.0. A node reduces the announcements it has heard to one line for each other node: how many epochs behind the newest it is, and when it last said so. Scraping one node that hears the fleet covers every edge, with two shipped alerts. It is what each node says it holds, not a probe of what it answers.

[Read more](/operate/monitoring/)

### Revocation Propagation Time

New in 0.4.0. The signer writes the latest revocation time among a generation's entries into the manifest, and each node exports how long it took to start serving it. The clock starts at the CA's revocation time. The generation a node starts with is not measured, and no alert rule ships.

[Read more](/operate/monitoring/)

### Authenticated Gossip

Ed25519-signed generation announcements with per-node identity authorization (`auth_mode` required/permissive) and a documented fleet rollout.

[Read more](/deploy/gossip/)

### Admin API and Web UI

REST admin API with RBAC (Administrator / Operator / Viewer). React + PatternFly 6 dashboard for bundle management, CA status, signing, and OCSP query. Embedded in every release archive since 0.3.0 and in the container image.

[Read more](/deploy/web-ui/)

### Monitoring and Alerting

Prometheus metrics on a dedicated listener, 30 shipped alert rules with unit tests (17 in 0.3.2), and a Grafana dashboard. Bundle age, load failures, routing collisions and completeness downgrades are all first-class signals.

[Read more](/operate/monitoring/)

### Chained Audit File

New in 0.4.0, off by default. `[audit] path` keeps a second copy of every audit event in a file of its own, one JSON record a line, each carrying the SHA-256 of the line before. `hoike audit verify` reports a record that was changed, removed or inserted; a file cut short shows only against a head kept elsewhere. Optional Ed25519 checkpoints sign for the records, and `journal = true` hands them to journald to be forwarded off the host. The checkpoint key is a file: it does not hold against the service account or root.

[Read more](/operate/audit-logging/)

### Audit Events for Operators

New in 0.4.0. Login, failed login, logout and an operator's reload write audit events with the operator's name; on-demand signing events carry the operator; key rotation writes an event.

[Read more](/operate/audit-logging/)

## Shipping and assurance

### Release Artifacts

Each release ships checksummed archives for x86-64 and arm64 Linux (glibc), static x86-64 musl, and Apple silicon, built with TLS, metrics, PKCS#11, the Dogtag adapter and the web UI, with licence texts alongside. The container image that is published is the exact image CI started, queried and scanned.

[Read more](/project/release-artifacts/)

### Deployment Packaging

Sandboxed systemd units for edge, signer and combined profiles, a two-tier compose example, and a distroless non-root image. Unit sandboxing is held by a CI exposure ceiling.

[Read more](/deploy/packaging/)

### Operations Runbook

The signer outage budget, bundle distribution, failure triage by load-failure reason, backup and restore, upgrade, key rotation and measured capacity — written from running the release, not from the design.

[Read more](/operate/runbook/)

### Audit-Hardened

October 2026 promise-to-code audit closed all 12 findings: fail-closed bundle admission, seal/OCSP key separation, exclusive state writers. `cargo audit` and `cargo deny` gate every pull request.

[Read more](/evaluate/security-audit-2026-10/)
