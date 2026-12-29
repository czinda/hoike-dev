---
title: DISA STIG Guidance
description: hoike is designed to be deployed on a host that is itself
  STIG-compliant — Red Hat Enterprise Linux under the Red Hat Enterprise Linux
  STIG, or…
slug: 0.3/evaluate/stig
---

hoike is designed to be deployed on a host that is itself STIG-compliant — Red Hat Enterprise Linux under the Red Hat Enterprise Linux STIG, or OpenShift under the Container Platform SRG. Most controls are therefore inherited. This page maps the Application Security and Development STIG requirement families to what hoike provides, what is configuration, and what is still open, so that a checklist can be completed without re-deriving the answers. Exact rule IDs should be taken from the current benchmark release.

## Inherited from the platform

| Requirement family | Provided by |
|--------------------|-------------|
| Operating system FIPS mode and crypto policy | Host kernel and `crypto-policies`; hoike does not override them |
| Audit storage, protection, retention, and forwarding | journald or the platform collector; see [Audit Logging](/0.3/operate/audit-logging/) |
| Time synchronization | chrony |
| Account management for the service user | Host or platform identity |
| Network segmentation and firewalling | Host firewall, OpenShift NetworkPolicy |
| Disk encryption | LUKS or the platform's storage encryption |
| Malware and vulnerability scanning of the host | Platform tooling |

## Met by hoike as shipped

| Requirement family | How |
|--------------------|-----|
| Input validation and bounded requests | OCSP body limit (`max_request`, 8,192 bytes default); admin login body 4,096 bytes with a 5-second read timeout; checked DER parsing; no unbounded upstream reads |
| Error messages do not reveal internals | Static OCSP error responses; short admin error strings; no stack traces |
| No default or shared accounts | Operators must be configured explicitly |
| Least privilege | The published image runs as uid 65532 on a distroless base with no shell; the shipped systemd units run as a dedicated `hoike` user with `NoNewPrivileges`, an empty capability set and a read-only filesystem apart from the state directory ([Deployment Packaging](/0.3/deploy/packaging/)) |
| Separation of management and data interfaces | `admin_listen` and `metrics_listen` are distinct from the OCSP listener |
| Session termination on logout | `DELETE /session` invalidates the token |
| Role-based access | Administrator, Operator, Viewer enforced on every admin route |
| Certificate expiry notification | Key-rotation monitor warns before `responder_cert` expiry |
| Third-party component tracking | Locked dependency set; `cargo audit` and `cargo deny` gate every pull request (advisories, licences, banned crates, sources). The audit reports zero vulnerabilities at the 0.3.0 lockfile (one non-fatal warning: `rustls-pemfile` unmaintained, transitive only). The release image is scanned for high and critical OS-package findings before it is published |
| Application reports its version | `hoike --version` / `ahu --version` (0.3.0); each bundle generation has a unique `bundle_id` |

## Met by configuration

| Requirement family | Setting |
|--------------------|---------|
| Management traffic encrypted | `server.admin_tls`, `server.metrics_tls`; build with `--features tls` |
| Mutual authentication of administrative connections | `server.admin_tls.client_ca` |
| Use of an approved PKI for management TLS | Point `client_ca` and the server certificate at the organization's or DoD's issuing CA |
| Credentials not stored in clear text | `pin_env` and `bind_password_env` instead of `pin` and `bind_password`; password hashes only in `operators` |
| Encrypted channels to backing services | `forward_to` must be `https://`; directory `tls = "ldaps"` or `"starttls"` |
| Session lifetime | `session_ttl_secs` (set 900 or less for privileged nodes) |
| Non-production features disabled | Do not use `--demo-key`, `signing_key.type = "demo"`, or `forward_insecure` |

## Open in this release

| Requirement family | Status | Compensating control until resolved |
|--------------------|--------|-------------------------------------|
| FIPS-validated cryptographic module for all security functions | Open — see [FIPS 140-3 Status](/0.3/evaluate/fips/) | HSM-held signing keys; host FIPS mode for everything else on the box |
| Account lockout after consecutive failed logins | Open (process-wide rate limit only) | Mutual TLS on the admin listener; management-network-only access |
| Password complexity, minimum length, history, maximum age | Open (hashes are operator-supplied) | Enforce organizational policy when generating hashes; rotate on a schedule |
| DoD Notice and Consent Banner | Open | Present the banner on the management ingress or bastion in front of the admin listener |
| Session inactivity timeout | Open (fixed lifetime only) | Short `session_ttl_secs` |
| Concurrent session limit per user | Open | Procedural |
| Re-authentication for privileged functions | Open | Restrict `administrator` role to a minimum set of accounts; mTLS |
| HTTP security headers on the web UI | Open | Serve the UI only over the mTLS admin listener; or omit `server.webui` |
| Audit of login success/failure and operator identity on privileged actions | Open | Correlate admin-listener access logs at the ingress with hoike audit events |
| Signed release artifacts and images | Open (SHA-256 checksums for archives, digest for the image; no signature, SBOM or provenance attestation) | Verify the published checksum and pin the image by digest ([Release Artifacts](/0.3/project/release-artifacts/)); or build from source in the organization's pipeline and sign there |

All items in this table are scheduled; see the remediation ledgers in the [repository's `docs/` directory](https://github.com/czinda/hoike/tree/main/docs).

## Evidence to collect for a checklist

* `hoike check --config /etc/hoike/hoike.toml` output with no unexplained warnings
* The effective configuration from `GET /api/admin/config` (secrets are redacted)
* `hoike --version` output and the `bundle_id` / epoch of the bundle each node is serving (`hoike check`, or `GET /api/admin/bundles`)
* `cargo audit` and `cargo deny check` reports for the deployed lockfile
* Container image digest and base image. The 0.3.0 image is `gcr.io/distroless/cc-debian13:nonroot`, not Red Hat Universal Base Image; the UBI rebase described under [FIPS 140-3 Status](/0.3/evaluate/fips/) has not landed
* The alert rules in force ([Monitoring and Alerting](/0.3/operate/monitoring/)) and evidence that they route to an on-call destination
* Host STIG scan results (OpenSCAP) for the node
* Audit forwarding configuration and a sample `rollback` or `fork` event reaching the SIEM

## Related pages

* [Hardening Guide](/0.3/deploy/hardening/)
* [Admin API and RBAC](/0.3/deploy/admin-api/)
* [NIAP Common Criteria Status](/0.3/evaluate/niap/)
