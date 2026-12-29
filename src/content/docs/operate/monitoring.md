---
title: "Monitoring and Alerting"
description: "hoike exposes Prometheus metrics on a dedicated listener, health probes for a load balancer, and a structured audit log. The repository also ships…"
---

hoike exposes Prometheus metrics on a dedicated listener, health probes for
a load balancer, and a structured audit log on its own tracing target. Since
0.3.0 the repository also ships alerting rules with unit tests and a
reference Grafana dashboard under
[`deploy/prometheus/`](https://github.com/czinda/hoike/tree/main/deploy/prometheus)
and
[`deploy/grafana/`](https://github.com/czinda/hoike/tree/main/deploy/grafana).

What to do when an alert fires is in the
[Operations Runbook](/operate/runbook/steady-state/#monitoring), with the
load-failure reasons in
[Failure triage](/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason).
The audit event catalog is in [Audit Logging](/operate/audit-logging/).

## Enabling metrics

```toml
[server]
metrics_listen = "127.0.0.1:2561"
```

The listener serves `GET /metrics` in Prometheus text format, and the two
[health probes](#health-probes). It is separate from the OCSP port and the
admin API, unauthenticated by design, and should be bound to a private
interface (or wrapped in `[server.metrics_tls]` with a client CA).

Metrics need a binary built with the `metrics` feature. Every published archive since 0.3.0
and the container image have it. A binary built with cargo's defaults
does not, and **`hoike check` and `hoike serve` refuse a configured
`metrics_listen` in such a build** rather than binding a port that answers
every scrape with HTTP 503, which is what releases before 0.3.0 did.

## Health probes

```toml
[server]
health_listen = "0.0.0.0:2563"
```

`server.health_listen` opens a plain-HTTP listener with two routes. It needs
no build feature. The same routes are on `metrics_listen`. They are never on
the OCSP port, where every path is an OCSP request. 0.3.2 and earlier have
no health endpoint.

| Route | 200 means | Otherwise |
|---|---|---|
| `GET /healthz` | The process is serving HTTP. | No answer. |
| `GET /readyz` | Every configured CA has a bundle loaded and the clock is inside its validity window. | 503, with the reason for each CA. |

A node past its bundle's `nextUpdate` keeps answering OCSP, with responses
clients reject as stale. `/readyz` is what lets a load balancer route around
it. The body names each CA:

```json
{"ready":false,"cas":[{"ca":"issuing-ca","state":"expired","valid_until":1797800000}]}
```

`state` is `ready`, `expired`, `not_yet_valid` (clock skew, or a post-dated
generation) or `no_bundle`.

- **Readiness does not say the bundle is the newest one.** A node serving a
  valid generation that the fleet has moved past is ready. Watch
  `hoike_fleet_node_epochs_behind` for that.
- **Do not point a liveness probe at `/readyz`.** Restarting a node does not
  give it a fresh bundle, and a fleet whose signer is down would restart in
  a loop. Liveness goes to `/healthz`.

The Kubernetes probe definitions are in the
[runbook](/operate/runbook/steady-state/#health-probes).

## Metric catalog

Every metric the server emits. Names and labels are from
`crates/hoike-server/src/obs.rs`.

### Serving

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hoike_requests_total` | counter | `ca`, `method`, `status` | OCSP requests processed. `method` is `get` or `post`. `status` says what the client was sent: `good`, `revoked`, `unknown`, `unauthorized`, `malformed`, `internalError`, `tryLater`, `forwarded` or `served`. See [the two label changes in 0.4.0](#label-changes-in-040). |
| `hoike_requests_multi_certid_total` | counter | `ca`, `handling` | Requests carrying more than one `CertID`. `ca` is the CA of the first `CertID`; `handling` is `first` or `reject`, the value of `server.multi_certid`. *New in 0.4.0.* |
| `hoike_request_duration_seconds` | histogram | `ca` | Request processing latency. |
| `hoike_certid_hash_alg_total` | counter | `ca`, `alg` | CertID `hashAlgorithm` seen in requests. `alg` is one of six values: the OID of SHA-1 (`1.3.14.3.2.26`), SHA-224, SHA-256, SHA-384 or SHA-512, or `other`. Watch SHA-1 fall before narrowing `certid_compat`. |
| `hoike_nonce_requests_total` | counter | `ca`, `policy`, `outcome` | Nonce handling outcomes: `ignored`, `forwarded`, `live` or `rejected`. `forwarded` counts forward attempts, whatever came back, and since 0.4.0 includes the forward of a miss. |
| `hoike_serials_query_total` | counter | `ca`, `kind` | Serials query API requests; `kind` is `enumerate`, `point` or `changes`. Unresolved labels are counted under the fixed `ca="unknown"`. |

A request that cannot be attributed to a configured CA is labelled
`ca="unknown"`, so label cardinality is bounded by your configuration, not by
what clients send.

#### Label changes in 0.4.0

Two labels of the serving metrics changed, `status` in two ways and `alg`
in one. Check dashboards and alerts of your own that read them.

- **`hoike_requests_total{status}` on a forwarding node.** `forwarded` means
  the upstream's answer was relayed. When the node answers in the upstream's
  place the label is the answer it gave: `tryLater` (upstream unreachable, a
  non-2xx reply, the wrong media type or an oversized body) or
  `internalError` (a forward refused locally). 0.3.2 and earlier counted all
  three as `forwarded`, so an upstream outage looked like successful
  forwarding. A dashboard that reads `forwarded` as "requests sent upstream"
  should read `hoike_nonce_requests_total{outcome="forwarded"}` instead.
- **`hoike_requests_total{status}` for a response that covers several
  certificates** is `good`, `revoked` or `unknown`, as the response says of
  the certificate that was asked for. 0.3.2 and earlier counted all such
  responses as `served`. `served` remains for a stored answer the node
  cannot read as an OCSP response.
- **`hoike_certid_hash_alg_total{alg}` is limited to six values.** This is a
  security fix. In 0.3.0 to 0.3.2 the label was the digest OID exactly as
  the request carried it, including for requests answered `unauthorized`, so
  a client sending CertIDs under made-up OIDs could add a time series for
  each one and grow a node's memory until it was restarted. The label is now
  the OID for SHA-1, SHA-224, SHA-256, SHA-384 and SHA-512 and `other` for
  everything else. The five OIDs are reported as before, so the
  `HoikeSha1CertIdsPersist` alert and the dashboard's digest panel read what
  they read.

### Freshness

Computed at scrape time against the scrape-time clock, per loaded CA scope.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hoike_bundle_next_update_seconds` | gauge | `ca`, `producer` | Seconds until the serving bundle's earliest `nextUpdate`. **The one number to alert on.** Zero means responses are expired. |
| `hoike_bundle_age_seconds` | gauge | `ca`, `producer` | Seconds since the serving bundle was produced. |
| `hoike_bundle_epoch` | gauge | `ca`, `producer` | Epoch of the serving generation. Flat means the signer has stopped producing. |
| `hoike_bundle_entries` | gauge | `ca`, `producer` | Entry count of the serving bundle. |
| `hoike_bundle_newest_revocation_timestamp_seconds` | gauge | `ca`, `producer` | The latest revocation time in the generation being served, in Unix seconds. Absent for a generation signed by 0.3.2 or earlier, which carries no such time. *New in 0.4.0.* |
| `hoike_revocation_propagation_seconds` | gauge | `ca`, `producer` | Seconds from that time to this node starting to serve the generation, for the last generation that brought a later revocation. *New in 0.4.0.* |

#### How long a revocation takes to arrive

The signer writes the latest revocation time among a generation's entries
into the manifest (the
[`ahu.source.newest-revocation`](/evaluate/ahu-format/#manifest-extensions)
extension), and each node measures from it. The slowest node in the fleet,
and an alert on it:

```promql
max by (ca) (hoike_revocation_propagation_seconds)
max by (ca) (hoike_revocation_propagation_seconds) > 2 * 3600
```

Set the threshold from your own `batch_interval` and distribution method.
**No alert rule for it ships.** `/api/admin/bundles` carries the same two
numbers as `newest_revocation` and `revocation_lag_secs`. What the number is
and is not:

- It starts at the CA's revocation time, so it includes the time the CA took
  to publish (a CRL's issuing interval, for a CRL source) and any clock
  difference between the CA and the node.
- It is absent until a node, since it started, has received a generation
  with a later revocation time than the one it held. The generation a node
  starts with is not measured.
- A revocation whose time is earlier than one already served is not
  measured, and neither is a certificate coming off hold.
- A generation signed by an earlier release carries no time. The gauge keeps
  its last value.

### Integrity and distribution

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hoike_bundle_load_failures_total` | counter | `ca`, `reason` | Bundle load and reload failures. `reason` is `rollback`, `fork`, `bundle`, `state`, `io` or `other`. A failed load keeps the previous generation serving. |
| `hoike_routing_collisions_total` | counter | `ca` | Requests where one CertID matched more than one loaded scope. The responder answers from the first by configuration order. *New in 0.3.0.* |
| `hoike_routing_collision_scopes` | gauge | `ca` | The widest collision seen — how many scopes matched. *New in 0.3.0.* |
| `hoike_completeness_downgrades_total` | counter | `ca` | Generations downgraded from `authoritative-complete` to `partial` because the timestamp feed missed its `reconcile_secs` bound. |
| `hoike_bundle_pull_total` | counter | `ca`, `result` | Attempts to fetch and install a generation another node announced ([pull-on-announce](/deploy/gossip/)). `result` is `installed`, `rejected`, `error`, `refused_url`, `too_large` or `fork`. *New in 0.4.0.* |
| `hoike_bundle_pull_bytes_total` | counter | `ca` | Bytes of bundle downloaded from peers. *New in 0.4.0.* |
| `hoike_bundle_pull_duration_seconds` | histogram | `ca` | Time from starting a bundle fetch to its installation or refusal. *New in 0.4.0.* |
| `hoike_bundle_publish_total` | counter | `result` | Requests to the bundle retrieval route of a node with `server.publish_bundles`. `result` is `ok`, `partial`, `not_modified`, `not_found`, `busy`, `bad_range` or `delta`. *New in 0.4.0.* |
| `hoike_bundle_delta_total` | counter | `ca`, `result` | Deltas this node was offered, by file or over the network. `result` is `applied`, `already_held`, `other_base`, `no_base` or `rejected`. *New in 0.4.0.* |

### Signer

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hoike_signer_generation_duration_seconds` | histogram | `ca` | Wall-clock time of a bundle-generation pass. |
| `hoike_signer_generation_failures_total` | counter | `trigger` | Signing passes that failed, by `startup`, `scheduled`, `urgent`, `on_demand` or `on_demand_all`. Every trigger is exported at zero from startup. A combined node keeps serving its last generation through a failed pass, so this counter, not a dead process, is how the failure is seen. *New in 0.4.0.* |
| `hoike_signer_certificates_total` | counter | `ca`, `how` | What a scheduled or on-demand pass did for each certificate: `signed` it, or `kept` the response of the generation before (`incremental_signing`). *New in 0.4.0.* |
| `hoike_signer_state` | gauge | `state` | 1 for the state this signer is in (`active`, `standby`, `stalled` or `no_lease`), 0 for the others. Signer and combined nodes only. *New in 0.4.0.* |
| `hoike_signer_foreign_generation_total` | counter | `ca` | Generations announced by another node for a CA this node signs, ahead of or forked from this node's own. Exported at zero for every CA the node signs. *New in 0.4.0.* |
| `hoike_signer_lease_held` | gauge | — | 1 while this node holds the signer lease and can rely on it, else 0. Nodes with `[signer.lease]` only. *New in 0.4.0.* |
| `hoike_signer_lease_renew_failures_total` | counter | — | Rounds in which the lease store could not be reached. Nodes with `[signer.lease]` only. *New in 0.4.0.* |
| `hoike_crl_fetch_total` | counter | `ca`, `result` | Fetch attempts for a CRL source configured by `url`. `result` is `fetched`, `not_modified`, `error`, `rejected` or `replayed`; every result is exported at zero until it happens. *New in 0.4.0.* |
| `hoike_crl_fetch_age_seconds` | gauge | `ca` | Seconds since the CRL host last answered with the CRL or a 304. *New in 0.4.0.* |
| `hoike_crl_next_update_seconds` | gauge | `ca` | Seconds until the cached CRL's `nextUpdate`; negative once past. *New in 0.4.0.* |

### Fleet

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `hoike_gossip_members` | gauge | `state` | Known fleet members by SWIM state: `alive`, `suspect`, `down`. All three series are always emitted. |
| `hoike_fleet_node_epochs_behind` | gauge | `node` | How many epochs another node is behind the newest generation announced by anyone, for its worst CA, from its own announcements. *New in 0.4.0.* |
| `hoike_fleet_node_last_heard_seconds` | gauge | `node` | Seconds since another node last announced what it holds. *New in 0.4.0.* |

Every node with gossip on announces the generations it holds every
`gossip.reannounce_secs` (default 300), whether or not it publishes its
bundles. Scrape one node that hears the whole fleet, a signer usually, and
the two fleet alerts cover every edge without relying on the edge's own
alerts reaching you. `/api/admin/gossip` lists the same per node under
`nodes`. What this is and is not:

- It is what each node *says* it holds, signed by that node's gossip key. It
  is not a probe of what the node answers.
- A node with gossip off, or one that never reached the node scraped, has no
  series at all. Compare the node names against your inventory.
- The node scraped does not appear in its own view.
- A node silent for an hour leaves the table; its last-heard age keeps
  counting until the node scraped restarts, and the alert stops after a day.
- Node clocks have to agree to within the hour. A node whose clock is
  further off is not heard: it shows as silent.
- In a fleet mixing 0.4.0 with earlier releases, an earlier edge announces
  only if it publishes its bundles.

### Audit file

Exported by a node whose `[audit]` block names a file; see
[Audit Logging](/operate/audit-logging/#the-audit-file). All four are new in
0.4.0 and have no labels.

| Metric | Type | Meaning |
|---|---|---|
| `hoike_audit_log_records_total` | counter | Records written to the audit file. |
| `hoike_audit_log_write_failures_total` | counter | Records the node could not write to the file. The node keeps serving. **Alert on this if the file is your record**; no rule for it ships. |
| `hoike_audit_log_checkpoints_total` | counter | Signed checkpoint records written. |
| `hoike_audit_log_journal_failures_total` | counter | Records journald refused, with `journal = true`. The record stays in the file. |

## Scrape configuration

```yaml
scrape_configs:
  - job_name: hoike          # the rules' `up{job="hoike"}` expects this name
    static_configs:
      - targets: ['edge-1:2561', 'edge-2:2561', 'signer-1:2561']
```

## Alerting rules

`deploy/prometheus/hoike.rules.yml` ships **30 alerts** in 0.4.0 (17 in
0.3.2), with promtool unit tests under `deploy/prometheus/tests/` that drive
the series and assert the alert fires, and a healthy-responder case that
asserts none does. Four rules have no case that fires them:
`HoikeEpochNotAdvancing`, `HoikeRequestLatencyHigh`,
`HoikeSha1CertIdsPersist` and `HoikeSignerGenerationSlow`. Both commands run
in CI on both pipelines:

```bash
promtool check rules deploy/prometheus/hoike.rules.yml
promtool test rules deploy/prometheus/tests/hoike.rules.test.yml
```

The `for:` durations and thresholds are calibrated for a 24-hour validity
window with a 1-hour batch interval. **Retune them to your own
[outage budget](/operate/runbook/outage-budget/)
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
| `HoikeCrlFetchFailing` | warning | every fetch of a CA's CRL in 30 minutes failed or was refused (`error`, `rejected` or `replayed`, and none `fetched` or `not_modified`). Signing continues from the cached CRL. *New in 0.4.0.* | 10m |
| `HoikeCrlExpiringSoon` | critical | `hoike_crl_next_update_seconds < 7200` (2 hours). Once it passes, signing passes for the CA fail. Tune the threshold to the CA's CRL overlap. *New in 0.4.0.* | 10m |

Rollback and fork are the two alerts the design singles out as needing a
human immediately: both mean something other than the authorized signer is
influencing what an edge is offered. Neither is ever fixed by resetting state.

### Serving

| Alert | Severity | Fires when | `for` |
|---|---|---|---|
| `HoikeResponderDown` | critical | `up{job="hoike"} == 0` | 2m |
| `HoikeInternalErrors` | warning | any `status="internalError"` response in 15 minutes. Since 0.4.0 that includes a forward refused before it was sent and a live `unknown` that could not be signed. | 5m |
| `HoikeUnauthorizedSurge` | warning | over half of a CA's answers are `unauthorized` (10-minute rate) | 15m |
| `HoikeRequestLatencyHigh` | warning | p99 latency above 100 ms | 10m |
| `HoikeSha1CertIdsPersist` | info | SHA-1 CertIDs still arriving | 24h |

### Signer and fleet

The alerts in this group other than `HoikeSignerGenerationSlow`,
`HoikeGossipMembersDown` and `HoikeGossipNoPeers` are new in 0.4.0.

| Alert | Severity | Fires when | `for` |
|---|---|---|---|
| `HoikeForeignSignerSeen` | critical | a signer received another node's generation announcement for a CA it signs, ahead of or forked from its own, in the last 15 minutes. Two signers are producing. | — |
| `HoikeSignerStalled` | critical | `hoike_signer_state{state="stalled"} == 1`: a signer with `on_foreign_signer = "stall"` stopped signing after such a sighting | 1m |
| `HoikeNoActiveSigner` | warning | every scraped signer is in standby, stalled or without the lease | 15m |
| `HoikeSignerLeaseStoreUnreachable` | critical | more than three lease renewal failures in 5 minutes. No signer signs while the lease database is unreachable. | 2m |
| `HoikeSignerLeaseNotHeld` | critical | signers with `[signer.lease]` are running and none holds the lease | 5m |
| `HoikeSignerLeaseFlapping` | warning | a signer gained or lost the lease more than four times in 30 minutes | — |
| `HoikeSignerGenerationSlow` | warning | p90 generation time above 10 minutes | 1h |
| `HoikeSignerPassFailing` | warning | a signing pass failed in the last hour, or the node started on a failed first pass and no pass has succeeded since. The node is serving its last generation. | — |
| `HoikeGossipMembersDown` | warning | any member in SWIM state `down` | 10m |
| `HoikeBundlePullFailing` | warning | every pull of an announced generation for a CA in 30 minutes failed (`error`, `rejected`, `refused_url` or `too_large`, and none `installed`). The node serves what it holds. | 10m |
| `HoikeBundlePullFork` | critical | a peer announced this node's epoch under a different manifest in the last 15 minutes. Nothing was fetched. | — |
| `HoikeFleetNodeBehind` | warning | `hoike_fleet_node_epochs_behind >= 2`. One epoch behind is normal for a moment after every pass; two means the node missed a whole generation. | 15m |
| `HoikeFleetNodeSilent` | warning | no generation announcement from a node for over 30 minutes (and under a day, so a node removed from the fleet drops out) | 5m |
| `HoikeGossipNoPeers` | info | fewer than two members alive | 30m |

`HoikeSignerPassFailing` reads `hoike_signer_generation_failures_total`,
which 0.3.2 does not export: pointed at a 0.3.2 node, the rule never fires.

Gossip membership carries no serving dependency by itself. With
[pull-on-announce](/deploy/gossip/) switched on, a node outside the mesh
stops receiving generations: check `hoike_bundle_epoch` on it.

No rule ships for `hoike_revocation_propagation_seconds`, for the audit
file counters or for `hoike_requests_multi_certid_total`.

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

The dashboard has no panel for the metrics added in 0.4.0.

## What the alerts have not been tested against

The rules are verified by unit test, not by deployment: no Prometheus server
was pointed at a running fleet to watch them fire. Treat the thresholds as a
reviewed starting point. The signer lease, pull-on-announce and delta
generations that the new signer and fleet alerts watch are themselves tested
between processes on one host, not across hosts or at scale.
