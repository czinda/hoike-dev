# Delivery Status

hoike's design document describes a target architecture. Not all of it is
built, and not everything built has been qualified against the systems it
targets. This page is the short, current version of the project's
[delivery gap analysis](https://github.com/czinda/hoike/blob/main/docs/delivery-gap-analysis-2026-12-15.md)
(2026-12-15, updated through the 0.3.1 release): what was delivered, what was
found afterwards, and what is still open.

**0.3.1 (2026-12-17).** Cryptographic agility (RSA, P-384 and P-521 signing on
file keys and HSMs, a `[crypto]` policy, a PKCS#11 token probe in
`hoike check`) is released as 0.3.1, along with the fixes found by running the
0.3.0 artifacts. See [Release Notes](./release-notes.md) and
[Signature Algorithms and Crypto Policy](../operator/crypto-policy.md).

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
| 3 — Earn the claims | Qualify against real 389 DS, real HSMs, SQL backends and other OCSP clients; publish performance evidence | **Not started.** |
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
| D1 | No operations documentation | [Operations Runbook](../operator/operations.md) |
| D2 | No packaging | [Deployment Packaging](../operator/deployment.md) — systemd units, RPM spec, compose example |
| D3 | No alerting rules | [17 alerts with unit tests, and a dashboard](../operator/monitoring.md) |
| D4 | No air-gap test | An enclave job on both CI pipelines |
| D6 | `hoike check` errors lost the file path; an empty NIAP heading | Both fixed |
| F1 | `hoike-sign` did not build with `pkcs11` alone | Fixed and gated |
| F2 | Unbounded serials query parameters | Length caps |
| F3 | LDAP defaults to cleartext | Documented prominently; the default is unchanged |

## Found by running the release

| Finding | Status |
|---|---|
| C14 — the `-gnu` archives need glibc 2.38 | **Decided: the floor stays at 2.38.** Documented, and gated in CI since 0.3.1. See [Release Artifacts](./artifacts.md). |
| C15 — the musl archive cannot sign through PKCS#11 | Inherent; documented. |
| C16 — no licence texts in the archives or the image | **Fixed in 0.3.1.** The archives and the image carry them. |

## Open defects

| Finding | Impact | Workaround | Tracking |
|---|---|---|---|
| C11 — `key_rotation.check_interval_hours` is parsed and never used | A setting that changes nothing. The certificate is checked before every generation pass. | Treat the check cadence as `batch_interval`. | [#11](https://github.com/czinda/hoike/issues/11) |
| C12 — a revoked serial repeated in `--good-serials` with different zero-padding yields a duplicate entry key | `hoike sign` succeeds; the bundle is rejected at load. Safe, but detected on the wrong side of an air gap. | Use the CA's own hex form; run `hoike check` on the bundle before transfer. | [#12](https://github.com/czinda/hoike/issues/12) |
| C17 — an unrecognised `server.mode` is accepted | Only `signer` and `combined` enable signing; any other string, including a typo of either, validates and runs serving-only. A signer misconfigured this way never produces a generation, and its last bundle ages out. Found while checking this site against 0.3.0. | Read the `Mode:` line of `hoike check`; alert on bundle age ([Monitoring](../operator/monitoring.md)). | [#13](https://github.com/czinda/hoike/issues/13) |
| C18 — `hoike check` does not load file signing keys (0.3.1) | A `[crypto]` policy violation, or a file key that does not match `sig_alg`, passes `hoike check`; the node then exits at its first signing pass — a combined node stops serving too. PKCS#11 keys are probed and do fail the check. | Treat the restart as the test; tighten policy last ([runbook §11](../operator/operations.md#signature-algorithm-and-cryptographic-policy-031)). | [#14](https://github.com/czinda/hoike/issues/14) |
| ML-DSA key files in OpenSSL's default encoding do not load (0.3.0, 0.3.1) | `openssl genpkey -algorithm ML-DSA-65` writes the RFC 9881 `both` form; the released binaries read only the bare `seed` form and refuse the file. **Fixed on `main`** after the 0.3.1 tag; not yet in a release. | Write the key in seed form, or build `main`. | [#35](https://github.com/czinda/hoike/issues/35) |
| D2 (remainder) — the RPM spec is unbuilt | The spec is reviewed, not built or installed on RHEL 9. | Treat it as a starting point. | [#15](https://github.com/czinda/hoike/issues/15) |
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

- **Live 389 DS.** The four change feeds have not been run against a real
  directory server.
  Tracked in [#24](https://github.com/czinda/hoike/issues/24).
- **PostgreSQL and MariaDB mirror backends over TLS.** Neither has a TLS
  connector yet. On `main` since 0.3.1 the ten live-database tests run in CI
  against PostgreSQL 14 and 17 and MariaDB 10.11 and 11.4, over cleartext; at
  the 0.3.1 tag they had never run.
  Tracked in [#25](https://github.com/czinda/hoike/issues/25).
- **A hardware HSM.** In this repository's tests and in the 0.3.0 and 0.3.1
  release verification, PKCS#11 was exercised against SoftHSM2 — a software
  token. On `main` since 0.3.1, CI also runs the provider against Kryoptic,
  including ML-DSA keys on the token.
  The separate [cert-revocation-lab](https://github.com/czinda/cert-revocation-lab)
  runs hoike against Kryoptic, also software. No vendor HSM is in any gate.
  Tracked in [#26](https://github.com/czinda/hoike/issues/26).
- **Power-loss durability** of the state store.
  Tracked in [#27](https://github.com/czinda/hoike/issues/27).
- **Client interoperability.** The release verification exercised OpenSSL
  only. The cert-revocation-lab demonstrates NSS-based clients against a
  hoike deployment, but no client matrix (NSS, Go, Java, Windows CryptoAPI,
  certmonger, .NET) is part of CI or a release gate.
  Tracked in [#28](https://github.com/czinda/hoike/issues/28).
- **PQC interoperability beyond OpenSSL and Kryoptic.** On `main` since the 0.3.1 tag, ML-DSA
  is tested in CI against OpenSSL 3.5 and on a Kryoptic PKCS#11 token (see
  [Post-Quantum Readiness](../compliance/pqc.md#interoperability-testing)).
  Not in this repository's gates: Dogtag/RHCS and NSS clients — those checks
  live in the cert-revocation-lab — and any vendor HSM with ML-DSA.
  Tracked in [#29](https://github.com/czinda/hoike/issues/29).
- **Seal keys beyond P-256 are not in a release, and not on HSMs.** In 0.3.1
  seal keys are P-256 only, so a deployment restricted to ML-DSA for OCSP
  signing still authenticates its bundles to edges with an ECDSA seal. ML-DSA
  and RSA seal keys from files are on `main` since 0.3.1, tested against
  OpenSSL's CMS, and not yet released (see
  [CMS Seals](../compliance/cms-seals.md)). Not built: a seal key in a
  PKCS#11 token.
  Tracked in [#30](https://github.com/czinda/hoike/issues/30).
- **Performance at scale.** The [capacity figures](../operator/operations.md#12-capacity)
  are single-host sizing anchors, not a benchmark.
  Tracked in [#31](https://github.com/czinda/hoike/issues/31).
- **The web UI.** It has no automated tests.
  Tracked in [#32](https://github.com/czinda/hoike/issues/32).
- **The status tables themselves.** What is implemented and what is qualified
  is maintained by hand, here and in the README.
  Tracked in [#34](https://github.com/czinda/hoike/issues/34).
- **Certification.** The NIAP, FIPS and STIG pages are engineering
  self-assessments. hoike holds no certification or validation.
  Tracked in [#33](https://github.com/czinda/hoike/issues/33).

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
