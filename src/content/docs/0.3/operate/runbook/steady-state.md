---
title: Steady state and alerts
description: Signer / combined. Every batchinterval seconds the signer reads the
  revocation source, derives the next epoch, produces <label>.ahu, commits a
  snapshot…
slug: 0.3/operate/runbook/steady-state
---

## Steady state

**Signer / combined.** Every `batch_interval` seconds the signer reads the
revocation source, derives the next epoch, produces `<label>.ahu`, commits a
snapshot and hot-reloads its own router. With `urgent_revocation = true` a
newly seen revocation triggers an off-cycle pass for that scope alone. Each
pass logs `signer_generation` on the `audit` target with the CA label, epoch,
entry count and `bundle_id`, and records
`hoike_signer_generation_duration_seconds`.

You can also produce on demand through the admin plane:
`POST /api/admin/sign/{label}` or `POST /api/admin/sign/all`. Both share the
background loop's signer mutex, so epoch derivation never races.

**Edge.** Serving-only modes poll the bundle directory every **15 seconds** and
hot-reload. The interval is `HOIKE_RELOAD_INTERVAL_SECS` in the service
environment (any positive integer; invalid or zero falls back to 15). Each poll
re-reads and re-verifies the whole bundle, seal included — at 25 MB that is
about 100 ms of CPU every 15 seconds, so raise the interval for very large
bundles. A failed reload logs a warning, increments
`hoike_bundle_load_failures_total`, and **keeps serving the previous
generation**; it never degrades to serving nothing.

For an immediate pickup instead of waiting out the poll, call
`POST /api/admin/bundles/reload` (minimum role Operator).

**A serial the bundle does not hold.** What a node answers for a serial with
no entry depends on the scope's completeness and on whether the request
carries a nonce:

| Scope | Request | Answer |
|---|---|---|
| No loaded scope for that issuer | any | unsigned `unauthorized` |
| `partial` | any | unsigned `unauthorized` |
| `authoritative-complete` | no nonce | unsigned `unauthorized` |
| `authoritative-complete` | nonce, `nonce_policy = "live"` on a node with the key | signed `unknown`, nonce echoed |
| `authoritative-complete` | nonce, `nonce_policy = "forward"` | forwarded to `forward_to` |

> **In 0.3.2 and earlier "authoritative-complete" here is the configured
> value alone.** A generation the signer downgraded to `partial` (the
> `HoikeCompletenessDowngraded` alert), or one that has expired, still gets
> a signed or forwarded `unknown`
> ([#59](https://github.com/czinda/hoike/issues/59)). Until you run a build
> with the fix, treat either condition as "this CA's `unknown` answers are
> not reliable".
>
> **Fixed on `main`, not yet released.** There the scope counts as
> `authoritative-complete` only when the configuration and the admitted
> bundle both say so, on signer, combined and edge alike, across reloads and
> restarts. A nonce request before the generation's `thisUpdate` or at or
> after its `nextUpdate` is answered `tryLater`. A signed `unknown` never
> outlives the generation's `nextUpdate`, and a live signature that fails is
> answered `internalError`. `GET /api/admin/status` shows both values:
> `completeness` in force and `configured_completeness`.
>
> Also fixed there: a CertID whose digest algorithm carries no parameter
> finds the entry stored with a NULL parameter, and the reverse
> ([#60](https://github.com/czinda/hoike/issues/60)). On 0.3.2 such a request
> misses. See [Release Notes](/0.3/project/release-notes/#unreleased).

**Every bundle has an identity.** Since 0.3.0 each produced bundle
carries a UUIDv7 `bundle_id`, visible in `ahu inspect`, in the
`signer_generation` / `bundle_install` audit events, in
`GET /api/admin/bundles`, and in the web UI's bundle table. Quote it when
correlating a signer pass with what an edge is serving — it is more precise
than an epoch number, which only orders generations within a scope.

***

## Monitoring

`deploy/prometheus/hoike.rules.yml` ships 17 alerts with promtool unit tests
(`deploy/prometheus/tests/`), and `deploy/grafana/hoike-dashboard.json` is a
reference dashboard — see [Monitoring and Alerting](/0.3/operate/monitoring/) for the
metric catalog and the alert expressions. The `for:` durations and thresholds are calibrated for a
24-hour validity window with a 1-hour batch interval; retune them to your own
numbers before deploying.

Metrics require a build with the `metrics` feature and a configured
`server.metrics_listen`. Configuring `metrics_listen` without the feature is
refused at startup rather than silently ignored.

| Alert | Severity | What it means | First action |
|---|---|---|---|
| `HoikeResponderDown` | critical | The scrape target is gone. | Check the unit; relying parties are now failing open or closed depending on their policy. |
| `HoikeBundleExpired` | critical | `next_update_seconds <= 0`. Responses are past `nextUpdate`. | Treat as an outage. Publish a fresh generation; see [Failure triage by load-failure reason](/0.3/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason). |
| `HoikeBundleRollbackRejected` | critical | An older or implausibly advanced epoch was offered and refused. | Never "fix" by resetting state. See [Failure triage by load-failure reason](/0.3/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason) (`rollback`). |
| `HoikeBundleForkRejected` | critical | A bundle's `prev_manifest_digest` does not match what this host last admitted — two divergent signing chains for one scope. | Stop publishing from the second signer before anything else. See [Failure triage by load-failure reason](/0.3/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason) (`fork`). |
| `HoikeBundleExpiringSoon` | warning | Under 4 hours of window left. | The signer has been down for most of its budget. Fix the signer or publish manually. |
| `HoikeBundleStale` | warning | The served bundle is older than 48 hours. | A bundle that is old but still valid; the signer stopped. |
| `HoikeEpochNotAdvancing` | warning | `hoike_bundle_epoch` flat for an hour. | Signer loop alive but producing nothing — check the revocation source. |
| `HoikeBundleLoadFailing` | warning | Load failures for a reason other than rollback/fork. | See [Failure triage by load-failure reason](/0.3/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason). |
| `HoikeRoutingCollision` | warning | One CertID matched more than one loaded scope. | Two bundles claim the same CA. Resolve which is authoritative; the responder answers from the first match and logs `routing_collision` with the chosen label. |
| `HoikeCompletenessDowngraded` | warning | A generation that claimed `authoritative-complete` was downgraded to `partial`, usually a missed `reconcile_secs` bound on the timestamp feed. | Fix the reconciliation cadence; until then the scope answers `unauthorized` on miss. |
| `HoikeInternalErrors` | warning | `status="internalError"` responses. | Logs; this is a bug or exhausted resources, not a client problem. |
| `HoikeUnauthorizedSurge` | warning | A rising share of `unauthorized`. | Usually the good-serials trap in [Bringing a CA online](/0.3/operate/runbook/bringing-a-ca-online/), a CertID the bundle does not cover, or a client querying the wrong responder. |
| `HoikeRequestLatencyHigh` | warning | p99 above threshold. | Check bundle size and reload interval before blaming the network. |
| `HoikeSignerGenerationSlow` | warning | Signing passes taking too long. | Source size, HSM latency, or contention with on-demand signing. |
| `HoikeGossipMembersDown` / `HoikeGossipNoPeers` | warning / info | Fleet membership shrank or is empty. | Informational only: gossip carries no serving dependency today. |
| `HoikeSha1CertIdsPersist` | info | Clients still sending SHA-1 CertIDs after 24 hours. | Plan the client migration before narrowing `certid_compat` from `dual`. |

The `audit` tracing target is always compiled in, feature flags or not, and
carries the operationally significant events: `bundle_admission`,
`bundle_load_failed`, `bundle_install`, `bundle_install_committed`,
`bundle_install_publication_warning`, `signer_generation`,
`signer_generation_failed`, `routing_collision`, `completeness_downgraded`,
`request_rejected` and `serials_query`. Route it to a longer-retention sink
than ordinary diagnostics.

***
