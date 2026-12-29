---
title: Delivery Status
description: hoike's design document describes a target architecture. Not all of
  it is built, and not everything built has been qualified against the systems
  it…
slug: 0.3/project/delivery-status
---

hoike's design document describes a target architecture. Not all of it is
built, and not everything built has been qualified against the systems it
targets. This page is the short, current version of the project's
[delivery gap analysis](https://github.com/czinda/hoike/blob/main/docs/delivery-gap-analysis-2026-12-15.md)
(2026-12-15, updated through the 0.3.2 release): what was delivered, what was
found afterwards, and what is still open.

**0.3.2 (2026-12-17).** Bundle seals in ML-DSA and RSA, ML-DSA signing keys
in OpenSSL's encoding, security headers on the management plane, and the
first Phase 3 evidence: a client interoperability matrix, ML-DSA checked
against OpenSSL and a Kryoptic token, the SQL mirror tests against live
databases, and tests for the web UI. See [Release Notes](/0.3/project/release-notes/).

**Since 0.3.2, on `main` (2026-12-18).** The four small defects that 0.3.2
carried forward are fixed and wait for the next release; see
[Fixed on `main`, not yet released](#fixed-on-main-not-yet-released).

**0.3.1 (2026-12-17).** Cryptographic agility (RSA, P-384 and P-521 signing on
file keys and HSMs, a `[crypto]` policy, a PKCS#11 token probe in
`hoike check`) is released as 0.3.1, along with the fixes found by running the
0.3.0 artifacts. See [Release Notes](/0.3/project/release-notes/) and
[Signature Algorithms and Crypto Policy](/0.3/deploy/crypto-policy/).

**Tracking.** Every item below that is still open has a tracking issue and a
written plan. The issues are collected under
[#36](https://github.com/czinda/hoike/issues/36), and the plans — with a suggested order
and the dependencies between them — are in
[`docs/delivery-plans/`](https://github.com/czinda/hoike/tree/main/docs/delivery-plans).
A plan describes intended work; it is not a commitment to a date.

"Implemented" on this site means the code exists and its tests pass. It never
means qualified in production, and it is not a certification claim.

## The four phases

| Phase | Goal | Status |
|---|---|---|
| 1 — Release readiness | Make a release possible: supply chain, a real shipped feature set, CI that gates | **Done.** Released as 0.3.0. |
| 2 — Operability | Make it operable: runbook, packaging, alerts, an enclave test, bundle identity, better diagnostics | **Done.** Released as 0.3.0. One exit criterion is only partly met — see the RPM row below. |
| 3 — Earn the claims | Qualify against real 389 DS, real HSMs, SQL backends and other OCSP clients; publish performance evidence | **Started in 0.3.2.** In CI now: five OCSP client families, ML-DSA against OpenSSL 3.5 and a Kryoptic token, PostgreSQL and MariaDB, the web UI. Not started: a live 389 DS, a hardware HSM, power loss, performance. |
| 4 — Architecture gaps | Build or explicitly retire the design promises that are not implemented | **Needs scope decisions.** |

## Delivered in 0.3.0

| Finding | What was wrong | What shipped |
|---|---|---|
| A1 | No usable release had been cut | `v0.3.0` tagged; four archives and a container image published and verified |
| A2, B5 | CI did not run on branch pushes; the audit and container jobs were unreachable | CI runs on every push; `cargo audit` and `cargo deny` gate every pull request on both pipelines |
| A3, A4 | Published artifacts were built without any optional feature | Everything ships with `tls,metrics,pkcs11,dogtag-sync,embed-webui` |
| A5 | `metrics_listen` without the `metrics` feature silently served HTTP 503 | Refused at startup and by `hoike check` |
| A6 | Documented binary sizes were wrong | A release profile (thin LTO, stripped), sizes measured |
| B1–B3 | Seven open advisories and five yanked crates | All closed |
| C7 | Every bundle carried the nil UUID | UUIDv7 `bundle_id`, surfaced everywhere a bundle is named |
| C8 | `hoike query` could not take a certificate | `--cert` / `--issuer` |
| C9 | No routing-collision metric | Two metrics and an audit event |
| C13 | The published container image could not start | Pinned base images and a smoke test that gates every push |
| D1 | No operations documentation | [Operations Runbook](/0.3/operate/runbook/) |
| D2 | No packaging | [Deployment Packaging](/0.3/deploy/packaging/) — systemd units, RPM spec, compose example |
| D3 | No alerting rules | [17 alerts with unit tests, and a dashboard](/0.3/operate/monitoring/) |
| D4 | No air-gap test | An enclave job on both CI pipelines |
| D6 | `hoike check` errors lost the file path; an empty NIAP heading | Both fixed |
| F1 | `hoike-sign` did not build with `pkcs11` alone | Fixed and gated |
| F2 | Unbounded serials query parameters | Length caps |
| F3 | LDAP defaults to cleartext | Documented prominently; the default is unchanged |

## Found by running the release

| Finding | Status |
|---|---|
| C14 — the `-gnu` archives need glibc 2.38 | **Decided: the floor stays at 2.38, and Red Hat Enterprise Linux is supported from RHEL 10.** RHEL 9 is not a supported platform. Documented, and gated in CI since 0.3.1. See [Release Artifacts](/0.3/project/release-artifacts/). |
| ML-DSA key files in OpenSSL's default encoding did not load (0.3.0, 0.3.1) | **Fixed in 0.3.2.** `openssl genpkey -algorithm ML-DSA-65` writes the RFC 9881 `both` form; 0.3.0 and 0.3.1 read only the bare `seed` form and refuse the file. See [ML-DSA key files](/0.3/evaluate/post-quantum/#ml-dsa-key-files). |
| C15 — the musl archive cannot sign through PKCS#11 | Inherent; documented. |
| C16 — no licence texts in the archives or the image | **Fixed in 0.3.1.** The archives and the image carry them. |

## Fixed on `main`, not yet released

Merged on 2026-12-18 ([czinda/hoike#69](https://github.com/czinda/hoike/pull/69),
[czinda/hoike#72](https://github.com/czinda/hoike/pull/72)).
**0.3.2 and earlier still have each defect**; the workaround applies until
the next release. [Release Notes](/0.3/project/release-notes/#unreleased) describes
the new behaviour.

| Finding | On 0.3.2 and earlier | On `main` | Workaround until released |
|---|---|---|---|
| C11 — `key_rotation.check_interval_hours` is parsed and never used ([#11](https://github.com/czinda/hoike/issues/11)) | The certificate is checked at each generation pass only. | A CA with a `key_rotation` block is checked on that interval between passes. `0` is refused. | Treat the check cadence as `batch_interval`. |
| C12 — a revoked serial repeated in `--good-serials` with different zero-padding yields a duplicate entry key ([#12](https://github.com/czinda/hoike/issues/12)) | `hoike sign` succeeds; the bundle is rejected at load. | One serial is one entry, signed as revoked. An unreadable line stops `hoike sign`. | Use the CA's own hex form; run `hoike check` on the bundle before transfer. |
| C17 — an unrecognised `server.mode` is accepted ([#13](https://github.com/czinda/hoike/issues/13)) | A typo of `signer` or `combined` validates and runs as a node that never signs. | Anything but `edge`, `signer` or `combined`, exact lowercase, fails `hoike check` and `hoike serve`. | Read the `Mode:` line of `hoike check`; alert on bundle age ([Monitoring](/0.3/operate/monitoring/)). |
| C18 — `hoike check` does not load file signing keys ([#14](https://github.com/czinda/hoike/issues/14)) | A `[crypto]` policy violation, or a file key that does not match `sig_alg`, passes `hoike check`; the node exits at its first signing pass, and a combined node stops serving too. | `hoike check` loads the signing material as the first pass does and fails first. A combined node whose first pass fails serves the generation on disk. | Treat the restart as the test; tighten policy last ([runbook §11](/0.3/operate/runbook/rotation/#signature-algorithm-and-cryptographic-policy-031)). |
| A miss is judged by the configured completeness, not the generation being served ([#59](https://github.com/czinda/hoike/issues/59)) | For a nonce request, a node whose CA is configured `authoritative-complete` signs (or an edge forwards for) a fresh `unknown` even when the generation it serves was downgraded to `partial` or has expired. | The configuration and the admitted bundle must both claim completeness; outside the generation's window the answer is `tryLater`; a signed `unknown` ends at the generation's `nextUpdate`. | Alert on `hoike_completeness_downgrades_total` and on bundle expiry, and treat either as "this CA's `unknown` answers are not reliable" ([Monitoring](/0.3/operate/monitoring/)). Affects only CAs configured `authoritative-complete` with `nonce_policy` `live` or `forward`. |
| A CertID with the digest parameter absent misses an entry stored with NULL ([#60](https://github.com/czinda/hoike/issues/60)) | The client is answered `unauthorized` — or a signed `unknown` on an authoritative live scope — for a certificate the bundle holds. | Both encodings find the same entry, pre-signed and live. | None on the server. The five clients in [Client Interoperability](/0.3/evaluate/client-interop/) found their entries on 0.3.2 in every tested configuration, so they send the stored form there. |
| `[[ca]] issuer_name_hash` / `issuer_key_hash` are parsed and never used ([#62](https://github.com/czinda/hoike/issues/62)) | Setting them restricts nothing; the CA is routed by its bundle's manifest. | Either setting is refused at load, with a pointer to `[[storage.seal_authorizations]]`. | Do not rely on them. Delete them before the next upgrade. |
| A local error while forwarding is counted as `forwarded` ([#63](https://github.com/czinda/hoike/issues/63)) | `hoike_requests_total{status="forwarded"}` includes the `tryLater` and `internalError` answers the node generated itself. | The label is the answer the client was sent. | Watch the upstream signer directly; do not read `forwarded` as success. |

## Open defects

| Finding | Impact | Workaround | Tracking |
|---|---|---|---|
| D2 (remainder) — the RPM spec is unbuilt | The spec is reviewed, not built or installed on RHEL 10. | Treat it as a starting point. | [#15](https://github.com/czinda/hoike/issues/15) |
| B4 — pre-release dependencies on trust paths | `cms` is a release candidate. The web UI declares a prerelease PatternFly range, though the locked version it ships is the stable 6.6.1. | None needed operationally. | [#16](https://github.com/czinda/hoike/issues/16) |

## Design promises that are not built

Each of these is described in the design document in the present tense. None
is implemented. Phase 4 exists to either build them or say plainly that they
are out of scope.

| Finding | Promise | Reality | Tracking |
|---|---|---|---|
| C1 | Delta generations (`hoike sign --delta`) | Deltas are reader-side only: `ahu apply` works, but nothing hoike produces is a delta. Urgent revocation produces an off-cycle **full** bundle. | [#17](https://github.com/czinda/hoike/issues/17) |
| C2 | A Dogtag/RHCS REST revocation source ("the primary target") | Not built. Positive issuance comes from 389 DS over LDAP. | [#18](https://github.com/czinda/hoike/issues/18) |
| C3 | A CRL source that fetches a URL | `type = "crl"` reads a local file. Fetching is the operator's job. | [#19](https://github.com/czinda/hoike/issues/19) |
| C4 | Signer election with a fencing lease | Not built. Exclusion is a single-host file lock; signer failover is manual. | [#20](https://github.com/czinda/hoike/issues/20) |
| C5 | Gossip pull-on-announce | An announcement is recorded in the fleet view. Nothing is fetched. Moving a bundle from signer to edge is the operator's job. | [#21](https://github.com/czinda/hoike/issues/21) |
| C6 | Operator-controlled response batching and a published size curve | Every generation uses single-response entries; no curve is published. | [#22](https://github.com/czinda/hoike/issues/22) |
| C10 | Multi-CertID requests | Only the first CertID is answered (consistent with RFC 9919's single-request profile). | [#23](https://github.com/czinda/hoike/issues/23) |

## Not qualified

Tests exercise the code paths. They do not establish any of the following:

* **Live 389 DS.** The four change feeds have not been run against a real
  directory server.
  Tracked in [#24](https://github.com/czinda/hoike/issues/24).
* **PostgreSQL and MariaDB mirror backends over TLS.** Neither has a TLS
  connector yet. Since 0.3.2 the ten live-database tests run in CI
  against PostgreSQL 14 and 17 and MariaDB 10.11 and 11.4, over cleartext;
  before that they had never run.
  Tracked in [#25](https://github.com/czinda/hoike/issues/25).
* **A hardware HSM.** In this repository's tests and in the 0.3.0 and 0.3.1
  release verification, PKCS#11 was exercised against SoftHSM2 — a software
  token. Since 0.3.2, CI also runs the provider against Kryoptic,
  including ML-DSA keys on the token.
  The separate [cert-revocation-lab](https://github.com/czinda/cert-revocation-lab)
  runs hoike against Kryoptic, also software. No vendor HSM is in any gate.
  Tracked in [#26](https://github.com/czinda/hoike/issues/26).
* **Power-loss durability** of the state store.
  Tracked in [#27](https://github.com/czinda/hoike/issues/27).
* **Client interoperability beyond five families on Linux.** Since 0.3.2
  CI runs OpenSSL, NSS, Go, Java and Python clients against seven server
  configurations and fails on any change
  ([Client Interoperability](/0.3/evaluate/client-interop/)). Not covered:
  Windows CryptoAPI and Schannel, the macOS Security framework, .NET, GnuTLS,
  Firefox, OCSP stapling through nginx, Apache or HAProxy, certmonger and
  RHCS, ML-DSA and P-384/P-521 responses, and a caching proxy in the path.
  Tracked in [#28](https://github.com/czinda/hoike/issues/28).
* **PQC interoperability beyond OpenSSL and Kryoptic.** Since 0.3.2, ML-DSA
  is tested in CI against OpenSSL 3.5 and on a Kryoptic PKCS#11 token (see
  [Post-Quantum Readiness](/0.3/evaluate/post-quantum/#interoperability-testing)).
  Not in this repository's gates: Dogtag/RHCS and NSS clients — those checks
  live in the cert-revocation-lab — and any vendor HSM with ML-DSA.
  Tracked in [#29](https://github.com/czinda/hoike/issues/29).
* **Seal keys on HSMs.** Since 0.3.2 a seal key from a file may be ECDSA
  P-256, ML-DSA or RSA, tested against OpenSSL's CMS (see
  [CMS Seals](/0.3/evaluate/cms-seals/)). Not built: a seal key in a
  PKCS#11 token, and P-384, P-521 or EdDSA seals.
  Tracked in [#30](https://github.com/czinda/hoike/issues/30) and [#46](https://github.com/czinda/hoike/issues/46).
* **Performance at scale.** The [capacity figures](/0.3/operate/runbook/capacity/)
  are single-host sizing anchors, not a benchmark.
  Tracked in [#31](https://github.com/czinda/hoike/issues/31).
* **The web UI, in part.** Since 0.3.2 it has 55 unit and component tests
  and a Chromium smoke test in CI. Not covered: the upload pages (inspect,
  verify, diff, apply), the CAs, Query and Config pages, accessibility, and
  other browsers.
  Tracked in [#32](https://github.com/czinda/hoike/issues/32).
* **The status tables, in part.** Since 0.3.2 the repository's README table
  is generated from `docs/status.toml` and checked in CI. This page is still
  maintained by hand.
  Tracked in [#34](https://github.com/czinda/hoike/issues/34) and
  [czinda/hoike-dev#10](https://github.com/czinda/hoike-dev/issues/10).
* **Certification.** The NIAP, FIPS and STIG pages are engineering
  self-assessments. hoike holds no certification or validation.
  Tracked in [#33](https://github.com/czinda/hoike/issues/33).

## Raised by the December 2026 independent review

An outside review of the project on 2026-12-17 read the documents and did
not run the code. Each item it raised that had no issue was checked against
the repository and filed. None of these is built or qualified.

| Area | What is open | Tracking |
|---|---|---|
| Admin plane | Separation of duties, four-eyes approval, per-CA permissions | [#43](https://github.com/czinda/hoike/issues/43) |
| Admin plane | Federated login, account lockout, session controls, HSTS | [#44](https://github.com/czinda/hoike/issues/44) |
| Cryptography | `[crypto]` policy on verification paths and the one-shot commands | [#45](https://github.com/czinda/hoike/issues/45) |
| Cryptography | P-384/P-521 seals, EdDSA, SLH-DSA, the legacy bridges, concurrent live signing | [#46](https://github.com/czinda/hoike/issues/46) |
| Release | Artifact signatures, SBOM, build provenance, reproducibility | [#47](https://github.com/czinda/hoike/issues/47) |
| Platform | RHEL 10 delivery: UBI image, SELinux, OpenShift, support lifecycle | [#48](https://github.com/czinda/hoike/issues/48) |
| Operations | Automated upgrade, back-out and backup/restore tests across released versions | [#49](https://github.com/czinda/hoike/issues/49) |
| OCSP | Responder certificate lifetime against response validity; behaviour under clock error | [#50](https://github.com/czinda/hoike/issues/50) |
| OCSP | Conformance coverage: critical extensions, signed requests, certificate hold, CA rekey, partitioned CRLs | [#51](https://github.com/czinda/hoike/issues/51) |
| Robustness | Fuzzing and property tests for the ahu reader and the request parser | [#52](https://github.com/czinda/hoike/issues/52) |
| Fleet | Revocation-propagation latency, stale-edge detection, health probes, recovery objectives | [#53](https://github.com/czinda/hoike/issues/53) |
| RHCS / Dogtag | Responder certificate enrolment and renewal, clones, CA restore, LDAP client certificates | [#54](https://github.com/czinda/hoike/issues/54) |
| ahu format | Compatibility policy, a second implementation, large-bundle behaviour | [#55](https://github.com/czinda/hoike/issues/55) |
| Diagnostics | `hoike check` warnings for settings that break common clients | [#56](https://github.com/czinda/hoike/issues/56) |
| Web UI | Fleet, HSM, policy, audit and approval views | [#57](https://github.com/czinda/hoike/issues/57) |

## Open decisions

These block Phase 4 and are the project owner's to make:

1. **Delta scope** — build the producer side, or declare the format's delta
   half reader-only? [#17](https://github.com/czinda/hoike/issues/17), decided together with [#21](https://github.com/czinda/hoike/issues/21).
2. **Signer high availability** — implement the lease, or ship documented
   manual failover? [#20](https://github.com/czinda/hoike/issues/20)
3. **Dogtag REST** — still the intended primary adapter, or has the LDAP path
   replaced it? [#18](https://github.com/czinda/hoike/issues/18)
4. **CRL over HTTP** — build a fetcher, or document that the operator supplies
   it? [#19](https://github.com/czinda/hoike/issues/19)
5. **CMS pre-release** — accept a release-candidate `cms` crate on the seal
   path, or wait for an upstream stable? [#16](https://github.com/czinda/hoike/issues/16)
