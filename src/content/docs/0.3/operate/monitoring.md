---
title: Monitoring and Alerting
description: hoike exposes Prometheus metrics on a dedicated listener and a
  structured audit log on its own tracing target. Since 0.3.0 the repository
  also ships…
slug: 0.3/operate/monitoring
---

hoike exposes Prometheus metrics on a dedicated listener and a structured
audit log on its own tracing target. Since 0.3.0 the repository also ships
alerting rules with unit tests and a reference Grafana dashboard under
[`deploy/prometheus/`](https://github.com/czinda/hoike/tree/main/deploy/prometheus)
and
[`deploy/grafana/`](https://github.com/czinda/hoike/tree/main/deploy/grafana).

What to do when an alert fires is in the
[Operations Runbook](/0.3/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason).
The audit event catalog is in [Audit Logging](/0.3/operate/audit-logging/).

## Enabling metrics

```toml
[server]
metrics_listen = "127.0.0.1:2561"
```

The listener serves `GET /metrics` in Prometheus text format and nothing else.
It is separate from the OCSP port and the admin API, unauthenticated by
design, and should be bound to a private interface (or wrapped in
`[server.metrics_tls]` with a client CA).

Metrics need a binary built with the `metrics` feature. Every published archive since 0.3.0
and the container image have it. A binary built with cargo's defaults
does not, and **`hoike check` and `hoike serve` refuse a configured
`metrics_listen` in such a build** rather than binding a port that answers
every scrape with HTTP 503, which is what releases before 0.3.0 did.

There is no `/health` endpoint on the OCSP port. A responder is healthy when
its scrape target is up and `hoike_bundle_next_update_seconds` is positive.

## Metric catalog

Every metric the server emits. Names and labels are from
`crates/hoike-server/src/obs.rs`.

### Serving

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hoike_requests_total` | counter | `ca`, `method`, `status` | OCSP requests processed. `method` is `get` or `post`. `status` is `good`, `revoked`, `unknown`, `unauthorized`, `malformed`, `internalError`, `tryLater` or `forwarded`. In 0.3.2 and earlier `forwarded` also counts a `tryLater` or `internalError` the node generated itself while forwarding; on `main`, not yet released, it means the upstream's answer was relayed. |
| `hoike_request_duration_seconds` | histogram | `ca` | Request processing latency. |
| `hoike_certid_hash_alg_total` | counter | `ca`, `alg` | CertID `hashAlgorithm` OIDs seen in requests. `1.3.14.3.2.26` is SHA-1 — watch it fall before narrowing `certid_compat`. |
| `hoike_nonce_requests_total` | counter | `ca`, `policy`, `outcome` | Nonce handling outcomes: `ignored`, `forwarded`, `live` or `rejected`. |
| `hoike_serials_query_total` | counter | `ca`, `kind` | Serials query API requests; `kind` is `enumerate`, `point` or `changes`. Unresolved labels are counted under the fixed `ca="unknown"`. |

A request that cannot be attributed to a configured CA is labelled
`ca="unknown"`, so label cardinality is bounded by your configuration, not by
what clients send.

### Freshness

Computed at scrape time against the scrape-time clock, per loaded CA scope.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hoike_bundle_next_update_seconds` | gauge | `ca`, `producer` | Seconds until the serving bundle's earliest `nextUpdate`. **The one number to alert on.** Zero means responses are expired. |
| `hoike_bundle_age_seconds` | gauge | `ca`, `producer` | Seconds since the serving bundle was produced. |
| `hoike_bundle_epoch` | gauge | `ca`, `producer` | Epoch of the serving generation. Flat means the signer has stopped producing. |
| `hoike_bundle_entries` | gauge | `ca`, `producer` | Entry count of the serving bundle. |

### Integrity

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hoike_bundle_load_failures_total` | counter | `ca`, `reason` | Bundle load and reload failures. `reason` is `rollback`, `fork`, `bundle`, `state`, `io` or `other`. A failed load keeps the previous generation serving. |
| `hoike_routing_collisions_total` | counter | `ca` | Requests where one CertID matched more than one loaded scope. The responder answers from the first by configuration order. *New in 0.3.0.* |
| `hoike_routing_collision_scopes` | gauge | `ca` | The widest collision seen — how many scopes matched. *New in 0.3.0.* |
| `hoike_completeness_downgrades_total` | counter | `ca` | Generations downgraded from `authoritative-complete` to `partial` because the timestamp feed missed its `reconcile_secs` bound. |

### Signer and fleet

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hoike_signer_generation_duration_seconds` | histogram | `ca` | Wall-clock time of a bundle-generation pass. |
| `hoike_signer_generation_failures_total` | counter | `trigger` | Signing passes that failed, by `startup`, `scheduled`, `urgent`, `on_demand` or `on_demand_all`. Every trigger is exported at zero from startup. *On `main`, not yet released; 0.3.2 does not export it.* |
| `hoike_gossip_members` | gauge | `state` | Known fleet members by SWIM state: `alive`, `suspect`, `down`. All three series are always emitted. |

## Scrape configuration

```yaml
scrape_configs:
  - job_name: hoike          # the rules' `up{job="hoike"}` expects this name
    static_configs:
      - targets: ['edge-1:2561', 'edge-2:2561', 'signer-1:2561']
```

## Alerting rules

`deploy/prometheus/hoike.rules.yml` ships **17 alerts** in 0.3.2, and 18 on
`main`. Each one has a
promtool unit test that drives the series and asserts the alert fires — and a
healthy-responder case that asserts none does. Both commands run in CI on
both pipelines:

```bash
promtool check rules deploy/prometheus/hoike.rules.yml
promtool test rules deploy/prometheus/tests/hoike.rules.test.yml
```

The `for:` durations and thresholds are calibrated for a 24-hour validity
window with a 1-hour batch interval. **Retune them to your own
[outage budget](/0.3/operate/runbook/outage-budget/)
before deploying.**

### Freshness

| Alert | Severity | Fires when | `for` |
|---|---|---|---|
| `HoikeBundleExpired` | critical | `hoike_bundle_next_update_seconds <= 0` | 5m |
| `HoikeBundleExpiringSoon` | warning | `hoike_bundle_next_update_seconds < 14400` (4 hours) | 15m |
| `HoikeBundleStale` | warning | `hoike_bundle_age_seconds > 172800` (48 hours) | 30m |
| `HoikeEpochNotAdvancing` | warning | `changes(hoike_bundle_epoch[24h]) == 0` | 1h |

### Integrity

| Alert | Severity | Fires when | `for` |
|---|---|---|---|
| `HoikeBundleRollbackRejected` | critical | any `reason="rollback"` load failure in 15 minutes | — |
| `HoikeBundleForkRejected` | critical | any `reason="fork"` load failure in 15 minutes | — |
| `HoikeBundleLoadFailing` | warning | any load failure for another reason in 30 minutes | 5m |
| `HoikeRoutingCollision` | warning | any routing collision in an hour | — |
| `HoikeCompletenessDowngraded` | warning | any completeness downgrade in an hour | — |

Rollback and fork are the two alerts the design singles out as needing a
human immediately: both mean something other than the authorized signer is
influencing what an edge is offered. Neither is ever fixed by resetting state.

### Serving

| Alert | Severity | Fires when | `for` |
|---|---|---|---|
| `HoikeResponderDown` | critical | `up{job="hoike"} == 0` | 2m |
| `HoikeInternalErrors` | warning | any `status="internalError"` response in 15 minutes | 5m |
| `HoikeUnauthorizedSurge` | warning | over half of a CA's answers are `unauthorized` (10-minute rate) | 15m |
| `HoikeRequestLatencyHigh` | warning | p99 latency above 100 ms | 10m |
| `HoikeSha1CertIdsPersist` | info | SHA-1 CertIDs still arriving | 24h |

### Signer and fleet

| Alert | Severity | Fires when | `for` |
|---|---|---|---|
| `HoikeSignerGenerationSlow` | warning | p90 generation time above 10 minutes | 1h |
| `HoikeSignerPassFailing` | warning | a signing pass failed in the last hour, or the node started on a failed first pass and no pass has succeeded since. *On `main`, not yet released: it reads a metric 0.3.2 does not export, so against 0.3.2 it never fires.* | — |
| `HoikeGossipMembersDown` | warning | any member in SWIM state `down` | 10m |
| `HoikeGossipNoPeers` | info | fewer than two members alive | 30m |

Gossip alerts are informational: gossip carries no serving dependency today,
because [pull-on-announce is not implemented](/0.3/deploy/gossip/).

## Grafana dashboard

Import `deploy/grafana/hoike-dashboard.json` and pick a Prometheus data
source. Twelve graphs in three rows, every one using a metric the server
actually emits (CI parses the dashboard's PromQL as rules to keep it that
way):

| Row | Panels |
|---|---|
| Freshness | Time until nextUpdate · Bundle age · Serving epoch · Entries per scope |
| Serving | Request rate by status · Request latency (p50 / p99) · CertID hash algorithms · Nonce outcomes |
| Integrity and fleet | Bundle load failures by reason · Routing collisions and completeness downgrades · Signer generation latency (p90) · Gossip membership |

## What the alerts have not been tested against

The rules are verified by unit test, not by deployment: no Prometheus server
was pointed at a running fleet to watch them fire. Treat the thresholds as a
reviewed starting point.
