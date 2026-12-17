# Release Notes

A summary of each hoike release. The full record, including every advisory and
fix, is the upstream
[`CHANGELOG.md`](https://github.com/czinda/hoike/blob/main/CHANGELOG.md).
Status words describe *implementation*, never production qualification or any
certification. Before upgrading, read [Upgrading](../operator/upgrading.md).

> The latest tagged release is **v0.3.0**. 0.3.1 is the version on `main`; until
> it is tagged, its features need a [build from source](../quickstart/install.md)
> and the published archives and container image are 0.3.0.

## 0.3.1 — 2026-12-17 (main, not yet tagged)

**Cryptographic agility: more signature algorithms, on file keys and on HSMs.**
The ahu bundle format is unchanged and existing configurations parse
unchanged. Tests: 373 on default features, 427 with
`tls,metrics,pkcs11,dogtag-sync` (including the PKCS#11 suite against
SoftHSM2). Hardware ML-DSA and vendor HSMs are not exercised by these tests.

### Added

- **RSA and larger-curve OCSP signing.** `sig_alg` (and `hoike sign
  --sig-alg`) accepts `ecdsa-p384`, `ecdsa-p521`, `rsa-pkcs1-sha256|384|512`
  and `rsa-pss-sha256|384|512` alongside `ecdsa-p256` and ML-DSA. RSA keys from
  2048 to 8192 bits. See
  [Signature Algorithms and Crypto Policy](../compliance/crypto-agility.md).
- **PKCS#11 signing for every algorithm**, through a `pkcs11` crypto provider:
  token mechanism discovery (combined preferred, raw otherwise, never a
  software fallback), lookup by `key_label` and/or `key_id`, a session pool
  (`session_pool_size`, default 4) with one recovery retry, and audit events
  for provider open, key load and session recovery.
- **`hoike check` and `hoike serve` probe PKCS#11 tokens** — mechanism, key,
  on-token self-test, policy and `responder_cert` — and fail on any problem.
- **Live nonce signing for every algorithm** on file and PKCS#11 keys
  (previously ECDSA P-256 only). The demo key stays P-256.
- **`[crypto]` policy** with profiles `compatibility` (default), `enterprise`,
  `high-assurance`, `cnsa-1.0`, `pqc-only` and `cnsa-2.0`, plus
  `minimum_rsa_bits`, `allowed_curves` and `allow_sha1_certid` overrides.
- **Wider verification.** `ahu verify` and CRL sources accept ECDSA
  P-384/P-521 and RSASSA-PSS issuers and responders.
- **Crypto provider layer** (`hoike_sign::crypto`): algorithm/OID registry,
  `CryptoProvider` trait and a software provider.
- **OpenSSL interoperability tests** and a cryptographic inventory.
- **A glibc 2.38 floor for the `-gnu` archives, gated in CI**, and a README
  table of which artifact runs where (see
  [Deployment and Packaging](../operator/deployment.md#release-artifacts)).
- **`THIRD-PARTY-LICENSES.md`**: licence texts for the 307 statically linked
  Rust crates and the 24 npm packages in the embedded web UI.

### Changed

- PKCS#11 batch signing establishes the key's public half at load by an
  on-token self-test. A token that exposes no public key for a delegated
  responder key now needs `responder_cert` configured.
- A file key whose type does not match `sig_alg`, or a `responder_cert` that
  does not certify the file key, now fails the signing pass.
- OCSP response verification checks the responder key type and curve against
  the signature algorithm instead of assuming P-256.

### Fixed

- Release archives and the container image now carry the licence texts
  (`/usr/share/doc/hoike/` in the image).
- Runbook and README corrected against the running 0.3.0 binaries:
  `rotation_command` runs as `sh -c <command>` with no arguments; the all-CA
  signing route is `POST /api/admin/sign/all`; only a serial repeated with
  different zero-padding produces a duplicate entry key.

## 0.3.0 — 2026-12-16

**Release readiness and operability.** The OCSP data plane's decisions are
unchanged: request parsing, routing, bundle admission and status selection
answer exactly as before. Tests: 345 default, 394 with the full feature set,
alongside clean `cargo clippy`, `cargo audit` and `cargo deny`.

### Known issues in the 0.3.0 artifacts

- The `-gnu` archives need **glibc 2.38 or later** (RHEL 10, Debian 13,
  Ubuntu 24.04); they do not start on RHEL 9, Debian 12 or Ubuntu 22.04.
  Kept by decision in 0.3.1, and now gated.
- The **musl archive cannot sign through PKCS#11** — a static binary cannot
  load the vendor module. Fine for edges and file-key signers.
- No licence texts in the archives or the image (fixed in 0.3.1).
- **An unrecognised `server.mode` is accepted** and runs serving-only, so a
  typo of `signer` or `combined` never produces a generation. Read the `Mode:`
  line of `hoike check`. Still open.
- The container image (`ghcr.io/czinda/hoike:0.3.0`, also `:0.3` and
  `:latest`) is unaffected by the first two: it carries glibc 2.41.

### Security

- Seven dependency advisories and five yanked crates resolved, including
  `ed25519-dalek` 2 → 3 (gossip authentication) and `rusqlite` 0.32 → 0.44
  (issuance mirror).
- Web UI dependencies updated; CI and the image builder use Node 24 LTS.
- Publication gated on audit, platform tests, archive builds, deployment
  checks and a container smoke test plus OS vulnerability scan.
- Serials query parameters bounded: `?ca=` to 256 bytes; `?cursor=`,
  `?since=` and the `/{serial}` segment to 1 KiB.
- `rustls-pemfile` (unmaintained) removed from first-party code.

### Added

- **Bundle identity.** Each generation gets a UUIDv7 `bundle_id`, shown by
  `ahu inspect`, the `signer_generation` and `bundle_install*` audit events,
  `POST /api/admin/sign*`, `GET /api/admin/bundles` and the web UI. `ahu apply`
  output gets an identity derived from the delta-chain head (UUIDv8).
- **Reference packaging** in `deploy/`: hardened systemd units (exposure 1.1
  edge, 1.5 signer/combined), an RPM spec with `ahu` as its own Apache-2.0 OR
  MIT subpackage, a two-tier compose example, and a configuration template
  that deliberately will not start. See
  [Deployment and Packaging](../operator/deployment.md).
- **Prometheus alerting rules and a Grafana dashboard**: seventeen alerts, each
  with a promtool unit test, and twelve panels using only emitted metrics.
- **Air-gapped CI job**: `scripts/enclave-smoke.sh` runs the whole offline path
  from an empty directory, including an anti-rollback rejection of a replayed
  generation.
- **`hoike query --cert FILE --issuer FILE`** derives the serial and both
  issuer hashes from certificate files and refuses a pair where the issuer did
  not issue the certificate.
- **Routing-collision visibility**: `hoike_routing_collisions_total{ca}`,
  `hoike_routing_collision_scopes{ca}` and the `routing_collision` audit event.
- **`hoike --version` and `ahu --version`.**
- **The [Operations Runbook](../operator/operations.md)**: outage budget,
  state layout, alert response, triage, backup and restore, upgrade, rotation
  and measured capacity.
- `cargo-deny` licence/ban/source gate and a release profile with thin LTO and
  `panic = "abort"`.

### Changed

- **Shipped artifacts now carry the management plane.** Release builds and the
  image use `tls,metrics,pkcs11,dogtag-sync,embed-webui`; previously they had
  no admin/metrics TLS, `/metrics`, directory source, HSM support or web UI.
- **`metrics_listen` without the `metrics` feature is refused** at startup and
  by `hoike check`, instead of binding a port that answered 503.
- `hoike check` labels build and transport failures `Build/transport:`.

### Fixed

- The container image could not start (glibc mismatch between build and
  runtime bases). Both are now pinned to Debian 13 and every image is run
  before it is pushed.
- The RPM configuration template could not be initialised; it now uses
  `state_db = "/var/lib/hoike/state"`, the built-in default.
- `hoike check` bundle errors name the file, and an edge with no management
  channels says so instead of printing an empty heading.
- The security target now names 0.3.0 and `cc-debian13`; FPT_IDV_EXT.1 moves
  from Gap to Met.

### Known gaps carried forward

Gossip still announces without pulling, deltas have no producer, there is no
signer election, and no live 389 DS, SQL, HSM, interop or load qualification
exists.

## 0.2.0 — 2026-08-29

The [v0.2.0 GitHub release](https://github.com/czinda/hoike/releases/tag/v0.2.0)
published four platform archives with checksums: admin API and web UI,
389 DS syncrepl, ML-DSA, CMS seals. Development continued under the same crate
version — the October 2026 audit remediation, the HSM live nonce, signed
`unknown` and the SQL issuance mirror — until the 0.3.0 preparation.
