---
title: "Combined Mode"
description: "Combined mode runs both signer and edge in a single process. It uses the same code paths as separate signer and edge deployments — the signer loop…"
---

Combined mode runs both signer and edge in a single process. It uses the same code paths as separate signer and edge deployments — the signer loop produces ahu bundles, and the edge serving path loads and serves them — all within one binary.

## When to Use Combined Mode

Combined mode is appropriate for:

- **Small deployments** with a single CA and low request volume
- **Development and testing** where simplicity matters more than isolation
- **Proof of concept** before committing to a split architecture
- **Single-server environments** where running two processes is unnecessary

Combined mode is **not recommended** when:

- You need key isolation (signing keys live on the serving node)
- You require high availability (single point of failure)
- You need horizontal scaling of the edge tier
- Your security policy requires the signer to be network-isolated or air-gapped

## Configuration

Set `mode = "combined"` in the `[server]` section. The configuration must include both signing material (the `[[ca]]` sections with key references) and storage paths for bundles and state.

```toml
[server]
mode   = "combined"
listen = "0.0.0.0:2560"

[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db   = "/var/lib/hoike/state"
# The node admits the bundles it produces under the same fail-closed seal
# policy as any edge, so it must trust its own seal certificate.
seal_signer_pins = ["/etc/hoike/seal-cert.pem"]

[[ca]]
label          = "internal-ca"
sig_alg        = "ecdsa-p256"
certid_compat  = "dual"
nonce_policy   = "ignore"
completeness   = "partial"
validity_secs  = 86400      # 24 hours
batch_interval = 3600       # 1 hour
jitter_secs    = 7200       # 2 hours
# The seal key must be distinct from the OCSP signing key.
seal_key       = "/etc/hoike/seal-key.p8"
seal_cert      = "/etc/hoike/seal-cert.pem"

[ca.signing_key]
type = "file"               # or "pkcs11" for an HSM
path = "/etc/hoike/ocsp-key.p8"

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/internal.crl"
# Obtained independently -- never taken from the CRL itself.
issuer_cert = "/etc/pki/internal-ca.pem"
```

Durations are integers in seconds; the configuration rejects unknown keys, so
a typo fails at startup rather than being ignored. Initialize state once with
`hoike init-state`, then start the service: a combined node produces its
first generation at startup, so `hoike check` reports a missing bundle only
until the first run. `hoike check` also loads the signing material the way
the first pass does and exits 1 on a failure, and `hoike serve` runs the same
preflight before it signs anything. The shipped `hoike-combined.service` unit and its
filesystem layout are described in
[Deployment Packaging](/deploy/packaging/).

## When the First Signing Pass Fails

A combined node keeps serving when its first signing pass fails. It prints
`Initial signer pass failed: …` and `Continuing in combined mode`, serves the
generation it has on disk, and retries at the next `batch_interval`. So a
revocation source that is unreachable or stale at restart no longer takes the
responder down with a valid generation on disk.

Two cases still stop the node: a combined node with no loadable generation
exits, and unusable signing material stops it at the preflight. A
`mode = "signer"` node still exits on a failed first pass.

In 0.3.2 and earlier `hoike serve` in `combined` mode exited there. **A
supervisor that relied on the exit to notice a failed first pass must watch
`hoike_signer_generation_failures_total{trigger="startup"}` or the
`signer_generation_failed` audit event instead**; the shipped
`HoikeSignerPassFailing` alert fires on the metric. See
[Release Notes](/project/release-notes/#040--2026-12-28).

## Same Code Paths

Combined mode is not a separate implementation. It instantiates the same signer task and the same edge serving logic that run independently in split deployments. This makes combined mode useful for **validating your configuration** before splitting into a signer + edge topology — if it works in combined mode, it will work when split.

The signer task writes `bundle_dir/<label>.ahu` on its normal schedule, commits a snapshot to the state directory and hot-reloads its own router — through the same admission checks a standalone edge applies.

## Gossip in Combined Mode

Gossip can be enabled in combined mode, but it is rarely useful. Since the signer and edge share a process, bundles are available immediately — there is no fleet to coordinate. If you plan to add standalone edge nodes later, you can enable gossip on the combined node so it acts as a seed and its generation announcements appear in the fleet view. Gossip does not move bundles unless pull-on-announce is configured; see [Gossip Configuration](/deploy/gossip/), which also covers the `identity_key` that the default `auth_mode = "required"` needs.

## Live Nonce Signing

Combined mode supports `nonce_policy = "live"`, which signs fresh OCSP responses on demand with the client's nonce. Since the combined node holds signing keys, this works without forwarding:

```toml
[[ca]]
label        = "internal-ca"
nonce_policy = "live"
```

The signer looks up the certificate status from its loaded bundle, then builds a fresh response with that status and the client's nonce in `responseExtensions`.

## Key Rotation

Key rotation monitoring runs automatically in combined mode. Configure `[ca.key_rotation]` to receive warnings before the responder certificate expires and optionally run a renewal command:

```toml
[ca.key_rotation]
renew_before_days = 7
rotation_command  = "/usr/local/bin/renew-ocsp-cert.sh"
```

The certificate is checked before startup and before every generation pass, and, with a `[ca.key_rotation]` block and a `responder_cert`, every `check_interval_hours` (default 1) between passes. See [Key Rotation](/operate/key-rotation/).

## Health Probes and Standby

Two 0.4.0 settings apply to a combined node as they do elsewhere, both off
until configured. `server.health_listen` opens a plain-HTTP listener with
`GET /healthz` and `GET /readyz`, so a load balancer can take a node with an
expired bundle out of rotation — see [Edge Mode](/deploy/edge/#health-probes).
The `[signer]` block (`standby`, `on_foreign_signer`, `chain_generations`,
`sign_threads`, `[signer.lease]`) is read by combined nodes as well as
signers — see [Signer Mode](/deploy/signer/#standby-signers-and-failover).

## Limitations

| Concern | Impact |
|---|---|
| Key exposure | Signing keys are on the network-facing node |
| Single point of failure | One process crash stops both signing and serving |
| No horizontal scaling | Cannot add edge replicas without deploying separate edge nodes |
| No air-gap | The signer cannot be isolated from the network |

## Migrating to Signer + Edge

When you outgrow combined mode, the migration is straightforward:

1. **Deploy edge nodes.** Install hoike with `mode = "edge"` on one or more edge servers, each with its own state directory and the signer's seal certificate in `seal_signer_pins`.

2. **Set up bundle distribution.** Get `<label>.ahu` from the combined node's `bundle_dir` into each edge's `bundle_dir` — a shared read-only volume, `rsync`, an artifact store. By default hoike does not do this for you: gossip announces a new generation but nothing fetches it unless [pull-on-announce](/deploy/gossip/#pulling-bundles-over-gossip) is configured, and each edge's first bundle arrives by file or `hoike import` either way. Publish by atomic rename; each edge picks the file up on its next poll (15 seconds by default).

3. **Verify edge serving.** Confirm that edge nodes are loading bundles and serving responses correctly.

4. **Switch the combined node to signer-only.** Change `mode = "combined"` to `mode = "signer"` on the original node. It will continue producing bundles but stop serving OCSP requests directly.

5. **Update DNS / load balancer.** Point OCSP traffic to the edge nodes instead of the former combined node.

The signer's bundle output format is identical regardless of mode — edges don't know or care whether their bundles came from a combined node or a dedicated signer.
