---
title: Hardening Guide
description: This page is the checklist a security reviewer should be handed
  with a hoike deployment. Each control names the configuration key or platform
  setting…
slug: 0.3/deploy/hardening
---

This page is the checklist a security reviewer should be handed with a hoike deployment. Each control names the configuration key or platform setting that implements it, and says plainly where hoike relies on the host rather than on itself.

## Threat model in one paragraph

An edge node holds no signing keys, so compromising one cannot produce a false `good`; it can only deny service or replay a still-valid generation until `nextUpdate`. The signer holds keys and is the asset to protect. The bundle seal, the anti-rollback chain, and signed gossip broadcasts exist to make sure that only an authorized signer can change what edges serve. Everything below either protects the signer, protects the management plane, or makes tampering with bundles detectable.

## Build

| Control | Setting |
|---------|---------|
| Use a release artifact, verified | Every 0.3.0 archive and the container image are built with the shipped feature set (`tls,metrics,pkcs11,dogtag-sync,embed-webui`). Verify the `.sha256`; pin the image by digest. Choose the artifact per host — see [Release Artifacts](/0.3/project/release-artifacts/) |
| Or build the shipped feature set yourself | `cargo build --release --locked --features tls,metrics,pkcs11,dogtag-sync,embed-webui`. Every crate defaults to **no** optional features: a plain `cargo build` has no TLS, no metrics and no HSM support |
| TLS support present | `--features tls` — a binary built without it cannot terminate TLS on any listener, and refuses a configuration that asks it to |
| HSM signing present | `--features pkcs11`; production signing keys must not be files. The static musl archive cannot load a PKCS#11 module |
| No silent feature gaps | `hoike check` refuses a configuration the binary cannot honour (`admin_tls` without `tls`, `metrics_listen` without `metrics`). Run it with the binary you will deploy |
| Reproducible, audited dependency set | `--locked`; `Cargo.lock` is committed. CI gates every pull request on `cargo audit` (advisories, yanked crates) and `cargo deny` (licences, a ban on a second TLS stack, source provenance) |
| Crash cleanly | The release profile sets `panic = "abort"`, so a panicking signer exits rather than unwinding while it holds the state writer lock |
| Do not ship demo paths | `hoike sign --demo-key` and `signing_key.type = "demo"` exist for tutorials; refuse configurations that use them in production review |

## Signer tier

| Control | Setting |
|---------|---------|
| Keys in an HSM | `signing_key = { type = "pkcs11", module = "...", token_label = "...", key_label = "...", pin_env = "HOIKE_HSM_PIN" }`. Production file and PKCS#11 signing keys now require a complete `seal_key` + `seal_cert` pair, with seal/OCSP key separation enforced (a configuration reusing the OCSP key for sealing is rejected); demo signing remains available for testing and generates a distinct ephemeral seal pair |
| PIN never in the config file | Use `pin_env`. An inline `pin` works but logs `PKCS#11 PIN is in config file — use pin_env for production`. The server never prompts: with neither set, the signing pass fails |
| Separate seal key | `seal_key` and `seal_cert`, configured as a pair and required for production signing keys; separation from the OCSP signing key is enforced, and the pair is proven with a real CMS preflight seal on every load and signing pass |
| Authenticated sources | CRL: `issuer_cert` required. Directory: `tls = "ldaps"` or `"starttls"`, `ca_cert`, `bind_password_env` |
| Delegated responder certificate | `responder_cert` with the `id-kp-OCSPSigning` EKU, short lifetime, and `key_rotation` configured so expiry is caught early |
| No public OCSP on the signer | A signer still answers OCSP on `server.listen` (edges relay nonce-bearing requests to it). Bind it to loopback or the fleet network and firewall it from relying parties; edges face clients |
| One signer per CA | There is no signer election or fencing. Two signers producing for one scope fork the chain, and edges reject one of them. Standby failover is a deliberate manual act |
| Revocation source is a local file or an authenticated directory | hoike does not fetch CRLs over the network; whatever fetches the CRL for you is part of your trust path — verify what it writes, and rename it into place atomically |
| State directory | Local filesystem with tested `fsync`/`rename` semantics; not NFS, never shared between hosts. One writer process per directory. Its own path, not nested with `bundle_dir`. Backed up and restored as a unit — see the [Operations Runbook](/0.3/operate/runbook/backup-and-restore/) |

## Edge tier

| Control | Setting |
|---------|---------|
| Seal trust policy configured | `storage.seal_signer_pins` or `storage.seal_trust_anchors`, plus `seal_authorizations` where one signer must not seal another CA's bundle. See [Seal Trust Policy](/0.3/deploy/seal-trust/). Admission is fail-closed: without configured trust, bundles are rejected; only an explicit `storage.allow_unauthenticated_bundles = true` (with no other trust configured) permits structure-only demo admission |
| Anti-rollback state persisted | `storage.state_db` on durable local storage, one directory per edge; never delete high-water marks or `.writer.lock` to "fix" a load failure |
| Read-only bundle mount | Mount `bundle_dir` read-only into the container; the edge never writes there |
| Gossip authenticated | `gossip.identity_key` on every node, `gossip.peer_identities` listing every peer by name; an empty map is permissive mode and is not equivalent to authenticated operation |
| Gossip bound to the fleet network | `gossip.bind` on an internal interface; gossip carries no status data and no bundles, only signed generation announcements. It is not encrypted, and SWIM liveness traffic is not authenticated |
| Bundle distribution authenticated end to end | Whatever carries bundles from signer to edge (volume, copy job, media) is untrusted by design: the edge authenticates the seal and enforces the epoch chain on every load |
| Live signing impossible | `nonce_policy = "live"` on an edge is a startup error; keep it that way |

## Management plane

| Control | Setting |
|---------|---------|
| Dedicated admin listener | `server.admin_listen` on a management address; never the public OCSP address |
| TLS on the admin listener | `server.admin_tls = { cert, key }` |
| Mutual TLS | `server.admin_tls.client_ca` |
| Metrics private | `server.metrics_listen = "127.0.0.1:9184"` or behind `metrics_tls`; the endpoint is unauthenticated |
| Alerts deployed | The shipped [alert rules](/0.3/operate/monitoring/) — rollback and fork rejections above all — routed to someone who will act |
| Operators | Named accounts in `server.admin.operators`, one per person, least role that does the job; `viewer` for dashboards |
| Session lifetime | `session_ttl_secs` at 900 or less for administrator-heavy nodes (default 3600) |
| Web UI | Omit `server.webui` on nodes where no one will use it; the API still works |

Since 0.3.2 the web UI and the admin API send browser security headers (see [Admin API and RBAC](/0.3/deploy/admin-api/#response-headers)); `Strict-Transport-Security` is not among them. Known gaps, tracked in [czinda/hoike#44](https://github.com/czinda/hoike/issues/44) and [#43](https://github.com/czinda/hoike/issues/43): per-account lockout, password complexity, idle timeout, consent banner, HSTS, federated login, and operator identity in audit events. Compensate with mutual TLS and network segmentation until they land.

## Process and host

| Control | Setting |
|---------|---------|
| Non-root | The container image runs as `nonroot` (uid 65532) on a distroless base with no shell; on a host, a dedicated `hoike` system user created by the shipped sysusers fragment |
| Sandboxed service | Use the shipped systemd units ([Deployment Packaging](/0.3/deploy/packaging/)): empty capability bounding set, `NoNewPrivileges`, `ProtectSystem=strict`, a `@system-service` syscall filter, `MemoryDenyWriteExecute`. `systemd-analyze security` scores them 1.1 (edge) and 1.5 (signer, combined); CI enforces a threshold |
| Tested image | The published image is run end to end and its OS packages scanned for high and critical vulnerabilities before it is pushed. Pin by digest, and do not use the `0.2.0` tag |
| File permissions | `hoike.toml` 0640 (it contains password hashes); keys 0600; `bundle_dir` read-only for the edge user |
| Secrets | Environment variables (`pin_env`, `bind_password_env`, `mirror_dsn_env`) injected by the platform's secret mechanism or the unit's `EnvironmentFile`, never on the command line |
| Time | chrony or the platform equivalent; response validity windows and anti-rollback continuity depend on host time |
| Logging | Forward stdout to journald or the platform collector; add `audit=info` to any custom `RUST_LOG`. See [Audit Logging](/0.3/operate/audit-logging/) |
| FIPS mode | Determined by the host kernel (`/proc/sys/crypto/fips_enabled`); hoike's own crypto does not yet run inside the operating system's validated module — see [FIPS 140-3 Status](/0.3/evaluate/fips/) |
| Firewall | Edge: OCSP port (2560) public, gossip port fleet-only, admin and metrics management-only. Signer: no public inbound at all |

## OpenShift and Kubernetes

* Run under the `restricted-v2` SCC; hoike needs no capabilities, no host paths, and no privilege escalation.
* Mount `hoike.toml` and TLS material from Secrets; bundles from a ConfigMap, PVC, or an init container that fetches from the signer, mounted `readOnly: true`.
* Give the state directory a PVC with `ReadWriteOnce`; never share it between replicas.
* Expose only the OCSP port through the Route or Service; keep the admin port ClusterIP-only and reach it through `oc port-forward` or a management ingress with mTLS.

## Air-gapped enclaves

The same binary and configuration apply. Disable gossip (`gossip.enabled = false`), configure no admin or metrics listener, and install bundles from media with `hoike import`, which authenticates the seal under the configured trust policy before anything is committed. The anti-rollback chain still enforces monotonic epochs across imports, so a replayed older bundle is refused. Only the bundle and the seal certificate cross the gap. The whole path is exercised in CI; see [Air-Gap Deployments](/0.3/deploy/air-gap/).

## Review checklist

* \[ ] Release artifact checksum verified, or source build with the shipped feature set; `hoike --version` recorded
* \[ ] Binary built with `tls` (and `pkcs11` on signers)
* \[ ] Every signer key in an HSM; no `type = "file"` or `"demo"` keys
* \[ ] `issuer_cert` set for every CRL source; LDAPS or StartTLS for every directory source
* \[ ] Seal trust policy configured on every edge; `ahu verify` is not a substitute
* \[ ] `identity_key` and a complete `peer_identities` map on every gossiping node
* \[ ] `admin_listen` set, `admin_tls` set, `client_ca` set
* \[ ] `metrics_listen` bound to loopback or behind TLS
* \[ ] One named operator per person; roles reviewed
* \[ ] `hoike check --config` clean, with warnings explained in writing
* \[ ] Logs forwarded; `rollback` and `fork` audit events alerting
* \[ ] Shipped Prometheus rules loaded, thresholds retuned to the deployment's outage budget
* \[ ] State directory backup and restore rehearsed as one unit
* \[ ] Service runs under the shipped hardened unit or an equivalent sandbox
