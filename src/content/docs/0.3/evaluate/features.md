---
title: Feature index
description: Every hoike feature in one list, grouped by area, each with a link
  to the page that documents it.
slug: 0.3/evaluate/features
---

Every feature, grouped by area. "Implemented" here means the code exists and its tests pass; it is not a claim of production qualification. For what has and has not been qualified, see [What is and is not built](/0.3/project/delivery-status/).

## Serving

### Pre-Signed Responses

Responses are batch-signed by the signer tier and sealed into ahu bundles. Edge nodes serve stored bytes verbatim — no keys, no signing, no HSM access on the hot path.

[Read more](/0.3/evaluate/response-production/)

### Keyless Edge Nodes

Edge nodes hold no signing keys. An edge compromise cannot produce a false `good` — only denial of service or stale replay within `nextUpdate`.

[Read more](/0.3/deploy/edge/)

### Multi-CA Routing

One responder instance serves many CAs. Routing uses the `issuerKeyHash` multimap from each OCSP request's `CertID`, handling re-keyed and cross-signed CAs correctly.

[Read more](/0.3/deploy/multi-ca/)

### Hot-Reloadable Edges

Serving nodes re-read the bundle directory on a poll loop (`HOIKE_RELOAD_INTERVAL_SECS`, default 15s) with anti-rollback checks and atomic swap. A failed reload keeps the previous generation serving.

[Read more](/0.3/deploy/edge/)

### Nonce Policies

Per-CA nonce handling: `ignore` for pre-signed, `forward` to proxy upstream, `live` for on-demand signing with the client's nonce on signer nodes. Configuring `live` on an edge is a startup error.

[Read more](/0.3/deploy/nonce-policies/)

### Signed Unknown

Never-issued serials get freshly signed RFC 6960 `unknown` responses when the CA scope is `authoritative-complete` and the request carries a nonce. Keyless edges forward such requests to the signer.

[Read more](/0.3/evaluate/response-production/)

### Dual CertID

One `BasicOCSPResponse` carries both SHA-1 and SHA-256 `CertID` entries per RFC 9919. One signature, one payload, two index records. Log SHA-1 usage to track migration.

[Read more](/0.3/evaluate/rfc-support/)

## Bundles

### ahu Bundle Format

Self-describing containers with CBOR manifest, CMS `SignedData` seal, and a sorted index for O(log n) binary search. Seal verified on load against configured trust anchors.

[Read more](/0.3/evaluate/ahu-format/)

### Bundle Identity

Every generation carries a unique bundle ID that shows up in `ahu inspect`, `hoike check`, the admin API and the audit log — so “the file on this edge” and “the generation the signer produced” can be matched during an incident.

[Read more](/0.3/evaluate/ahu-format/)

### Anti-Rollback

Epoch chain with persisted high-water marks prevents replay of older generations. Fork detection catches duplicate signers immediately. Stale-generation alerts before `nextUpdate` expires.

[Read more](/0.3/operate/anti-rollback/)

### Air-Gap Ready

Bundles are sealed files that cross air gaps on removable media. An enclave node is an ordinary edge with no management plane — byte-identical code, only acquisition differs. The whole offline path (sign, carry, `hoike import`, serve) runs in CI on every pull request.

[Read more](/0.3/deploy/air-gap/)

### Zero-Copy Library

Serving nodes load full bundles into memory and answer lookups by binary search over the sorted index. For custom integrations, the ahu library offers `MmapBundle` zero-copy mmap access.

[Read more](/0.3/reference/rust-api/)

## Cryptography

### Post-Quantum Ready

ML-DSA-44, ML-DSA-65, and ML-DSA-87 signing as first-class configurations, not patches. Dual-algorithm bundles carry classical and post-quantum responses side by side, so there is no flag day.

[Read more](/0.3/evaluate/post-quantum/)

### Dual-Algorithm Bundles

One bundle carries both ECDSA and ML-DSA responses. Clients select via RFC 6960 §4.4.7.1 `PreferredSignatureAlgorithms`. No flag day needed for PQC migration.

[Read more](/0.3/evaluate/dual-algorithm/)

### Crypto Agility

Released in 0.3.1: OCSP signing with RSA (PKCS#1 v1.5 and PSS), P-384 and P-521 on file keys and PKCS#11 tokens, a `[crypto]` policy with CNSA-style profiles, and a token probe in `hoike check`. A profile restricts algorithms; it is not a compliance claim.

[Read more](/0.3/deploy/crypto-policy/)

### HSM Signing (PKCS#11)

OCSP responses signed via hardware security modules through `cryptoki` — batch signing and live nonce signing (`nonce_policy = "live"`) with PKCS#11 keys; the private key never leaves the module. Tested with Kryoptic; documented paths for Thales Luna, Entrust nShield, Utimaco, and FutureX. The server reads the PIN from an environment variable (`pin_env`) and never prompts.

[Read more](/0.3/deploy/signer/)

### Key Rotation

Checks the OCSP signing certificate before every generation. Warns before the deadline and runs a configurable `rotation_command` for CA-specific renewal. Delegated certs embedded per RFC 9919 §3.2.2.

[Read more](/0.3/operate/key-rotation/)

## Revocation and issuance data

### 389 DS Syncrepl

RFC 4533 Content Synchronization source for Dogtag certificate databases. Persistent sync cookie across signer cycles, with a full-poll fallback when the directory rejects the sync control. Provides positive issuance data for `authoritative-complete` bundles.

[Read more](/0.3/deploy/revocation-sources/)

### SQL Issuance Mirror

The signer's copy of truth for directory-backed CAs lives in a SQL mirror (SQLite by default; PostgreSQL and MariaDB behind build features). Four change feeds keep it current — retro changelog, modifyTimestamp, syncrepl, or full poll — with gap detection that falls back to a full reconciliation rather than trusting a hole in the change history.

[Read more](/0.3/evaluate/issuance-mirror/)

### Serials Query API

Read-only admin routes enumerate the issued-serial population over the mirror — paginated, with point lookups and a cursor-based change feed — so proof-set tooling never queries the CA's directory directly. Viewer role, audit-logged, cardinality-bounded metrics.

[Read more](/0.3/deploy/admin-api/)

## Fleet and management

### SWIM Gossip

Fleet visibility via the SWIM protocol (foca): membership, generation announcements, and a per-node view of which edges are behind. Gossip does not carry bundles — distribution is a shared volume, a copy job, or removable media — and it is never authoritative for status.

[Read more](/0.3/deploy/gossip/)

### Authenticated Gossip

Ed25519-signed generation announcements with per-node identity authorization (`auth_mode` required/permissive) and a documented fleet rollout.

[Read more](/0.3/deploy/gossip/)

### Admin API and Web UI

REST admin API with RBAC (Administrator / Operator / Viewer). React + PatternFly 6 dashboard for bundle management, CA status, signing, and OCSP query. Embedded in every release archive since 0.3.0 and in the container image.

[Read more](/0.3/deploy/web-ui/)

### Monitoring and Alerting

Prometheus metrics on a dedicated listener, 17 shipped alert rules with unit tests, and a Grafana dashboard. Bundle age, load failures, routing collisions and completeness downgrades are all first-class signals.

[Read more](/0.3/operate/monitoring/)

## Shipping and assurance

### Release Artifacts

Each release ships checksummed archives for x86-64 and arm64 Linux (glibc), static x86-64 musl, and Apple silicon, built with TLS, metrics, PKCS#11, the Dogtag adapter and the web UI, with licence texts alongside. The container image that is published is the exact image CI started, queried and scanned.

[Read more](/0.3/project/release-artifacts/)

### Deployment Packaging

Sandboxed systemd units for edge, signer and combined profiles, a two-tier compose example, and a distroless non-root image. Unit sandboxing is held by a CI exposure ceiling.

[Read more](/0.3/deploy/packaging/)

### Operations Runbook

The signer outage budget, bundle distribution, failure triage by load-failure reason, backup and restore, upgrade, key rotation and measured capacity — written from running the release, not from the design.

[Read more](/0.3/operate/runbook/)

### Audit-Hardened

October 2026 promise-to-code audit closed all 12 findings: fail-closed bundle admission, seal/OCSP key separation, exclusive state writers. `cargo audit` and `cargo deny` gate every pull request.

[Read more](/0.3/evaluate/security-audit-2026-10/)
