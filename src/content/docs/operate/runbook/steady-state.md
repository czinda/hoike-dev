---
title: "Steady state and alerts"
description: "Signer / combined. Every batchinterval seconds the signer reads the revocation source, derives the next epoch, produces <label>.ahu, commits a snapshot…"
---

## Steady state

**Signer / combined.** Every `batch_interval` seconds the signer reads the
revocation source, derives the next epoch, produces `<label>.ahu`, commits a
snapshot and hot-reloads its own router. With `urgent_revocation = true` a
newly seen revocation triggers an off-cycle pass for that scope alone. With
`urgent_revocation = "delta"` that pass signs only the newly revoked
certificates and writes `<label>.delta.ahu` beside the bundle (see "Delta
generations" below). With `incremental_signing = true` a scheduled or
on-demand pass keeps the responses of the current generation that still say
what the source says and have at least half of their validity left, and signs
only the rest; the generation it publishes is a whole bundle either way, with
at least half of `validity_secs` ahead of it rather than nearly all (README,
"Incremental signing"). Each
pass logs `signer_generation` on the `audit` target with the CA label, epoch,
entry count, certificates `signed` and `kept`, and `bundle_id`, and records
`hoike_signer_generation_duration_seconds` and
`hoike_signer_certificates_total{ca,how}`. A pass that fails logs
`signer_generation_failed` with its `trigger` (`startup`, `scheduled`,
`urgent`, `on_demand`, `on_demand_all`; `command` for a pass run by `hoike
sign --config`, which has no metrics) and counts in
`hoike_signer_generation_failures_total{trigger}`; the node keeps serving the
generation it has, and the loop tries again at the next `batch_interval`.

You can also produce on demand through the admin plane:
`POST /api/admin/sign/{label}` or `POST /api/admin/sign/all`. Both share the
background loop's signer mutex, so epoch derivation never races.

**Edge.** Serving-only modes poll the bundle directory every **15 seconds** and
hot-reload. The interval is `HOIKE_RELOAD_INTERVAL_SECS` in the service
environment (any positive integer; invalid or zero falls back to 15). Since 0.4.0 a
poll loads a bundle only when its file changed (size, modification time,
device or inode); a load reads and verifies the whole bundle, seal included,
which is about 100 ms of CPU at 25 MB. Releases through 0.3.2 did that on
every poll. A failed reload logs a warning, increments
`hoike_bundle_load_failures_total`, and **keeps serving the previous
generation**; it never degrades to serving nothing.

For an immediate pickup instead of waiting out the poll, call
`POST /api/admin/bundles/reload` (minimum role Operator).

**A serial the bundle does not hold.** A request for a serial with no entry
is answered from the generation the node is serving at that moment, not from
the configuration alone:

| Scope of the serving generation | Request | Answer |
|---|---|---|
| No loaded scope for that issuer | any | unsigned `unauthorized` |
| `partial` | any | unsigned `unauthorized` |
| `authoritative-complete` | no nonce | unsigned `unauthorized` |
| `authoritative-complete`, inside its window | nonce, `nonce_policy = "live"` on a node with the key | signed `unknown`, nonce echoed |
| `authoritative-complete`, inside its window | nonce, `nonce_policy = "forward"` | forwarded to `forward_to` |
| `authoritative-complete`, before `thisUpdate` or at/after `nextUpdate` | nonce | unsigned `tryLater` |

A scope counts as `authoritative-complete` only when the CA's configured
`completeness` **and** the admitted bundle's manifest both say so. A
generation the signer downgraded to `partial` (the
`HoikeCompletenessDowngraded` alert) is treated as partial on every node that
admits it — signer, combined and edge — until a complete generation replaces
it, by reload or after a restart. A complete bundle under a CA configured
`partial` stays partial. `GET /api/admin/status` shows both values per bundle:
`completeness` is the one in force, `configured_completeness` is what the
configuration asks for.

A signed `unknown` carries `thisUpdate` = now and a `nextUpdate` that never
passes the generation's own `nextUpdate` (or the responder certificate's
`notAfter`). If the live signer fails, the answer is `internalError`.

**SHA-1 and SHA-256 CertIDs with or without the NULL.** Some clients encode
the digest algorithm in a CertID with a NULL parameter and some leave the
parameter out; both name the same certificate. hoike answers both from the
same entry — pre-signed and live — for SHA-1 and the SHA-2 family. Nothing in
a bundle changes: entries are stored and signed under the NULL form, and a
response carries the CertID as it was signed. A parameter that is neither
absent nor NULL matches nothing.

### Pulling bundles over gossip

Instead of moving files, nodes can fetch each generation from one another.
It needs authenticated gossip (README, rollout sequence) and two settings.

On every node that should hand out bundles — the signer, and normally every
edge, so the signer's link does not serve the whole fleet:

```toml
[server]
publish_bundles = true

[gossip]
advertise_bundle_url = "https://ocsp-1.example"   # this node, as peers reach it
```

On every node that should fetch:

```toml
[gossip.pull]
enabled = true
allowed_hosts = ["signer-1.example", "ocsp-1.example", "ocsp-2.example"]
max_bundle_bytes = 268435456
```

What happens: the signer announces each generation with its URL; a node that
holds an older generation for that CA waits up to `jitter_secs`, fetches the
bundle, checks it is the announced manifest, and installs it exactly as
`hoike import` would. It then announces it too. Every node with gossip on
repeats its announcements every `reannounce_secs` (default 300), and every
node that pulls re-reads what it has heard every `anti_entropy_secs`
(default 300) — that is how a node that was down catches up. An urgent
revocation notice skips the waits.

**Delta generations.** A signer with `urgent_revocation = "delta"` answers a
new revocation by signing just those certificates and keeping the rest of the
generation it holds. It writes two files: the new full bundle, `<label>.ahu`,
and `<label>.delta.ahu`, the difference from the generation before. Nodes do
not serve the delta. A node that holds the previous generation rebuilds the
signer's bundle from it — the same bytes, or the attempt fails — and installs
that through ordinary admission. Nothing changes in an edge's configuration.

- With pull on, the announcement says when the announcing node has a delta
  and from which generation. A node holding that generation fetches the delta
  (`/.well-known/ahu/delta/<digest>`) and fetches the full bundle if that does
  not work out; every other node fetches the full bundle. `allowed_hosts` and
  `max_bundle_bytes` apply to both.
- Without pull, copy either file. `<label>.delta.ahu` in the bundle directory
  is picked up by the reload poll; `hoike import --bundle <label>.delta.ahu`
  installs it on a stopped node. If the node does not hold the delta's base
  the file is ignored (`hoike import` says so and exits non-zero): copy the
  full bundle.
- A delta generation ends when the generation it was built on ends. It buys
  revocation latency, not validity: the scheduled pass must still run. If the
  current generation has under five minutes left, or the signer holds none it
  produced itself, or the responder certificate changed, the urgent pass signs
  a whole generation instead and says so in the log.
- `signer_generation` audit events carry `form`, `bundle_bytes` and
  `delta_bytes`. On receiving nodes, `hoike_bundle_delta_total{ca,result}` and
  the `bundle_delta_applied` / `bundle_delta_rejected` events say what was
  done with each delta. `rejected` is the only result that points at a fault —
  a delta that does not reproduce the bundle it names, or whose bundle
  admission refused — and the node then takes the full bundle as usual.
- The signer checks for new revocations every 300 seconds
  (`HOIKE_URGENT_POLL_SECS` changes that; the source is read in full each
  time).

Things to know before turning it on:

- **The first bundle is still yours to deliver.** A node with no bundle does
  not start. `hoike import` it once; pull keeps it current afterwards.
- **`allowed_hosts` is the security boundary of the fetch.** List exactly the
  `host` or `host:port` of each peer's `advertise_bundle_url`. An announcement
  naming any other host, another path, or `http://` (without `insecure`) is
  not requested at all (`result="refused_url"`). Do not widen it to a
  wildcard proxy or a load balancer that reaches other services.
- **The seal is the authentication; TLS protects the transfer.** A pulled
  bundle passes the same seal, scope, rollback and continuity checks as a
  file. Use `https` with `ca_cert` for a private CA. `insecure = true`
  allows cleartext `http://` and is for a closed network.
- **Give the pulling node a writable `bundle_dir`.** The installation is
  committed to the state directory first and then written to
  `<bundle_dir>/<label>.ahu`; on a read-only bundle volume the node still
  serves the new generation, logs `bundle_install_publication_warning`, and
  after a restart recovers it from the state directory.
- **Stop the file delivery, or leave it — not half of it.** The directory
  poll keeps running. A file job that delivers an *older* bundle after a
  newer one was pulled is refused as a rollback and pages
  `HoikeBundleRollbackRejected`.
- **An active signer never pulls.** A standby signer does, so it stays level
  for failover without a delivery job.
- **Memory.** One download at a time, held in memory: budget
  `max_bundle_bytes` on top of the serving footprint, and the same per
  concurrent transfer (at most 8) on a node that publishes.

`hoike check` prints `Publish:` and `Pull:` lines for the effective posture.
Watch `hoike_bundle_pull_total{result}`; the audit events
`bundle_pull_started`, `bundle_pull_installed`, `bundle_pull_rejected` and
`bundle_pull_fork` name the peer and URL. Pull has run between processes on
one host only ([`docs/delivery-plans/C5-gossip-pull-on-announce.md`](https://github.com/czinda/hoike/blob/v0.4.0/docs/delivery-plans/C5-gossip-pull-on-announce.md)).

### A standby signer

Without a signer lease (next but one section) there is no election: one
signer per CA is active because you made it so, and a second signer host is
safe to keep running only as a **standby**:

```toml
[signer]
standby = true                  # sign nothing until activated
on_foreign_signer = "stall"     # or "alert" (default); "stall" needs gossip
chain_generations = true        # see "Chained generations" below
sign_threads = 8                # threads that sign in a pass (default 1); see docs/performance.md
```

A standby runs the full preflight — keys, token, responder certificate, seal
pair — so a broken standby is found at start, not at failover. It then signs
nothing: not at startup, not on schedule, not on a new revocation, and
`POST /api/admin/sign/*` answers `409`. It serves OCSP from the bundle it was
given and re-reads its bundle directory every `HOIKE_RELOAD_INTERVAL_SECS`
(15 by default), exactly as an edge does, so **delivering each generation to
the standby's bundle directory keeps its state level with the fleet**. That is
what makes its first epoch after activation the right one.

A standby needs a bundle to start from. With an empty bundle directory it
exits and says so; install the active signer's current bundle first:

```bash
hoike import --bundle /srv/transfer/issuing.ahu --ca issuing --config /etc/hoike/hoike.toml
```

`hoike check` prints the role (`Start: STANDBY`), whether a second signer can
be detected, and whether generations are chained. `GET /api/admin/signer`
(Viewer) reports `state` (`active`, `standby`, `stalled`, or `no_lease` on a
node with a signer lease it does not hold), every foreign
generation seen, and `behind_fleet` — announcements for this node's CAs that
are ahead of what it holds.

### Signer failover

Use this when the active signer host is lost, or to move signing on purpose,
and the signers have no lease. It is manual: the outage budget in [The signer outage budget](/operate/runbook/outage-budget/) is the
time you have. With `[signer.lease]` the next section replaces steps 1 to 4.

1. **Prove the old signer is stopped.** This is the step nothing checks for
   you. Disable its unit and confirm the process is gone; if the host is
   unreachable, fence it — power it off, or revoke its HSM partition or key
   access — before going on. A signer that is merely partitioned from you is
   still signing.
2. **Bring the standby level.** If it has been running and receiving bundles,
   it already is: `GET /api/admin/bundles` shows the epoch the fleet serves.
   If it was not running, or missed deliveries, install the last published
   bundle with `hoike import` as above, or restore the paired state backup
   ([Backup and restore](/operate/runbook/backup-and-restore/)). Its next epoch is its own high-water mark plus one, so a standby
   that is behind would sign an epoch the fleet has already seen — and every
   edge would refuse it (`reason="rollback"`).
3. **Activate.**

   ```bash
   curl -sS -X POST -H "Authorization: Bearer $TOKEN" \
     https://standby.example:2561/api/admin/signer/activate
   ```

   Administrator role; audit event `signer_activated` with the operator's
   name. Activation re-reads the bundle directory first, then refuses with
   `409` and a `behind_fleet` list if another node has announced a generation
   this node does not hold. Bring the node level and retry. `{"force": true}`
   overrides the refusal: use it only when the other signer's last generation
   never reached the edges and is to be superseded.
4. **Sign.** `POST /api/admin/sign/all` signs now; otherwise the next
   scheduled pass does.
5. **Verify.** The response's `epoch` is one above the last one the fleet
   served; `hoike_bundle_epoch` advances on the edges once the bundle is
   delivered; `GET /api/admin/gossip` shows no node `epochs_behind`.
6. **Make it permanent.** Set `standby = false` in the new signer's
   configuration, or the next restart puts it back in standby.

**Fail-back.** The old host's state stopped at the generation it last signed.
Before it runs again, set `standby = true` in its configuration and deliver
the current bundle to it. Started as an active signer it would sign the epoch
after its own stale high-water mark, and the fleet would refuse that too.

**If a second signer runs anyway.** A signer that receives another node's
generation announcement for one of its own CAs — ahead of its own, or at the
same epoch with a different manifest — logs it at error, writes the audit
event `foreign_signer_seen`, and counts it in
`hoike_signer_foreign_generation_total{ca}` (alert `HoikeForeignSignerSeen`).
With `on_foreign_signer = "stall"` it also stops signing (`signer_stalled`,
alert `HoikeSignerStalled`) and stays stopped until an administrator
activates it. Detection needs gossip between the two signers; without gossip
the first sign of a second signer is an edge refusing a bundle
(`reason="fork"` or `"rollback"`, [Failure triage by load-failure reason](/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason)). Live-nonce responses are not affected
by a stall: they are signed per request and fork nothing.

### Signer lease

With a lease, two or more signer hosts for a CA are all configured as active
and a shared database decides which one signs. Failover needs nobody: when
the holder stops renewing, another signer takes the lease within `ttl_secs`
and signs at once. It is off unless configured, and it needs a build with the
database's feature (`--features mirror-postgres` or `mirror-mariadb`; a
default build refuses to start with `[signer.lease]`).

```toml
[signer]
chain_generations = true          # recommended with a lease; see below

[signer.lease]
backend = "postgres"              # or "mariadb"; sqlite is refused
dsn_env = "HOIKE_LEASE_DSN"       # the NAME of the variable holding the DSN
tls_ca  = "/etc/hoike/lease-ca.pem"
holder  = "signer-1"              # unique per host; default: gossip.node_name
ttl_secs = 60                     # 15 to 3600
margin_secs = 15                  # 1 to ttl_secs / 3
```

The DSN follows the SQL mirror's rules (README, "SQL issuance mirror"):
`sslmode=verify-full` / `ssl-mode=VERIFY_IDENTITY` with `tls_ca`; cleartext
only by an explicit `disable` / `DISABLED`. The database need not be the
mirror's. hoike creates one table, `signer_lease`, with one row per CA; the
account needs `CREATE TABLE` once and `SELECT`, `INSERT`, `UPDATE` on it.

**What it guarantees.** The database, not the signer, numbers the
generations. A pass asks it for the next epoch, signs, and then asks it to
clear that one bundle for publication; the database says yes only to the
current holder, for the last epoch it handed out. A signer that was paused,
partitioned or slow past its lease gets a no, and **throws the signed bundle
away** — it is never written, installed or announced
(`signer_lease_discarded` audit event). So one epoch has at most one
published generation whatever the signers do, and that is the check every
edge already makes. Nothing changes on an edge, in the bundle format or in
gossip.

**What a node does.**

- It renews every `ttl_secs / 3` and stops relying on the lease
  `margin_secs` before its own deadline, measured on its monotonic clock from
  before the request that granted it. Wall-clock steps on a signer do not
  matter; the database's clock is the only one that judges expiry.
- Without the lease it behaves like a standby: state `no_lease`, `409` on
  `POST /api/admin/sign/*`, follows its bundle directory, pulls announced
  generations if `[gossip.pull]` is on, and does not count the holder's
  announcements as a second signer. **Deliver generations to every signer**
  (shared transfer, or pull-on-announce) exactly as for a standby: a signer
  that starts with no bundle and no lease exits and says so.
- When it gains the lease it signs a whole generation immediately. Its first
  generation as holder is never a delta.
- A node with several CAs holds the lease for all of them or none.

**Timing.** An unplanned takeover takes up to `ttl_secs` plus one renewal
interval (80 s with the defaults). Raise `ttl_secs` if the path to the
database is slow enough that renewals are missed (`HoikeSignerLeaseFlapping`);
lower it only if 80 s matters against `validity_secs`, which it rarely does.

**Planned handover.**

```bash
curl -sS -X POST -H "Authorization: Bearer $TOKEN" \
  https://signer-1.example:2561/api/admin/signer/release
```

Administrator role; audit event `signer_lease_released`. The node finishes
any pass in progress, gives the lease up and becomes a standby, so another
signer takes over within one renewal interval instead of a whole TTL. It
competes again after `POST /api/admin/signer/activate` (or a restart, unless
`signer.standby = true`). `activate` on a node in `no_lease` answers `409`:
a lease is not granted by an operator, it is released by the holder.
`signer.standby = true` still means "do not compete".

**The database is now a signing dependency.** While no signer can reach it,
no signer signs (`HoikeSignerLeaseStoreUnreachable`); serving is unaffected
and responses stay valid for `validity_secs`, so the outage budget in [The signer outage budget](/operate/runbook/outage-budget/)
applies to the database too. Run it the way that budget demands. Two
properties are required of it:

1. *It must not lose acknowledged writes on failover.* Use synchronous
   replication (PostgreSQL `synchronous_commit = on` with a synchronous
   standby; Galera or semi-synchronous replication for MariaDB). An
   asynchronous replica promoted after a crash can hand out an epoch a
   second time.
2. *Its clock must not jump.* Lease expiry is the database server's clock.

**After restoring the lease database from a backup**, its epoch counter may
be behind the fleet. The holder's own state keeps it above anything it
published or was given, so **bring every signer level with the fleet before
it can take the lease** (deliver or `hoike import` the current bundle, as for
a standby). A signer that was not level repeats epochs: every edge refuses
them (`reason="rollback"`, and with chained generations one further
generation as `reason="fork"`), loudly, until its numbering is clear of what
the fleet holds — an outage of signing progress, not a fork. `hoike check
--online` prints each CA's row (holder, term, epoch); compare `epoch` with
`hoike_bundle_epoch` on the edges before starting signers after a restore.

**Chained generations with a lease.** With `chain_generations = true` the
new holder's first generation names the last one the database cleared, even
if that generation never reached the new holder. Recommended: it makes the
sequence auditable end to end (`ahu inspect`).

**Looking at it.** `hoike check` prints the lease settings and the channel
to the database; `--online` adds the rows. `GET /api/admin/signer` has a
`lease` object: `held`, this node's `holder` name, `store_error` when the
last renewal failed, and each CA's row. Metrics:
`hoike_signer_lease_held` (0/1), `hoike_signer_lease_renew_failures_total`,
and `hoike_signer_state{state="no_lease"}`. Audit events:
`signer_lease_acquired`, `signer_lease_lost`, `signer_lease_unavailable`,
`signer_lease_released`, `signer_lease_discarded`.

**What it does not do.** It does not stop a host you have lost control of
from *serving*, and it does not protect against two signers pointed at
different lease databases, or one configured without `[signer.lease]` at
all — `on_foreign_signer` detection (above) still covers those, and stays
on. It has run against single PostgreSQL and MariaDB servers, not against
managed or clustered databases ([`docs/qualification/sql-mirrors.md`](https://github.com/czinda/hoike/blob/v0.4.0/docs/qualification/sql-mirrors.md)).

### Chained generations

With `signer.chain_generations = true` every generation carries the digest of
the manifest it follows (`ahu inspect` prints `prev_manifest_digest`). An edge
then refuses a generation at the next epoch that was built on a different
predecessor — the signature of two signers — in addition to the same-epoch
check it always made. A full generation further ahead is admitted on its epoch
and seal: an edge that missed a pass is not locked out.

**Upgrade every edge before switching this on.** Readers from 0.3.2 and
earlier apply the link strictly: after one missed generation they refuse
every later chained one with `reason="fork"`, and stay that way until their
state is restored. The setting is off by default for that reason.

**Every bundle has an identity.** Since this release each produced bundle
carries a UUIDv7 `bundle_id`, visible in `ahu inspect`, in the
`signer_generation` / `bundle_install` audit events, in
`GET /api/admin/bundles`, and in the web UI's bundle table. Quote it when
correlating a signer pass with what an edge is serving — it is more precise
than an epoch number, which only orders generations within a scope.

## Monitoring

`deploy/prometheus/hoike.rules.yml` ships 30 alerts with promtool unit tests
(`deploy/prometheus/tests/`), and `deploy/grafana/hoike-dashboard.json` is a
reference dashboard. The `for:` durations and thresholds are calibrated for a
24-hour validity window with a 1-hour batch interval; retune them to your own
numbers before deploying.

Metrics require a build with the `metrics` feature and a configured
`server.metrics_listen`. Configuring `metrics_listen` without the feature is
refused at startup rather than silently ignored.

### How long a revocation takes to arrive

The signer writes the latest revocation time among a generation's entries
into its manifest. Each node exports two gauges from it, per CA:

| Metric | Meaning |
|---|---|
| `hoike_bundle_newest_revocation_timestamp_seconds` | The latest revocation time in the generation being served. |
| `hoike_revocation_propagation_seconds` | Seconds from that time to this node starting to serve the generation, for the last generation that brought a later revocation. |

The slowest node in the fleet, and an alert on it:

```promql
max by (ca) (hoike_revocation_propagation_seconds)
max by (ca) (hoike_revocation_propagation_seconds) > 2 * 3600
```

Set the threshold from your own `batch_interval` and distribution method;
no alert for it ships in `hoike.rules.yml`. `/api/admin/bundles` carries the
same two numbers as `newest_revocation` and `revocation_lag_secs`.

What the number is and is not:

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

### Which nodes are behind, from one place

Every node with gossip on announces the generations it holds every
`gossip.reannounce_secs` (default 300), whether or not it publishes its
bundles. A node that hears them exports, for each other node:

| Metric | Meaning |
|---|---|
| `hoike_fleet_node_epochs_behind{node}` | How many epochs the node is behind the newest generation announced by anyone, for its worst CA. |
| `hoike_fleet_node_last_heard_seconds{node}` | Seconds since the node last announced. |

Scrape one node that hears the whole fleet, a signer usually, and the two
alerts `HoikeFleetNodeBehind` and `HoikeFleetNodeSilent` cover every edge
without relying on the edge's own alerts reaching you.
`/api/admin/gossip` lists the same per node under `nodes`.

What this is and is not:

- It is what each node *says* it holds, signed by that node's gossip key. It
  is not a probe of what the node answers.
- A node with gossip off, or one that never reached the node scraped, has no
  series at all. Compare the node names against your inventory.
- The node scraped does not appear in its own view.
- A node silent for an hour leaves the table; its last-heard age keeps
  counting until the node scraped restarts, and the alert stops after a day.
- In a fleet mixing this release with earlier ones, an earlier edge
  announces only if it publishes its bundles.

Each announcement carries the time its node made it. A node keeps the latest
from each other node for each CA, relays it once, and drops a copy, an
earlier one, one dated more than an hour back or more than five minutes
ahead. Two consequences:

- A node's last-heard age is the age of something that node said, not of an
  echo passed around by others, so a node that has stopped shows as silent.
- Node clocks have to agree to within the hour, which OCSP needs anyway. A
  node whose clock is further off is not heard: it shows as silent.

Earlier releases did neither: a node on an old epoch was often not heard,
because a newer announcement from any node displaced it, and every copy
heard was relayed again.

### Health probes

`server.health_listen` (for example `"0.0.0.0:2563"`) opens a plain-HTTP
listener with two routes. It needs no build feature. The same routes are on
`metrics_listen`. They are never on the OCSP port, where every path is an
OCSP request.

| Route | 200 means | Otherwise |
|---|---|---|
| `GET /healthz` | The process is serving HTTP. | No answer. |
| `GET /readyz` | Every configured CA has a bundle loaded and the clock is inside its validity window. | 503, with the reason per CA. |

A node past its bundle's `nextUpdate` keeps answering OCSP, with responses
clients reject as stale. `/readyz` is what lets a load balancer route around
it. The body names each CA:

```json
{"ready":false,"cas":[{"ca":"issuing-ca","state":"expired","valid_until":1797800000}]}
```

`state` is `ready`, `expired`, `not_yet_valid` (clock skew, or a post-dated
generation) or `no_bundle`. Readiness says nothing about whether the bundle
is the *newest* one: a node serving a valid generation that the fleet has
moved past is ready. Watch `epochs_behind` on the gossip view for that.

Kubernetes:

```yaml
livenessProbe:
  httpGet: { path: /healthz, port: 2563 }
  periodSeconds: 10
readinessProbe:
  httpGet: { path: /readyz, port: 2563 }
  periodSeconds: 10
  failureThreshold: 2
```

Do not point a liveness probe at `/readyz`: restarting a node does not give
it a fresh bundle, and a fleet whose signer is down would restart in a loop.

| Alert | Severity | What it means | First action |
|---|---|---|---|
| `HoikeResponderDown` | critical | The scrape target is gone. | Check the unit; relying parties are now failing open or closed depending on their policy. |
| `HoikeBundleExpired` | critical | `next_update_seconds <= 0`. Responses are past `nextUpdate`. | Treat as an outage. Publish a fresh generation; see [Failure triage by load-failure reason](/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason). |
| `HoikeBundleRollbackRejected` | critical | An older or implausibly advanced epoch was offered and refused. | Never "fix" by resetting state. See [Failure triage by load-failure reason](/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason) (`rollback`). |
| `HoikeBundleForkRejected` | critical | A bundle's `prev_manifest_digest` does not match what this host last admitted — two divergent signing chains for one scope. | Stop publishing from the second signer before anything else. See [Failure triage by load-failure reason](/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason) (`fork`). |
| `HoikeBundleExpiringSoon` | warning | Under 4 hours of window left. | The signer has been down for most of its budget. Fix the signer or publish manually. |
| `HoikeBundleStale` | warning | The served bundle is older than 48 hours. | A bundle that is old but still valid; the signer stopped. |
| `HoikeEpochNotAdvancing` | warning | `hoike_bundle_epoch` flat for an hour. | Signer loop alive but producing nothing — check the revocation source. |
| `HoikeBundleLoadFailing` | warning | Load failures for a reason other than rollback/fork. | See [Failure triage by load-failure reason](/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason). |
| `HoikeRoutingCollision` | warning | One CertID matched more than one loaded scope. | Two bundles claim the same CA. Resolve which is authoritative; the responder answers from the first match and logs `routing_collision` with the chosen label. |
| `HoikeCompletenessDowngraded` | warning | A generation that claimed `authoritative-complete` was downgraded to `partial`, usually a missed `reconcile_secs` bound on the timestamp feed. | Fix the reconciliation cadence; until a complete generation is admitted, every node serving this one answers `unauthorized` on a miss and signs or forwards no `unknown` ([Steady state](/operate/runbook/steady-state/#steady-state)). |
| `HoikeInternalErrors` | warning | `status="internalError"` responses: a live signature failed, or a forward was refused before it was sent (a cleartext `forward_to` without the insecure override). | Logs; this is a bug, exhausted resources or a forwarding misconfiguration, not a client problem. |
| `HoikeUnauthorizedSurge` | warning | A rising share of `unauthorized`. | Usually the good-serials trap in [Bringing a CA online](/operate/runbook/bringing-a-ca-online/), a CertID the bundle does not cover, or a client querying the wrong responder. |
| `HoikeRequestLatencyHigh` | warning | p99 above threshold. | Check bundle size and reload interval before blaming the network. |
| `HoikeSignerGenerationSlow` | warning | Signing passes taking too long. | Source size, HSM latency, or contention with on-demand signing. |
| `HoikeCrlFetchFailing` | warning | Every fetch of a CA's CRL (source configured by `url`) failed or was refused for 30 minutes. Signing continues from the cached CRL. | Check the CRL host. `rejected` and `replayed` results mean it is serving a CRL that does not verify or is older than the one held: read the `crl_fetch_rejected` / `crl_fetch_replayed` audit events. `hoike check --online` reproduces the fetch. |
| `HoikeCrlExpiringSoon` | critical | The cached CRL has under two hours to `nextUpdate` and no newer one has arrived. | Restore the CRL host or the CA's CRL publication before it expires; after that every pass for the CA fails. Tune the threshold to the CA's CRL overlap. |
| `HoikeSignerPassFailing` | warning | A signing pass failed in the last hour, or the node started on a failed first pass and no pass has succeeded since. The node is serving its last generation. | Read the `signer_generation_failed` audit event; usually the revocation source. `hoike check` on the signer rules out its own material. |
| `HoikeForeignSignerSeen` | critical | A signer received another node's generation for a CA it signs, ahead of or forked from its own. Two signers are producing. | Stop one of them before anything else. `foreign_signer_seen` audit events and `GET /api/admin/signer` name both nodes. [Steady state](/operate/runbook/steady-state/#steady-state) (Signer failover). |
| `HoikeSignerStalled` | critical | A signer with `on_foreign_signer = "stall"` stopped signing after such a sighting. | Decide which signer is the active one, stop the other, then `POST /api/admin/signer/activate` on the one that stays. |
| `HoikeNoActiveSigner` | warning | Every scraped signer has been in standby, stalled or without the lease for 15 minutes. | If the active signer is down, fail over ([Steady state](/operate/runbook/steady-state/#steady-state)). |
| `HoikeSignerLeaseStoreUnreachable` | critical | A signer's lease renewals have been failing for minutes. No signer signs while the lease database is unreachable. | The database first. `signer_lease_unavailable` audit event and `lease.store_error` in `GET /api/admin/signer` give the error. [Steady state](/operate/runbook/steady-state/#steady-state) (Signer lease). |
| `HoikeSignerLeaseNotHeld` | critical | Signers with a lease are running and none has held it for 5 minutes. | Every node is a standby (released or `signer.standby`) — activate one — or none reaches the database. [Steady state](/operate/runbook/steady-state/#steady-state) (Signer lease). |
| `HoikeSignerLeaseFlapping` | warning | A signer gained or lost the lease more than four times in 30 minutes. | Renewals are arriving late: database latency, a starved signer process, or `ttl_secs` too short. |
| `HoikeBundlePullFailing` | warning | Every pull of an announced generation for a CA failed for 30 minutes. The node serves what it holds. | `bundle_pull_rejected` audit events name the peer, URL and reason: `refused_url` is an `allowed_hosts` mismatch, `too_large` is `max_bundle_bytes`, `rejected` is a wrong or inadmissible bundle ([Failure triage by load-failure reason](/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason)), `error` is the transfer. |
| `HoikeBundlePullFork` | critical | A peer announced this node's epoch under a different manifest. Nothing was fetched. | Two signers produced the same epoch. Stop one; [Steady state](/operate/runbook/steady-state/#steady-state) (Signer failover). |
| `HoikeGossipMembersDown` / `HoikeGossipNoPeers` | warning / info | Fleet membership shrank or is empty. | No serving dependency. With pull-on-announce, a node outside the mesh stops receiving generations: check `hoike_bundle_epoch` on it. |
| `HoikeSha1CertIdsPersist` | info | Clients still sending SHA-1 CertIDs after 24 hours. | Plan the client migration before narrowing `certid_compat` from `dual`. |

**Request status on a forwarding node.** `hoike_requests_total{status}` says
what the client was sent. `forwarded` means the upstream's answer was relayed.
When the node answers in the upstream's place the label is the answer it gave:
`tryLater` (upstream unreachable, a non-2xx reply, the wrong media type or an
oversized body) or `internalError` (a forward refused locally). Before this
release all three were counted as `forwarded`, so a dashboard that divides
`forwarded` by all requests will show a lower, and now correct, ratio during
an upstream outage. `hoike_nonce_requests_total{outcome="forwarded"}` counts
forward attempts, whatever came back.

The `audit` tracing target is always compiled in, feature flags or not, and
carries the operationally significant events: `bundle_admission`,
`bundle_load_failed`, `bundle_install`, `bundle_install_committed`,
`bundle_install_publication_warning`, `signer_generation`,
`signer_generation_failed`, `signer_standby`, `signer_activated`,
`foreign_signer_seen`, `signer_stalled`, `bundle_pull_started`,
`bundle_pull_installed`, `bundle_pull_rejected`, `bundle_pull_fork`,
`bundle_delta_materialized`, `bundle_delta_applied`, `bundle_delta_rejected`,
`routing_collision`,
`completeness_downgraded`, `request_rejected`, `serials_query`,
`operator_login`, `operator_login_failed`, `operator_logout`, `bundle_reload`,
`key_rotation`,
`audit_log_opened` and `audit_checkpoint` (in the audit file only). Route it to a longer-retention sink
than ordinary diagnostics.

### The audit file

```toml
[audit]
path = "/var/log/hoike/audit.jsonl"
```

With this, every audit event is also appended to a file of its own, one JSON
record per line, whatever `RUST_LOG` says. The shipped units create
`/var/log/hoike`. A node that cannot open the file does not start. Each
start writes an `audit_log_opened` record, whose `command` is `serve`.

`hoike sign --config` writes the same file: a pass opens it, records its
start (`command` is `sign`), the installation and the `signer_generation`,
signs a checkpoint if there is a key, and exits. On a signing host that is
never left running, that is the whole record of what it signed. A pass that
cannot open the file does not sign. `hoike import` does not write the file:
its `bundle_install` records are in the command's own log output only.

```json
{"event":"bundle_install","fields":{"ca":"issuing-ca","epoch":7,"message":"..."},"prev":"9f2c…","seq":42,"time_unix_ms":1797800000000}
```

`prev` is the SHA-256 of the line before, and `seq` counts up by one, across
restarts. So:

```bash
hoike audit verify /var/log/hoike/audit.jsonl
```

reports the line after any record that was changed, removed or inserted, and
exits 1. It ends with the last record's number and digest:

```
records:  1841 (sequence 1 to 1841)
head:     1841:5b0e…c41a
result:   the chain holds
```

**The chain does not protect the end of the file.** Someone who can write
the file can cut records off the end, or write the whole file again with a
new chain, and `verify` alone will pass it. What shows that is a head kept
where they cannot reach. Copy the `head:` line off the host on a schedule,
and check a later capture against it:

```bash
hoike audit verify --expect-head 1841:5b0e…c41a /var/log/hoike/audit.jsonl
```

That fails if record 1841, exactly as it was, is no longer in the file.
The two sections below are the two ways hoike does this for you: it signs
for the records, and it sends them off the host.

Operating it:

- **Rotation.** Rename the file (logrotate `create`, not `copytruncate`). The
  node notices on its next record and starts a new file at the same path,
  whose first record names the last one of the old file. Verify a rotated
  set oldest first: `hoike audit verify audit.jsonl.1 audit.jsonl`. A newer
  file alone verifies with a note that it starts mid-chain.
  `copytruncate` breaks the chain.
- **A write that fails** (disk full, directory gone) loses that record from
  the file. The node keeps serving, says so on stderr, and counts it in
  `hoike_audit_log_write_failures_total`; the event is still on the
  diagnostic stream. Alert on that counter if the file is your record.
  `hoike_audit_log_records_total` counts what was written.
- **Durability.** A record is handed to the operating system when the event
  happens and is not forced to disk, so a power loss can lose the last few.
  A record cut short by a crash stays in the file; the next start writes
  past it and `verify` reports that one line.
- **One writer.** The file belongs to one node. `hoike serve` and `hoike
  sign --config` open it only once they hold the state directory's lock, so
  one that is refused the lock — a second server started by mistake, a pass
  run while the server is up — writes nothing. Two nodes given the same
  path, or any other process appending to it, produce two chains
  interleaved, which `verify` reports as broken.

### Signed checkpoints

```toml
[audit]
path = "/var/log/hoike/audit.jsonl"
checkpoint_key = "/etc/hoike/audit-checkpoint.key"
# checkpoint_secs = 300
```

```bash
openssl genpkey -algorithm ed25519 -out /etc/hoike/audit-checkpoint.key
```

```bash
openssl pkey -in /etc/hoike/audit-checkpoint.key -pubout -out audit-checkpoint.pub.pem
```

With a key, the node writes an `audit_checkpoint` record: an Ed25519
signature over that record's sequence number and its `prev`, and so over
every record before it. It writes one at each start, which signs for
whatever the last run left unsigned, and then at most `checkpoint_secs`
after any record that has none over it. A quiet node writes none.

Keep the public half off the host and verify with it:

```bash
hoike audit verify --checkpoint-key audit-checkpoint.pub.pem /var/log/hoike/audit.jsonl
```

```
records:  1841 (sequence 1 to 1841)
head:     1841:5b0e…c41a
signed:   through sequence 1839; 2 later record(s) have no signature over them yet
result:   the chain holds
```

With `--checkpoint-key`, every checkpoint must be signed by that key and
there must be at least one; a file written again by someone without the key
fails. Give the option more than once after replacing a key. Without the
option, checkpoints are counted and not judged.

What this does and does not give you:

- The key is a file the node reads. **Someone who can run as the `hoike`
  user, or as root, can read it and sign a rewritten file.** The signature
  holds against someone who can write the audit file and cannot read the
  key: log tooling, a backup that was altered, a copy handled off the host.
  Mode 0400, owned by `hoike`. There is no HSM-held checkpoint key.
- Records after the last checkpoint are not signed for, and a file cut back
  to an earlier checkpoint still verifies. `signed: through` tells you how
  far the signatures reach; an off-host head, or the collector below, is
  what shows a cut.
- The key must be a key of its own. hoike refuses the gossip identity key
  here; the OCSP and seal keys are other algorithms and do not load.
- A node stopped by a signal writes no last checkpoint. The next start
  signs for those records.

`hoike_audit_log_checkpoints_total` counts them. `hoike check` prints the
public key the node will sign with.

### Sending the audit records off the host

```toml
[audit]
path = "/var/log/hoike/audit.jsonl"
journal = true
```

With this, each record written to the file is also handed to journald, the
same line, under the identifier `hoike-audit`:

```bash
journalctl -t hoike-audit -o cat
```

From there the supported path is systemd's own forwarder,
`systemd-journal-upload`, to a `systemd-journal-remote` collector over
HTTPS (package `systemd-journal-remote` on both ends):

```ini
# /etc/systemd/journal-upload.conf on the node
[Upload]
URL=https://audit-collector.example.net:19532
ServerKeyFile=/etc/ssl/private/journal-upload.pem
ServerCertificateFile=/etc/ssl/certs/journal-upload.pem
TrustedCertificateFile=/etc/ssl/ca/audit-collector-ca.pem
```

It forwards the node's whole journal; there is no filter. On the collector,
take one node's records out and check them as you would the file:

```bash
journalctl -D /var/log/journal/remote -t hoike-audit _HOSTNAME=edge-01 -o cat > edge-01.audit.jsonl
```

```bash
hoike audit verify --checkpoint-key audit-checkpoint.pub.pem edge-01.audit.jsonl
```

One chain per node: where a host runs more than one node, add
`_SYSTEMD_UNIT=` to the match. This is the anchor for an edge: the
collector's copy is out of reach of the node, so a node file that was cut
or written again no longer matches it. Check a node file against the head
the collector's copy ends at with `--expect-head`.

What happens when something on the way is down:

| What is down | What happens |
|---|---|
| The collector | hoike does not know and does not wait. journald keeps the entries on the node; `systemd-journal-upload` keeps its position and sends from there when the collector answers again. Nothing is lost unless journald discards the entries first: size `SystemMaxUse=` and retention for your longest outage. |
| journald on the node | The record is in the file and not in the journal. hoike keeps serving, says so on stderr, and counts it in `hoike_audit_log_journal_failures_total`. The collector's copy then has a gap, which `verify` reports there as a break. |
| journald at start | A node with `journal = true` and no journald socket does not start. `hoike check` reports it. |
| journald's rate limit is reached | journald drops entries without telling hoike (default 10 000 per 30 s per unit). `request_rejected` events can reach that under a flood. The collector's copy has a gap; the node's file does not. Raise `LogRateLimitBurst=` in the unit if the collector's copy must be whole under load. |

A gap at the collector is not a loss: the node's file has every record, and
the two can be compared.

What is tested: `scripts/audit-journal-lab.sh`, which CI runs (job "Audit
records off the host"), sends a node's records through journald and
`systemd-journal-upload` to a collector, takes the collector away while the
node goes on writing, brings it back, and checks that the collector's copy
is the node's file line for line, that its checkpoints verify and that it
ends at the node's head. The collector there is on loopback over plain
HTTP, and the node is one that starts and stops. The TLS configuration
above, a journald that discards entries, and collectors other than
`systemd-journal-remote` are not tested.
