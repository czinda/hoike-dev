# Upgrading

The current hoike release is **0.3.0** (tag `v0.3.0`, published 2026-12-16, container image `ghcr.io/czinda/hoike:0.3.0`, also tagged `:0.3` and `:latest`). Upstream `main` carries **0.3.1** — cryptographic agility and release-packaging fixes — which has not yet been tagged or published as archives or an image; build it from source to run it today. This page covers what changes when you move a deployment forward: first the two 0.3 releases, then the October 2026 security-audit remediation and the issuance-mirror build that 0.2.0 deployments may still be crossing.

Upstream references: the [changelog](https://github.com/czinda/hoike/blob/main/CHANGELOG.md), the upgrade and rollback section of the [operations runbook](https://github.com/czinda/hoike/blob/main/docs/operations.md) (summarized in this site's [Operations Runbook](operations.md)), and the [migration contract](https://github.com/czinda/hoike/blob/main/docs/review-remediation.md) for the audit remediation.

Start by running the new binary against your existing configuration:

```sh
hoike check --config /etc/hoike/hoike.toml
```

`hoike check` is read-only; it never creates or changes state. Every configuration change below is visible to it. `hoike --version` and `ahu --version` report the binary's version since 0.3.0 (earlier binaries rejected the flag).

## General procedure

hoike has no online schema migration: the state directory and the bundle format are read by the new binary directly. The procedure is ordinary, with a few rules:

- **Upgrade edges before signers.** A new signer may produce a bundle an older edge cannot admit; the reverse is not true within a format version.
- **There is no automatic restart.** The shipped RPM deliberately does not restart the service on upgrade, because a restart drops and retakes the writer lock and `hoike check` should pass against the new binary first. You choose the moment.
- Per host: run `hoike check` with the old binary for a baseline, install the new one, run `hoike check` again **before** restarting, restart, then confirm it answers (`hoike query --url http://127.0.0.1:2560 --cert leaf.pem --issuer ca.pem`) before moving to the next edge.
- **Backing out.** Reinstall the previous package and restart — within a format version the state directory is compatible in both directions and no generation is rewritten by an upgrade. **The exception is 0.2.0:** its binaries predate the committed-snapshot state layout and are not qualified to read state that 0.3.0 has written. Back up the state directory before a 0.2.0 → 0.3.x upgrade and back out by restoring that backup.
- **There is no rollback override for generations.** A bad generation is fixed by rolling forward with a higher epoch, never by editing `state.json`.

## Upgrading to 0.3.0

0.3.0 is a release-readiness and operability release. The OCSP data plane's decisions — request parsing, routing, bundle admission, status selection — are unchanged.

**Pick the right artifact.** Each release attaches four archives with a `.sha256` beside each.

| Artifact | Runs on | PKCS#11 (HSM) signing |
|---|---|---|
| `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` | glibc **2.38 or later**: RHEL 10, Debian 13, Ubuntu 24.04 and newer. **Not** RHEL 9, Debian 12 or Ubuntu 22.04, where it exits with `version 'GLIBC_2.38' not found`. | Yes (x86_64 signed through SoftHSM; aarch64 is the same build, not run) |
| `x86_64-unknown-linux-musl` | Any x86_64 Linux; statically linked | **No** — a static binary cannot load the vendor module, so a PKCS#11 signer stops at its first pass with `Dynamic loading not supported`. Fine for edges and file-key signers. |
| `aarch64-apple-darwin` | macOS on Apple silicon | Built and feature-checked; not exercised against an HSM |
| Container image | Any `linux/amd64` host (glibc 2.41 inside) | The vendor module must be present inside the container |

There is no 0.3.0 archive that signs through an HSM on RHEL 9, Debian 12 or Ubuntu 22.04: use the container image with the vendor module mounted in, or build from source on that host. The 2.38 floor is deliberate and, from 0.3.1, gated in CI by `scripts/check-glibc-floor.sh`.

**What changes:**

- **Shipped artifacts now carry the management plane.** Earlier release archives and images were built with cargo's default (empty) feature set, so they had no admin or metrics TLS, no `/metrics`, no directory source, no HSM support, and no web UI. 0.3.0 artifacts are built with `tls,metrics,pkcs11,dogtag-sync,embed-webui`. A configuration that was silently missing these features now gets them; review what you expose.
- **`metrics_listen` without the `metrics` feature is refused.** It used to bind a port that answered every scrape with 503. It is now a startup and `hoike check` error. This only bites if you build your own binary without `metrics`; remove `metrics_listen` or rebuild.
- **The RPM configuration template's state directory moved** to `/var/lib/hoike/state`. The previous template set `state_db = "/var/lib/hoike"`, which `hoike init-state` could never initialize because the package also creates `/var/lib/hoike/bundles` inside it. If you copied that template, point `state_db` at its own directory (the built-in default, `/var/lib/hoike/state`). Do not relocate an *existing, working* state directory as part of an upgrade: `state.json` records resolved snapshot paths, so state must be restored to the same absolute path it was written at.
- **The container image now starts.** The image published from `v0.2.0` could never start (`GLIBC_2.38' not found`) and was built without the management plane. Both base images are now pinned to Debian 13 and every image is smoke-tested before it is pushed. It runs as `nonroot`, **uid 65532**: `chown -R 65532:65532` any state volume. See [Deployment and Packaging](deployment.md).
- **Every bundle has an identity.** Generations carry a UUIDv7 `bundle_id` (previously the nil UUID), surfaced in `ahu inspect`, the audit log, the admin API and the web UI. Parsers of `GET /api/admin/bundles` and the `POST /api/admin/sign*` responses gain a field.
- **Serials query parameters are bounded**: `?ca=` at 256 bytes; `?cursor=`, `?since=` and the `/{serial}` path segment at 1 KiB. Longer values get `400` before anything is logged.
- **New observability**: `hoike_routing_collisions_total{ca}` / `hoike_routing_collision_scopes{ca}` and the `routing_collision` audit event; reference Prometheus rules and a Grafana dashboard under `deploy/`.
- **`hoike query --cert` / `--issuer`** take certificate files and derive the CertID exactly as the signer does.
- `hoike check` labels build/transport failures `Build/transport:` instead of `Mode:`, names the expected path when a bundle file is missing, and states the trusted-channel posture explicitly when there are no management channels.

**Known issue carried forward:** an unrecognised `server.mode` (a typo of `signer` or `combined` included) is accepted and runs serving-only, so a misconfigured signer never produces a generation (gap analysis C17). After upgrading a signer, read the `Mode:` line of `hoike check`.

## Upgrading to 0.3.1

0.3.1 (current `main`, not yet published as a release) adds cryptographic agility. The ahu bundle format is unchanged and existing configurations parse unchanged; the default `[crypto]` policy, `compatibility`, admits everything a 0.3.0 configuration could express. New capabilities — more `sig_alg` values, PKCS#11 for every algorithm, live nonce signing for every algorithm, the `[crypto]` section — are described in [Signature Algorithms and Crypto Policy](../compliance/crypto-agility.md).

Three behaviour changes can stop a signer that 0.3.0 accepted. Run `hoike check` with the 0.3.1 binary on every signer before restarting it:

- **PKCS#11 keys must have an establishable public half.** At load, the token signs a self-test message and hoike binds the public key that verifies it — the token's public-key object, the RSA private object's public attributes, `responder_cert`, or the CA key. A token that exposes no public key for a **delegated** responder key now **requires `responder_cert`**; previously such a key was used unverified. `hoike check` and `hoike serve` run this probe at startup and refuse to start on failure.
- **`responder_cert` must certify the signing key.** A file-based key whose configured `responder_cert` does not certify it now fails the signing pass. Previously the mismatched certificate was embedded, producing responses relying parties could not verify — so a deployment that hits this was already broken for its clients.
- **The key type must match `sig_alg`.** A file-based signing key of a different type from `sig_alg` fails the signing pass.

Packaging also changes in 0.3.1: the release archives gain `LICENSE`, `LICENSE-APACHE`, `LICENSE-MIT`, `THIRD-PARTY-LICENSES.md`, `README.md` and `CHANGELOG.md` (0.3.0 archives hold the two binaries only, and the packaging step now fails if any is missing), and the image gains the licence texts and notices in `/usr/share/doc/hoike/`. These apply to 0.3.1 artifacts once they are published; the 0.3.0 artifacts are unchanged.

## The audit-remediation and issuance-mirror builds

The sections below apply to deployments still running a 0.2.0 build from before the October 2026 security-audit remediation (findings F01–F12). Several of those fixes change behaviour that earlier 0.2.0 builds accepted: a configuration, state directory, or procedure that worked before can now fail at load or at startup rather than being silently accepted. All of them are included in 0.3.0.

### The issuance-mirror build

After the audit remediation, hoike gained the SQL issuance mirror for directory-backed sources ([The Issuance Mirror](../architecture/issuance-mirror.md)). Four things change for a `dogtag-sync` deployment:

- **State moves from JSON checkpoints to a SQLite file** under `state_db/mirror/`. The first start after upgrading imports the legacy checkpoint into the mirror — no data loss — and a `changelog`-feed CA then runs one full-poll reconciliation to close the delete gap and establish its cursor. Expect one full directory load; later syncs are incremental again.
- **Review your feed choice.** Omitting `feed` now defaults to `changelog`, which requires the 389 DS retro changelog plugin. 389 DS typically does not run it, and a directory without the plugin escalates **every sync to a full poll** with a warning in the log — same cost profile as before, but now loud. Set `feed = "timestamp"` with `reconcile_secs` (recommended — it needs no plugin and bounds delete visibility), or `feed = "fullpoll"` for the explicit old behavior, and silence the warning by choosing deliberately.
- **`authoritative-complete` on the timestamp feed requires `reconcile_secs`.** The timestamp feed never sees deletions between reconciliations, so the completeness claim now carries a bound: miss it and that generation downgrades to `partial` loudly instead of claiming completeness it cannot prove. `hoike check` rejects the combination without the bound.
- **Non-sqlite mirror backends demand an explicit TLS decision.** The DSN (`mirror_dsn_env`, never in the config file) must state its TLS posture: cleartext needs an explicit `sslmode=disable` / `ssl-mode=DISABLED` and logs a warning; TLS requests fail with a connector-not-implemented error until the rustls connector lands. SQLite needs no DSN.

Signer/combined nodes also gain the read-only [serials query routes](../security/admin-api.md) — no action needed, but viewer-role tooling can now enumerate the issued-serial population without touching the CA directory.

## Configuration changes

Every configuration table parses with `deny_unknown_fields`. Unknown keys — typos, stale keys, keys removed in this build — fail at load instead of being silently ignored. See [Configuration Reference](configuration.md).

| Change | Action |
|--------|--------|
| `storage.max_chain` is removed | Delete the key from `[storage]`; a config that sets it fails to parse. Only full, uncompressed bundles are admitted now, so there is no delta-chain depth left to bound. |
| `seal_key` + `seal_cert` pair required for production signing | Every signer/combined CA with `signing_key.type = "file"` or `"pkcs11"` must configure both keys. Exactly one of the two is an error, and so is reusing the OCSP signing key as the seal key. See [Signer Mode](signer.md). |
| `forward_to` must be HTTPS | An `http://` target fails startup and `hoike check` unless `forward_insecure = true` is set explicitly (lab use only). |
| CRL sources require `issuer_cert` | See [CRL sources](#crl-sources) below. |

## State changes

State directories are operator-acknowledged state now, not a cache.

- **`hoike init-state --config PATH` before the first serve.** A fresh state directory must be bootstrapped explicitly; `serve` never creates state implicitly. Existing valid state continues to work unchanged — run this only for new deployments and new state directories.
- **One writer per state directory.** `serve`, `init-state`, and `import` hold an OS-level exclusive `flock` on `.writer.lock` for their full process lifetime; a second writer is rejected immediately. Stop the previous writer before starting a new one.
- **Missing or corrupt state is a recovery error**, never a silent fresh timeline that forgets recorded high-water marks. Recovery means restoring from backup.
- **Back up and restore the state directory as one unit** — marks, snapshots, and lock file together. See [Anti-Rollback Protection](anti-rollback.md).
- **Old binaries are not qualified to read the new snapshot state.** Once the new build has written state, do not point an older binary at the same directory.

## Bundle admission

Admission is fail-closed. Before upgrading edge nodes:

- **Provision seal trust on every node that receives bundles from elsewhere** — `seal_signer_pins`, `seal_trust_anchors`, or `seal_authorizations` under `[storage]`. A node with no trust configured refuses bundles at startup instead of loading them with a warning. See [Seal Trust Policy](seal-trust.md).
- **Only full, uncompressed bundles are admitted.** Delta bundles, delta chains, tombstones, and compression are rejected before any durable state change. Materialize deltas into a full bundle with `ahu apply` first.
- `storage.allow_unauthenticated_bundles = true` (default `false`) is the escape hatch for local demos: it permits structure-only admission, and only when no other trust is configured. Configured trust never downgrades to it.

## Gossip authentication

`gossip.auth_mode` defaults to `"required"`: unsigned, unknown, and forged broadcasts are dropped, and `identity_key` is mandatory. A non-empty legacy `peer_keys` fails configuration with migration instructions — replace it with `peer_identities` before anything else.

Fleets upgrading from builds without broadcast authentication should follow the four-step rollout in [Gossip Configuration](gossip.md):

1. Provision per-node identities and complete `peer_identities` fleet-wide.
2. Set `auth_mode = "permissive"` — unsigned legacy broadcasts are accepted, signed ones verified, unknown or forged ones rejected.
3. Configure `identity_key` on every node.
4. Set `auth_mode = "required"` fleet-wide.

Mixed fleets stay interoperable at the frame level while you roll this out.

## Import

`hoike import` is an offline, authenticated, recoverable installation:

```sh
hoike import --bundle /media/usb/enterprise.ahu \
              --ca enterprise-issuing-01 \
              --config /etc/hoike/hoike.toml
```

- `--force` is removed. Import refuses an active writer by design, so stop `hoike serve` first.
- The bundle is authenticated under the configured seal trust and scope authorizations, even when `allow_unauthenticated_bundles` permits unauthenticated demo serving.
- State must already have been initialized with `hoike init-state`.
- The source is read exactly once, the generation snapshot is immutable, and the state descriptor commits atomically before the bundle path is published. A failure before the commit leaves the previous generation byte-for-byte intact.

See [Air-Gap Deployments](air-gap.md) for the full media-transfer workflow.

## ahu verify and ahu apply

`ahu verify` no longer reports success without verifying the seal. A bare invocation fails; choose a mode:

```sh
ahu verify bundle.ahu --config /etc/hoike/hoike.toml   # authenticated under configured trust
ahu verify bundle.ahu --structure-only                 # structure and digests only
```

`--entries` adds per-response OCSP signature checks via the embedded responder keys, and requires `--config`.

`ahu apply` produces an unsigned intermediate by default; a checksum is not a CMS seal. A sealed, installable result requires authenticated inputs plus the seal pair:

```sh
ahu apply base.ahu delta.ahu -o merged.ahu \
  --seal-key seal.p8 --seal-cert seal.crt \
  --input-signer-pin seal-signer.crt
```

## CRL sources

`issuer_cert` is required for every CRL source and is enforced at startup and by `hoike check`. It is trusted configuration: its subject and public key must match the CA identity the bundle is scoped to. A config that omits it fails to start. See [Revocation Sources](revocation-sources.md).

## 0.1.x and supported versions

The upstream security policy (`SECURITY.md`) lists 0.2.x as the supported line and 0.1.x as unsupported; it has not yet been updated for 0.3. 0.2 and later still read material produced by 0.1:

- 0.1 bundles load under the same admission rules — the ahu 0.1 wire profile is unchanged.
- Legacy cookie-only sync state is ignored; the dogtag-sync source runs one full directory refresh after the upgrade.
- Valid legacy state JSON remains readable; existing state continues to work unchanged.

## Upgrade sequence (from pre-remediation 0.2.0 builds)

1. Validate the configuration with the new binary: `hoike check --config /etc/hoike/hoike.toml` (read-only).
2. Fix the configuration: remove `max_chain`, add `seal_key`/`seal_cert` pairs, add CRL `issuer_cert`, migrate `peer_keys` to `peer_identities`.
3. Provision seal trust on every edge that receives bundles from another machine.
4. Stop the old writer, then start the new binary. New state directories need `hoike init-state` first.
5. In gossip fleets, run the [four-step authentication rollout](gossip.md) once the binary upgrade is done.
