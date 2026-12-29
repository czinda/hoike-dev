---
title: NIAP Common Criteria Status
description: hoike has not been evaluated under the Common Criteria and holds no
  NIAP certificate. The project maintains draft Security Targets against three
  NIAP…
slug: 0.3/evaluate/niap
---

**hoike has not been evaluated under the Common Criteria and holds no NIAP certificate.** The project maintains draft Security Targets against three NIAP documents so that the gap between the code and a certifiable posture is explicit and tracked. This page summarizes that status for deployers; the engineering detail lives in the repository's Security Target package, [docs/security-target/](https://github.com/czinda/hoike/tree/main/docs/security-target), with the fast SFR-status table in [docs/niap-ppca-gap-matrix.md](https://github.com/czinda/hoike/blob/main/docs/niap-ppca-gap-matrix.md).

## How hoike fits the profiles

| NIAP document | hoike's role | Status |
|---------------|--------------|--------|
| Protection Profile for Certification Authorities (PP 420) | The **OCSP component** of a composite Target of Evaluation whose issuing CA is Red Hat Certificate System. hoike is not a CA and cannot be evaluated against this profile alone. | Architecture aligned; crypto boundary and audit attribution open |
| Protection Profile for Application Software | The hoike binaries as an application on a Red Hat Enterprise Linux platform | Six functional requirements open |
| Functional Package for TLS | The admin, metrics, forward-proxy, and LDAPS channels | Server side largely aligned; ciphersuite selection and client-side activities open |

The Security Target package ships one ST per document: [hoike-st-app-pp-v1.4.md](https://github.com/czinda/hoike/blob/main/docs/security-target/hoike-st-app-pp-v1.4.md) (PP for Application Software v1.4), [hoike-st-ppca-v2.1.md](https://github.com/czinda/hoike/blob/main/docs/security-target/hoike-st-ppca-v2.1.md) (PP for Certification Authorities v2.1 / PP 420, scoped to hoike's OCSP-responder role — issuance and CA-key-custody SFRs are marked N/A), and [hoike-st-tls-fp-v1.1.md](https://github.com/czinda/hoike/blob/main/docs/security-target/hoike-st-tls-fp-v1.1.md) (TLS Functional Package v1.1, reflecting the implemented per-CA forwarding roots). NIAP has since published newer TLS package versions; the STs will be rebased on whatever versions NIAP accepts when an evaluation is scheduled.

## What is aligned today

* **Proof of origin.** Every OCSP response is signed; the delegated responder certificate is embedded per RFC 9919 so relying parties can validate without pre-caching.
* **Status freshness and anti-replay.** Response windows are bounded by the source; epochs are monotonic with persisted high-water marks; forks are detected.
* **Keyless serving tier.** Edge nodes cannot produce a false `good` by construction.
* **Trusted path for administration.** Dedicated TLS listener with optional mutual TLS; TLS 1.2 and 1.3 only.
* **Trusted channels between components.** HTTPS-only nonce forwarding without redirects; LDAPS or StartTLS-before-bind for directory synchronization; Ed25519-signed gossip broadcasts with named-origin authorization.
* **Roles and management functions.** Administrator, Operator, and Viewer roles enforced per route.
* **Third-party library inventory.** Locked dependency set; `cargo audit` and `cargo deny` both gate every pull request since 0.3.0 (advisories, licence policy, a ban on a second TLS stack, crates.io-only sources). The audit reports zero vulnerabilities at the 0.3.0 lockfile; one non-fatal warning remains — `rustls-pemfile` is unmaintained and is now only a transitive dependency of `axum-server`, no longer used by first-party code.
* **Version identification.** `hoike --version` and `ahu --version` report the release (`0.3.0`); every bundle generation carries a unique `bundle_id` that appears in `hoike check`, the admin API and the audit log.
* **No default credentials, no PII collection, bounded inputs.**

## What is open

| Requirement area | Gap | Planned resolution |
|------------------|-----|--------------------|
| Cryptographic support (FCS_COP, FCS_CKM, FCS_RBG) | Operations run in unvalidated Rust crates | Host OpenSSL FIPS provider plus HSM; see [FIPS 140-3 Status](/0.3/evaluate/fips/) |
| Key protection (FPT_SKP, FCS_STO) | No zeroization; secrets may be inline in TOML | `zeroize`; file or environment indirection only |
| Audit (FAU_GEN.2) | Events do not carry the operator identity; logins not audited | Next release |
| Identification and authentication (FIA) | No lockout, no complexity policy, no re-authentication for privileged actions | Next release |
| Trusted update (FPT_TUD) | Release archives carry SHA-256 checksums and the image is addressable by digest, but neither is signed and no SBOM or provenance attestation is published; see [Release Artifacts](/0.3/project/release-artifacts/) | Signed releases with published verification steps |
| Self-test (FPT_TST) | No cryptographic self-test at startup | Inherited from the host module's power-on self-test plus a `hoike check --fips` known-answer run |
| TLS ciphersuite selection | Provider defaults, not an explicit approved list | Explicit allow-list under the host crypto policy; `hoike check --tls` conformance test |
| Certificate validation for TLS peers (FIA_X509) | No revocation checking for forward-proxy or LDAPS peers | Reuse the signer's CRL configuration |

## Environmental objectives

A Security Target will place these on the operational environment, and deployers should be ready to evidence them:

* Reliable time (chrony) on every node.
* Disk encryption or equivalent for the state directory and bundle storage.
* Audit forwarding and retention (journald or a SIEM) with integrity protection.
* A validated HSM holding every production signing key.
* Host operating system in FIPS mode with the `FIPS` crypto policy.

## Related pages

* [Hardening Guide](/0.3/deploy/hardening/)
* [Audit Logging](/0.3/operate/audit-logging/)
* [DISA STIG Guidance](/0.3/evaluate/stig/)
