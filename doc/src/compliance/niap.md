# NIAP Common Criteria Status

**hoike has not been evaluated under the Common Criteria and holds no NIAP certificate.** The project maintains draft Security Targets against three NIAP documents so that the gap between the code and a certifiable posture is explicit and tracked. This page summarizes that status for deployers; the engineering detail lives in the repository's Security Target package, [docs/security-target/](https://github.com/czinda/hoike/tree/main/docs/security-target), with the fast SFR-status table in [docs/niap-ppca-gap-matrix.md](https://github.com/czinda/hoike/blob/main/docs/niap-ppca-gap-matrix.md).

## How hoike fits the profiles

| NIAP document | hoike's role | Status |
|---------------|--------------|--------|
| Protection Profile for Certification Authorities (PP 420) | The **OCSP component** of a composite Target of Evaluation whose issuing CA is Red Hat Certificate System. hoike is not a CA and cannot be evaluated against this profile alone. | Architecture aligned; crypto boundary and audit attribution open |
| Protection Profile for Application Software | The hoike binaries as an application on a Red Hat Enterprise Linux platform | Functional requirements open (trusted update and others below); FPT_IDV_EXT.1 now Met |
| Functional Package for TLS | The admin, metrics, forward-proxy, and LDAPS channels | Server side largely aligned; ciphersuite selection and client-side activities open |

The Security Target package ships one ST per document: [hoike-st-app-pp-v1.4.md](https://github.com/czinda/hoike/blob/main/docs/security-target/hoike-st-app-pp-v1.4.md) (PP for Application Software v1.4), [hoike-st-ppca-v2.1.md](https://github.com/czinda/hoike/blob/main/docs/security-target/hoike-st-ppca-v2.1.md) (PP for Certification Authorities v2.1 / PP 420, scoped to hoike's OCSP-responder role — issuance and CA-key-custody SFRs are marked N/A), and [hoike-st-tls-fp-v1.1.md](https://github.com/czinda/hoike/blob/main/docs/security-target/hoike-st-tls-fp-v1.1.md) (TLS Functional Package v1.1, reflecting the implemented per-CA forwarding roots). NIAP has since published newer TLS package versions; the STs will be rebased on whatever versions NIAP accepts when an evaluation is scheduled.

The STs name the TOE as **hoike 0.3.1** (the version on upstream `main`; the latest published release is 0.3.0), reported at runtime by `hoike --version` and `ahu --version`, and the container platform as `gcr.io/distroless/cc-debian13:nonroot` (`linux/amd64`). Before 0.3.0 they still named 0.2.0 and `cc-debian12`.

## What is aligned today

- **Proof of origin.** Every OCSP response is signed; the delegated responder certificate is embedded per RFC 9919 so relying parties can validate without pre-caching.
- **Status freshness and anti-replay.** Response windows are bounded by the source; epochs are monotonic with persisted high-water marks; forks are detected.
- **Keyless serving tier.** Edge nodes cannot produce a false `good` by construction.
- **Trusted path for administration.** Dedicated TLS listener with optional mutual TLS; TLS 1.2 and 1.3 only.
- **Trusted channels between components.** HTTPS-only nonce forwarding without redirects; LDAPS or StartTLS-before-bind for directory synchronization; Ed25519-signed gossip broadcasts with named-origin authorization.
- **Roles and management functions.** Administrator, Operator, and Viewer roles enforced per route.
- **Third-party library inventory.** Locked dependency set; `cargo audit` and a `cargo-deny` gate (licences, banned crates such as a second TLS stack, source provenance) run in CI on every pull request. The seven advisories and five yanked crates `cargo audit` reported before 0.3.0 are resolved. The unmaintained `rustls-pemfile` is no longer used by first-party code and remains only as a transitive dependency of `axum-server`. 0.3.1 adds `THIRD-PARTY-LICENSES.md` — the licence texts of every statically linked crate and embedded npm package — to the source tree and to release packaging, with a CI check that fails a dependency change that does not regenerate it.
- **Software identification (FPT_IDV_EXT.1) — Met since 0.3.0.** `hoike --version` and `ahu --version` report the version from the crate manifest; a test pins the output and fails a partial version bump, and the container smoke test asserts the published image reports a version.
- **Algorithm restriction.** A `[crypto]` policy (0.3.1) restricts the signing algorithms to a chosen profile on every signing pass. It is a configuration control, not a validated-module claim.
- **No default credentials, no PII collection, bounded inputs.**

## What is open

| Requirement area | Gap | Planned resolution |
|------------------|-----|--------------------|
| Cryptographic support (FCS_COP, FCS_CKM, FCS_RBG) | Operations run in unvalidated libraries (RustCrypto, non-FIPS `aws-lc-rs`), now behind a single provider layer | Host OpenSSL FIPS provider plus HSM; see [FIPS 140-3 Status](fips.md) |
| Key protection (FPT_SKP, FCS_STO) | No zeroization; secrets may be inline in TOML | `zeroize`; file or environment indirection only |
| Audit (FAU_GEN.2) | Events do not carry the operator identity; logins not audited | Next release |
| Identification and authentication (FIA) | No lockout, no complexity policy, no re-authentication for privileged actions | Next release |
| Trusted update (FPT_TUD) | Releases and images are checksummed, not signed | Signed releases with published verification steps |
| Self-test (FPT_TST) | No cryptographic self-test at startup | Inherited from the host module's power-on self-test plus a `hoike check --fips` known-answer run |
| TLS ciphersuite selection | Provider defaults, not an explicit approved list | Explicit allow-list under the host crypto policy; `hoike check --tls` conformance test |
| Certificate validation for TLS peers (FIA_X509) | No revocation checking for forward-proxy or LDAPS peers | Reuse the signer's CRL configuration |

## Environmental objectives

A Security Target will place these on the operational environment, and deployers should be ready to evidence them:

- Reliable time (chrony) on every node.
- Disk encryption or equivalent for the state directory and bundle storage.
- Audit forwarding and retention (journald or a SIEM) with integrity protection.
- A validated HSM holding every production signing key.
- Host operating system in FIPS mode with the `FIPS` crypto policy.

## Related pages

- [Hardening Guide](../security/hardening.md)
- [Audit Logging](../security/audit-logging.md)
- [DISA STIG Guidance](stig.md)
