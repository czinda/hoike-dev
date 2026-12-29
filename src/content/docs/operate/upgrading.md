---
title: "Upgrading"
description: "0.3.0 is the first release since 0.2.0, and it carries far more than its own changelog entry suggests: development continued for 72 commits under the…"
---

**0.3.0 is the first release since 0.2.0**, and it carries far more than its own
changelog entry suggests: development continued for 72 commits under the 0.2.0
version number before 0.3.0 was cut. The October 2026 security-audit
remediation (findings F01–F12), the SQL issuance mirror, the Dogtag change
feeds and the serials query API are all first *released* in 0.3.0. A
configuration, state directory or procedure that worked on the 0.2.0 release
can therefore fail at load or at startup on 0.3.0 rather than being silently
accepted.

This page covers everything that changes when you move a deployment to 0.3.0:
first what the 0.3.0 release work itself changed, then the hardening and mirror
changes that arrive with it. The [Release Notes](/project/release-notes/)
summarize the release; the authoritative upstream references are
[`CHANGELOG.md`](https://github.com/czinda/hoike/blob/main/CHANGELOG.md) and
the [migration contract](https://github.com/czinda/hoike/blob/main/docs/review-remediation.md).

Start by running the new binary against your existing configuration:

```sh
hoike --version      # hoike %%release.version%%
hoike check --config /etc/hoike/hoike.toml
```

`hoike check` is read-only; it never creates or changes state. Every change below is visible to it.

> **0.3.1 (2026-12-17)** adds signature algorithms and a `[crypto]` policy, and it tightens two checks: a signing key that does not match `sig_alg`, and a `responder_cert` that does not certify the signing key, now fail the signing pass instead of producing unverifiable responses; a PKCS#11 signer is probed at startup and refuses to start if the token cannot serve the configuration. Run `hoike check` with the new build before moving a signer to it, and note that `hoike check` does not load file signing keys, so a file-key or policy problem only shows at the first signing pass. A 0.3.0 binary rejects a configuration containing `[crypto]`, so remove that section before backing out. Everything else on this page applies to 0.3.0, 0.3.1 and 0.3.2. See [Signature Algorithms and Crypto Policy](/deploy/crypto-policy/).

> **0.3.2 (2026-12-17)** lets the seal key be
> ML-DSA or RSA as well as P-256, and it loads ML-DSA signing keys in the
> encoding OpenSSL writes. A deployment that keeps a P-256 seal under the
> `compatibility` or `enterprise` policy has nothing to do. Three cases need
> planning:
>
> - **A strict policy with a P-256 seal.** `[crypto] policy` now governs the
>   seal key and refuses one outside the profile, so a signer on
>   `high-assurance`, `cnsa-1.0`, `pqc-only` or `cnsa-2.0` with a P-256 seal
>   stops signing on 0.3.2 until its seal key is replaced. `hoike check` with
>   the new binary says so before anything is signed.
> - **Changing the seal algorithm.** Edges on 0.3.1 or earlier refuse ML-DSA
>   and RSA seals, so every edge is upgraded before a seal changes algorithm.
>   See
>   [Changing the seal key or algorithm](/operate/runbook/rotation/#changing-the-seal-key-or-algorithm).
> - **A customised web UI.** The UI and admin API now send security headers.
>   A `static_dir` UI that loads scripts, styles or fonts from another origin
>   is blocked by the Content-Security-Policy; serve those assets from the
>   same origin.
>
> Backing out has one-way parts: a 0.3.1 binary rejects a configuration that
> contains `seal_alg`, cannot load an ML-DSA or RSA seal key, and does not
> admit a bundle sealed with either. Red Hat Enterprise Linux is supported
> from RHEL 10; see [Release Artifacts](/project/release-artifacts/).

> **0.4.0 (2026-12-28) is the current release.** Every new feature in it is
> off until configured, and a 0.4.0 signer with the new settings off writes
> bundles that 0.3.2 edges read as before. Upgrading from 0.3.2 needs this:
>
> - **Run the new binary's `hoike check` on every node first.** Four things
>   0.3.2 accepted now stop a node or a script, each with an error that
>   names the fix: a `server.mode` that is not exactly `edge`, `signer` or
>   `combined`; `issuer_name_hash` or `issuer_key_hash` under `[[ca]]`
>   (delete the lines, they were never read);
>   `key_rotation.check_interval_hours = 0`; and, for `hoike sign`, a line in
>   `--good-serials` that is not a serial.
> - **A supervisor that relied on a combined node exiting** when its first
>   signing pass failed must watch
>   `hoike_signer_generation_failures_total` instead. The node now keeps
>   serving the generation on disk.
> - **A signer with a `dogtag-sync` source re-reads the whole directory
>   once**, which replaces the revocation times and reasons earlier releases
>   stored wrongly. Plan for one full read for each CA.
> - **Upgrade every edge before switching on `chain_generations`.** An edge
>   on 0.3.2 refuses every chained generation after one it missed. An edge
>   on 0.3.2 also applies no delta and pulls no bundle.
> - **Edges reachable by untrusted clients should be upgraded for the
>   security fix**: on 0.3.0 to 0.3.2 a client can grow a node's memory
>   through a metric label
>   ([Release Notes](/project/release-notes/#security)).
>
> Backing out: a 0.3.2 binary rejects a configuration that contains any 0.4.0
> setting, so remove them first; and an audit file's chain is only extended
> by 0.4.0. The full procedure is "0.3.2 → 0.4.0 and back" in
> [Upgrading a deployment](/operate/runbook/upgrade/).

## Order and procedure

**Upgrade edges before signers.** A newer signer may produce a bundle an older edge cannot admit; the reverse does not happen within a format version. Roll one edge at a time, and confirm it answers before moving on:

```sh
hoike check --config /etc/hoike/hoike.toml     # with the OLD binary: baseline
# install the new binary
hoike check --config /etc/hoike/hoike.toml     # with the NEW binary, before restart
systemctl restart hoike-edge
hoike query --url http://127.0.0.1:2560 --cert /etc/pki/leaf.pem --issuer /etc/pki/ca.pem
```

There is no online schema migration: the state file and the bundle format are read by the new binary directly. An upgrade does not rewrite or invalidate anything already published. The [Operations Runbook](/operate/runbook/upgrade/) has the full procedure.

## What the 0.3.0 release changed

### Choose the right artifact

- **The published binaries and image now include the management plane** — admin and metrics TLS, `/metrics`, the 389 DS source, PKCS#11 and the web UI. The 0.2.0 artifacts were built with cargo's defaults and had none of them. If you worked around that with your own build, you can now use a release artifact — or keep your own build, with `--features tls,metrics,pkcs11,dogtag-sync,embed-webui`.
- **The `-gnu` archives need glibc 2.38.** They do not start on RHEL 9, Debian 12 or Ubuntu 22.04. Use the musl archive (edge nodes and file-key signers), the container image, or a source build there.
- **The musl archive cannot sign through an HSM.** Do not move a PKCS#11 signer onto it.
- **Replace any `ghcr.io/czinda/hoike:0.2.0` reference.** That image cannot start. `:0.3.0` runs as uid 65532 on a Debian 13 distroless base — `chown` the state volume to 65532 before the first start.

[Release Artifacts](/project/release-artifacts/) has the full table.

### Behavior changes

| Change | Action |
|--------|--------|
| `metrics_listen` in a binary built **without** the `metrics` feature is a configuration error at startup and under `hoike check`. It used to bind the port and answer every scrape with HTTP 503. | If you run your own default-feature build with `metrics_listen` set, either rebuild with `--features metrics` or remove the key. Release artifacts are unaffected — they have the feature. A Prometheus job that has been scraping 503s was never working; it will start working. |
| Serials query parameters are length-capped: `?ca=` at 256 bytes; `?cursor=`, `?since=` and the `/{serial}` path segment at 1 KiB. | None unless tooling sends longer values, which now get HTTP 400. |
| `hoike check` labels build and transport failures `Build/transport:` instead of `Mode:`, names the file in bundle errors, and prints `None configured — …` under the trusted-channel heading when there are no such channels. | Update anything that parses `hoike check` output. |
| The release profile sets `panic = "abort"`. | None. A panic now terminates the process immediately instead of unwinding; under systemd it is restarted by `Restart=on-failure`. |

### New, with nothing to migrate

- **Every bundle has an identity.** Bundles produced by 0.3.0 carry a UUIDv7 `bundle_id`; bundles produced earlier carry the nil UUID (`00000000-0000-0000-0000-000000000000`) and remain fully valid. Edges on 0.3.0 admit both. The audit events `signer_generation` and `bundle_install*` gain a `bundle_id` field, and `GET /api/admin/bundles` and the sign routes return it — fields are added, none renamed.
- **`hoike query --cert FILE --issuer FILE`.** The base64 flags still work; scripts using them need no change.
- **Two new metrics**, `hoike_routing_collisions_total` and `hoike_routing_collision_scopes`, and a `routing_collision` audit event.
- **`hoike --version` / `ahu --version`.**
- **Packaging, alerts and a runbook** you can adopt at your own pace: [Deployment Packaging](/deploy/packaging/), [Monitoring and Alerting](/operate/monitoring/), [Operations Runbook](/operate/runbook/).

### If you adopt the shipped packaging

The systemd units, the RPM template and the compose example all use `/var/lib/hoike/state` for state and `/var/lib/hoike/bundles` for bundles. If your existing deployment keeps state somewhere else, **do not just change `state_db`**: the state file records resolved snapshot paths. Either keep your existing path (edit the unit's `ReadWritePaths`), or stop the service, move the whole state directory, and restore it at the same absolute path it will be configured with. Never re-initialize state as part of a move.

### Known issues to plan around

These are open in 0.3.0, 0.3.1 and 0.3.2 and fixed in 0.4.0:

- `key_rotation.check_interval_hours` is parsed and ignored; the certificate is checked every `batch_interval`.
- A revoked serial repeated in `hoike sign --good-serials` with different zero-padding produces a bundle that is rejected at load. Run `hoike check` on a bundle before it leaves the signer.
- A mistyped `server.mode` is accepted and the node never signs, and `hoike check` does not load file signing keys.

See [Release Notes](/project/release-notes/#040--2026-12-28).

## The issuance mirror

Between the 0.2.0 tag and 0.3.0, hoike gained the SQL issuance mirror for directory-backed sources ([The Issuance Mirror](/evaluate/issuance-mirror/)). Four things change for a `dogtag-sync` deployment:

- **State moves from JSON checkpoints to a SQLite file** under `state_db/mirror/`. The first start after upgrading imports the legacy checkpoint into the mirror — no data loss — and a `changelog`-feed CA then runs one full-poll reconciliation to close the delete gap and establish its cursor. Expect one full directory load; later syncs are incremental again.
- **Review your feed choice.** Omitting `feed` now defaults to `changelog`, which requires the 389 DS retro changelog plugin. 389 DS typically does not run it, and a directory without the plugin escalates **every sync to a full poll** with a warning in the log — same cost profile as before, but now loud. Set `feed = "timestamp"` with `reconcile_secs` (recommended — it needs no plugin and bounds delete visibility), or `feed = "fullpoll"` for the explicit old behavior, and silence the warning by choosing deliberately.
- **`authoritative-complete` on the timestamp feed requires `reconcile_secs`.** The timestamp feed never sees deletions between reconciliations, so the completeness claim now carries a bound: miss it and that generation downgrades to `partial` loudly instead of claiming completeness it cannot prove. `hoike check` rejects the combination without the bound.
- **Non-sqlite mirror backends demand an explicit TLS decision.** The DSN (`mirror_dsn_env`, never in the config file) must state its TLS posture: cleartext needs an explicit `sslmode=disable` / `ssl-mode=DISABLED` and logs a warning; TLS requests fail with a connector-not-implemented error until the rustls connector lands. SQLite needs no DSN.

Signer/combined nodes also gain the read-only [serials query routes](/deploy/admin-api/) — no action needed, but viewer-role tooling can now enumerate the issued-serial population without touching the CA directory.

## Configuration changes

These and the following sections come from the audit remediation, first released in 0.3.0.

Every configuration table parses with `deny_unknown_fields`. Unknown keys — typos, stale keys, removed keys — fail at load instead of being silently ignored. See [Configuration Reference](/reference/configuration/).

| Change | Action |
|--------|--------|
| `storage.max_chain` is removed | Delete the key from `[storage]`; a config that sets it fails to parse. Only full, uncompressed bundles are admitted now, so there is no delta-chain depth left to bound. |
| `seal_key` + `seal_cert` pair required for production signing | Every signer/combined CA with `signing_key.type = "file"` or `"pkcs11"` must configure both keys. Exactly one of the two is an error, and so is reusing the OCSP signing key as the seal key. See [Signer Mode](/deploy/signer/). |
| `forward_to` must be HTTPS | An `http://` target fails startup and `hoike check` unless `forward_insecure = true` is set explicitly (lab use only). |
| CRL sources require `issuer_cert` | See [CRL sources](#crl-sources) below. |
| `issuer_name_hash` / `issuer_key_hash` under `[[ca]]` are refused (**from 0.4.0**) | Delete both keys; 0.3.2 and earlier ignore them, so removing them changes nothing. 0.4.0 fails to load a configuration that sets either. Routing comes from the admitted bundle's manifest; restriction is `[[storage.seal_authorizations]]`. |

## State changes

State directories are operator-acknowledged state now, not a cache.

- **`hoike init-state --config PATH` before the first serve.** A fresh state directory must be bootstrapped explicitly; `serve` never creates state implicitly. Existing valid state continues to work unchanged — run this only for new deployments and new state directories.
- **One writer per state directory.** `serve`, `init-state`, and `import` hold an OS-level exclusive `flock` on `.writer.lock` for their full process lifetime; a second writer is rejected immediately. Stop the previous writer before starting a new one.
- **Missing or corrupt state is a recovery error**, never a silent fresh timeline that forgets recorded high-water marks. Recovery means restoring from backup.
- **Back up and restore the state directory as one unit** — marks, snapshots, and lock file together. See [Anti-Rollback Protection](/operate/anti-rollback/).
- **Give state its own directory.** `hoike init-state` refuses a directory that contains anything but the lock file, so `state_db` cannot be the parent of `bundle_dir`.
- **0.2.0-release binaries are not qualified to read the new snapshot state.** Once 0.3.0 has written state, do not point a 0.2.0-release binary at the same directory. To back out, restore the pre-upgrade backup of the state directory along with the old binary.

## Bundle admission

Admission is fail-closed. Before upgrading edge nodes:

- **Provision seal trust on every node that receives bundles from elsewhere** — `seal_signer_pins`, `seal_trust_anchors`, or `seal_authorizations` under `[storage]`. A node with no trust configured refuses bundles at startup instead of loading them with a warning. See [Seal Trust Policy](/deploy/seal-trust/).
- **Only full, uncompressed bundles are admitted.** Delta bundles, delta chains, tombstones, and compression are rejected before any durable state change. Materialize deltas into a full bundle with `ahu apply` first.
- `storage.allow_unauthenticated_bundles = true` (default `false`) is the escape hatch for local demos: it permits structure-only admission, and only when no other trust is configured. Configured trust never downgrades to it.

## Gossip authentication

`gossip.auth_mode` defaults to `"required"`: unsigned, unknown, and forged broadcasts are dropped, and `identity_key` is mandatory. A non-empty legacy `peer_keys` fails configuration with migration instructions — replace it with `peer_identities` before anything else.

Fleets upgrading from builds without broadcast authentication should follow the four-step rollout in [Gossip Configuration](/deploy/gossip/):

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

See [Air-Gap Deployments](/deploy/air-gap/) for the full media-transfer workflow.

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

`issuer_cert` is required for every CRL source and is enforced at startup and by `hoike check`. It is trusted configuration: its subject and public key must match the CA identity the bundle is scoped to. A config that omits it fails to start. See [Revocation Sources](/deploy/revocation-sources/).

## 0.1.x and supported versions

0.4.x is the current release line; 0.1.x is unsupported. See the repository's [security policy](https://github.com/czinda/hoike/blob/main/SECURITY.md) for the supported versions and how to report a vulnerability. 0.3 still reads material produced by 0.1 and 0.2:

- 0.1 bundles load under the same admission rules — the ahu 0.1 wire profile is unchanged.
- Legacy cookie-only sync state is ignored; the dogtag-sync source runs one full directory refresh after the upgrade.
- Valid legacy state JSON remains readable; existing state continues to work unchanged.

## Upgrade sequence

1. Pick the artifact for each host ([Release Artifacts](/project/release-artifacts/)) and back up each state directory.
2. Validate the configuration with the new binary: `hoike check --config /etc/hoike/hoike.toml` (read-only).
3. Fix the configuration: remove `max_chain`, add `seal_key`/`seal_cert` pairs, add CRL `issuer_cert`, migrate `peer_keys` to `peer_identities`, and remove `metrics_listen` from any build without the `metrics` feature.
4. Provision seal trust on every edge that receives bundles from another machine.
5. Upgrade edges first, one at a time: stop the old writer, start the new binary, query it. New state directories need `hoike init-state` first.
6. Upgrade the signer. Expect one slow first pass on a directory-backed CA while the mirror imports its checkpoint and reconciles.
7. In gossip fleets, run the [four-step authentication rollout](/deploy/gossip/) once the binary upgrade is done.
