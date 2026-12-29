---
title: "Audit Logging"
description: "hoike emits a structured audit log on a dedicated tracing target named audit. Every event is a single structured record at INFO or WARN level with an…"
---

hoike emits a structured audit log on a dedicated `tracing` target named `audit`. Every event is a single structured record at `INFO` or `WARN` level with an `event` field and a small set of typed fields. Some carry a short human-readable message as well; parsers should key on `event` and the fields and ignore the message. The audit target is always compiled in, whatever features the binary was built with.

Since 0.4.0 a node can also keep the audit events in [a file of their own](#the-audit-file), one JSON record a line, each chained to the line before so that `hoike audit verify` can check it; sign for the records with [checkpoints](#signed-checkpoints); and hand them to journald to be [forwarded off the host](#sending-the-audit-records-off-the-host). All three are off until `[audit]` is configured.

> **Filter caveat.** Audit events on the log stream pass through the same `RUST_LOG` filter as everything else. The default filter is `info,tower_http=debug`, which includes them. If you tighten logging (for example `RUST_LOG=warn`), add an explicit directive so audit is never silenced: `RUST_LOG=warn,audit=info`. The audit file ignores `RUST_LOG`.

## Event catalog

37 events at 0.4.0, and the three [PKCS#11 events](#pkcs11-events-031) below. 0.3.0 had eleven. Events and fields marked *0.4.0* are new in that release; fields are added, not renamed, so existing parsers keep working.

### Bundle production (signer, combined)

| `event` | Level | Fields | Meaning |
|---------|-------|--------|---------|
| `signer_generation` | info | `ca`, `trigger`, `epoch`, `bundle_id`, `entry_count`; `signed` and `kept` on scheduled, on-demand and command passes; `operator` on on-demand passes; `new_revocations`, `form`, `bundle_bytes` and `delta_bytes` on urgent passes; `bundle_bytes` on command passes | A new generation was produced and published. `trigger` is `scheduled`, `on_demand`, `on_demand_all`, `urgent` or `command`. `urgent` marks an off-cycle pass produced shortly after a newly detected revocation (the urgent poll runs every 300 seconds unless `HOIKE_URGENT_POLL_SECS` says otherwise). `command` is a pass run by `hoike sign --config` (*0.4.0*). `signed` and `kept` count the certificates the pass signed and those whose responses it kept from the generation before (`incremental_signing`); `form` is `full`, or `delta` when the urgent pass was also written as a delta. All fields after `entry_count` except `new_revocations` are *0.4.0*. |
| `signer_generation_failed` | info | `ca` (when known), `trigger`, `error` | Production failed; the previous generation stays in service. Since 0.4.0 the pass at startup also emits it, with `trigger = "startup"`: a combined node keeps serving through a failed first pass, so this event and `hoike_signer_generation_failures_total` are how the failure is seen. |
| `completeness_downgraded` | warn | `ca`, `bound_secs`, `age_secs` | A generation that claimed `authoritative-complete` was produced as `partial` because the timestamp feed's delete view was older than `reconcile_secs`. Also counted in `hoike_completeness_downgrades_total`. |
| `crl_fetched` | info | `ca`, `url`, `sha256`, `this_update`, `next_update`, `crl_number`, `bytes` | The signer fetched a CRL from a source configured by `url`, and accepted and cached it. *0.4.0* |
| `crl_fetch_rejected` | warn | `ca`, `url`, `sha256`, `reason`, `offered` | A fetched CRL did not authenticate or is not valid now (`offered` is how many CRLs the answer carried). It was not cached; signing continues from the cached CRL until that one's `nextUpdate`. *0.4.0* |
| `crl_fetch_replayed` | warn | `ca`, `url`, `sha256`, `fetched_this_update`, `cached_this_update` | A fetched CRL is older than the cached one. The cached CRL was kept. *0.4.0* |

### Signer role and lease (signer, combined)

All new in 0.4.0. The procedures are in the runbook:
[a standby signer](/operate/runbook/steady-state/#a-standby-signer),
[signer failover](/operate/runbook/steady-state/#signer-failover) and
[signer lease](/operate/runbook/steady-state/#signer-lease).

| `event` | Level | Fields | Meaning |
|---------|-------|--------|---------|
| `signer_standby` | info | `trigger` | The signer started in standby (`signer.standby = true`) and signs nothing until it is activated. `trigger` is `startup`. |
| `signer_activated` | info | `operator`, `was`, `forced`, `behind` | An Administrator called `POST /api/admin/signer/activate`. `was` is the state the node was in; `forced` says whether `{"force": true}` overrode the refusal; `behind` counts the announcements from other nodes that were ahead of, or forked from, what this node holds. |
| `foreign_signer_seen` | info | `ca`, `origin_node`, `producer`, `epoch`, `local_epoch`, `manifest_digest`, `action` | A signer received another node's generation announcement for a CA it signs, ahead of or forked from its own. Two signers are producing. `action` is `alert`, or `stall` with `on_foreign_signer = "stall"`. `local_epoch` is `-1` when the node holds no generation. Also counted in `hoike_signer_foreign_generation_total`. |
| `signer_stalled` | info | `ca`, `origin_node`, `epoch` | With `on_foreign_signer = "stall"`, the signer stopped signing after such a sighting, until an operator activates it. |
| `signer_lease_acquired` | info | `holder`, `scopes` | This node holds the signer lease and signs. |
| `signer_lease_lost` | info | `holder` | The lease is held by another node; this node follows the holder's generations. |
| `signer_lease_unavailable` | info | `holder`, `holding`, `error` | The lease store cannot be reached. No signer signs until it can. Written once when the outage starts, not on every failed renewal. |
| `signer_lease_released` | info | `operator`, `held` | An Administrator called `POST /api/admin/signer/release`; the node is a standby until it is activated. |
| `signer_lease_discarded` | warn | `ca`, `epoch`, `reason` | A generation was signed and then discarded, because the lease did not clear it for publication. This is what a signer paused or partitioned past its lease does in place of publishing. |

### Bundle admission and installation (every node)

| `event` | Level | Fields | Meaning |
|---------|-------|--------|---------|
| `bundle_load_failed` | info | `trigger`, `reason`, `error`, `ca` (when known) | A bundle was rejected at load; the previous generation keeps serving. `trigger` is one of `initial_load`, `scheduled_reload`, `admin_reload`, `on_demand_reload`, `on_demand_all_reload`. |
| `bundle_admission` | warn | `trust`, `producer` | A bundle was admitted **without** authenticating its seal, under `storage.allow_unauthenticated_bundles = true`. `trust` is `unauthenticated_demo`. Should never appear outside a local demo. |
| `bundle_install` | info | `ca`, `producer`, `bundle_id`, `epoch`, `signer`, `destination` | `hoike import` authenticated a bundle and is about to install it. `signer` is the SHA-256 fingerprint of the seal signer certificate. |
| `bundle_install_committed` | info | `ca`, `epoch`, `bundle_id` | The installation's state descriptor was committed — the point of no return for that generation. |
| `bundle_install_publication_warning` | info | `ca` | The installation is committed, but writing the convenience copy at the configured bundle path failed. Startup recovers from the committed snapshot; retrying the import repairs the path. |
| `bundle_pull_started` | info | `ca`, `peer`, `url`, `epoch`, `manifest_digest` | A node with `[gossip.pull]` is fetching a generation another node announced. *0.4.0* |
| `bundle_pull_installed` | info | `ca`, `peer`, `url`, `epoch`, `manifest_digest`, `bytes` | The pulled generation passed the admission `hoike import` performs and was installed. *0.4.0* |
| `bundle_pull_rejected` | info | `ca`, `peer`, `url`, `epoch`, `manifest_digest`, `result`, `backoff_secs`, `error` | A pull was not installed. `result` is the `hoike_bundle_pull_total` label: `refused_url` (outside `allowed_hosts`, off the bundle route, or `http://` without `insecure`), `too_large` (`max_bundle_bytes`), `rejected` (a wrong or inadmissible bundle) or `error` (the transfer). The node serves what it holds. *0.4.0* |
| `bundle_pull_fork` | info | `ca`, `peer`, `epoch`, `manifest_digest` | A peer announced this node's epoch under a different manifest: two signers produced the same epoch. Nothing was fetched. *0.4.0* |
| `bundle_delta_materialized` | info | `ca`, `base`, `manifest_digest`, `delta_bytes`, `bundle_bytes`, `records` | A full bundle was rebuilt from a delta and the generation the node holds, before it goes through admission. *0.4.0* |
| `bundle_delta_applied` | info | `ca`, `via`, `from` | The generation a delta stands for was installed. `via` is `file` or `pull`; `from` says where the delta came from. *0.4.0* |
| `bundle_delta_rejected` | info | `ca`, `via`, `from`, `error` | A delta was refused; the node serves the generation it already held. *0.4.0* |

### Serving and administration

| `event` | Level | Fields | Meaning |
|---------|-------|--------|---------|
| `request_rejected` | info | `reason`, `serial` | An OCSP request was refused. Today the only reason is `unauthorized` (a CertID under no scope this node serves). |
| `routing_collision` | warn | `ca`, `scopes`, `serial` | One CertID matched more than one loaded scope. The responder answered from `ca`, the first by configuration order; `scopes` is how many matched. Also counted in `hoike_routing_collisions_total`. *New in 0.3.0.* |
| `serials_query` | info | `ca`, `kind`, `operator`; `serial` on point lookups | A serials query API request. `kind` is `enumerate`, `point` or `changes`. In 0.3.2 and earlier this was the one event that named the operator. |
| `operator_login` | info | `operator`, `role`, `session_ttl_secs` | An operator logged in to the admin API. *0.4.0* |
| `operator_login_failed` | info | `operator` | A login was refused. `operator` is the name the request gave. *0.4.0* |
| `operator_logout` | info | `operator` | An operator logged out. *0.4.0* |
| `bundle_reload` | info | `trigger`, `operator`, `bundle_count` | An operator reloaded the bundles through the admin API. `trigger` is `admin_reload`. *0.4.0* |
| `key_rotation` | info | `ca`, `trigger`, `operator`, `outcome` | An operator ran the rotation command through the admin API. `trigger` is `admin`; `outcome` is `ok` or `failed`. *0.4.0* |

### The audit file itself

Written only by a node with `[audit] path`. *0.4.0*

| `event` | Level | Fields | Meaning |
|---------|-------|--------|---------|
| `audit_log_opened` | info | `path`, `version`, `command` | The audit file was opened. `command` is `serve` or `sign`. One at each start. |
| `audit_checkpoint` | — | the signature | A signed checkpoint. In the audit file only, never on the log stream. See [Signed checkpoints](#signed-checkpoints). |

### `bundle_id`

Since 0.3.0 `signer_generation`, `bundle_install` and `bundle_install_committed` carry the bundle's `bundle_id` — the UUIDv7 the signer assigned when it produced the generation. The same value appears in `ahu inspect`, `GET /api/admin/bundles` and the web UI, so a signer's production record can be matched exactly to what an edge installed. An epoch only orders generations within one scope; a bundle ID names one artifact. Bundles produced before 0.3.0 carry the nil UUID.

### `bundle_load_failed` reasons

| `reason` | Cause |
|----------|-------|
| `rollback` | Epoch lower than the persisted high-water mark (an equal epoch is accepted only for an identical manifest digest on restart), or an epoch jump larger than the built-in limit |
| `fork` | Two bundles claim the same epoch with different content — duplicate or compromised signer |
| `bundle` | Malformed container, seal verification failure, or a seal from an unauthorized signer |
| `state` | The anti-rollback state store could not be read or persisted |
| `io` | Filesystem error |
| `other` | Anything else; the accompanying `error` field carries detail |

`rollback` and `fork` are the events a SOC should alert on: both indicate that something other than the authorized signer is trying to influence what the edge serves.

## The audit file

New in 0.4.0, and off until it is configured.

```toml
[audit]
path = "/var/log/hoike/audit.jsonl"
```

With this, every audit event is also appended to a file of its own, one JSON record per line, whatever `RUST_LOG` says. The shipped systemd units create `/var/log/hoike` (`LogsDirectory=hoike`). A node told to keep the file and unable to open it does not start.

```json
{"event":"bundle_install","fields":{"ca":"issuing-ca","epoch":7,"message":"..."},"prev":"9f2c…","seq":42,"time_unix_ms":1797800000000}
```

`prev` is the SHA-256 of the line before, and `seq` counts up by one, across restarts and across rotation by rename.

`hoike sign --config` writes the same file: a pass opens it, records its start (`command` is `sign`), the installation and the `signer_generation`, signs a checkpoint if there is a key, and exits. On a signing host that is never left running, that is the whole record of what it signed. A pass that cannot open the file does not sign. **`hoike import` does not write the file**: its `bundle_install` records are in the command's own log output only.

### `hoike audit verify`

```bash
hoike audit verify /var/log/hoike/audit.jsonl
```

reports the line after any record that was changed, removed or inserted, and exits 1. It ends with the last record's number and digest:

```text
records:  1841 (sequence 1 to 1841)
head:     1841:5b0e…c41a
result:   the chain holds
```

**The chain does not protect the end of the file.** Someone who can write the file can cut records off the end, or write the whole file again with a new chain, and `verify` alone will pass it. What shows that is a head kept where they cannot reach. Copy the `head:` line off the host on a schedule, and check a later capture against it:

```bash
hoike audit verify --expect-head 1841:5b0e…c41a /var/log/hoike/audit.jsonl
```

That fails if record 1841, exactly as it was, is no longer in the file.

### Operating it

- **Rotation.** Rename the file (logrotate `create`, not `copytruncate`). The node notices on its next record and starts a new file at the same path, whose first record names the last one of the old file. Verify a rotated set oldest first: `hoike audit verify audit.jsonl.1 audit.jsonl`. A newer file alone verifies with a note that it starts mid-chain. `copytruncate` breaks the chain.
- **A write that fails** (disk full, directory gone) loses that record from the file. The node keeps serving, says so on stderr, and counts it in `hoike_audit_log_write_failures_total`; the event is still on the log stream. Alert on that counter if the file is your record. `hoike_audit_log_records_total` counts what was written.
- **Durability.** A record is handed to the operating system when the event happens and is not forced to disk, so a power loss can lose the last few. A record cut short by a crash stays in the file; the next start writes past it and `verify` reports that one line.
- **One writer.** The file belongs to one node. `hoike serve` and `hoike sign --config` open it only once they hold the state directory's lock, so a second server started by mistake, or a pass run while the server is up, writes nothing. Two nodes given the same path, or any other process appending to it, produce two chains interleaved, which `verify` reports as broken.

## Signed checkpoints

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

With a key, the node writes `audit_checkpoint` records: an Ed25519 signature over that record's sequence number and its `prev`, and so over every record before it. It writes one at each start, which signs for whatever the last run left unsigned, and then at most `checkpoint_secs` (default 300) after any record that has none over it. A quiet node writes none.

Keep the public half off the host and verify with it:

```bash
hoike audit verify --checkpoint-key audit-checkpoint.pub.pem /var/log/hoike/audit.jsonl
```

```text
records:  1841 (sequence 1 to 1841)
head:     1841:5b0e…c41a
signed:   through sequence 1839; 2 later record(s) have no signature over them yet
result:   the chain holds
```

With `--checkpoint-key`, every checkpoint must be signed by that key and there must be at least one; a file written again by someone without the key fails. Give the option more than once after replacing a key. Without the option, checkpoints are counted and not judged.

What this does and does not give you:

- The key is a file the node reads. **Someone who can run as the `hoike` user, or as root, can read it and sign a rewritten file.** The signature holds against someone who can write the audit file and cannot read the key: log tooling, a backup that was altered, a copy handled off the host. Mode 0400, owned by `hoike`. There is no HSM-held checkpoint key.
- Records after the last checkpoint are not signed for, and a file cut back to an earlier checkpoint still verifies. `signed: through` tells you how far the signatures reach; an off-host head, or the collector below, is what shows a cut.
- The key must be a key of its own. hoike refuses the gossip identity key here; the OCSP and seal keys are other algorithms and do not load.
- A node stopped by a signal writes no last checkpoint. The next start signs for those records.

`hoike_audit_log_checkpoints_total` counts them. `hoike check` prints the public key the node will sign with.

## Sending the audit records off the host

```toml
[audit]
path = "/var/log/hoike/audit.jsonl"
journal = true
```

With this, each record written to the file is also handed to journald, the same line, under the identifier `hoike-audit`:

```bash
journalctl -t hoike-audit -o cat
```

hoike opens no connection itself. The supported path from there is systemd's own forwarder, `systemd-journal-upload`, to a `systemd-journal-remote` collector over HTTPS. It forwards the node's whole journal; there is no filter. The forwarder's configuration and the commands that take one node's records out of the collector and verify them are in the [runbook](/operate/runbook/steady-state/#sending-the-audit-records-off-the-host). The collector's copy is out of reach of the node, so a node file that was cut or written again no longer matches it.

What happens when something on the way is down:

| What is down | What happens |
|---|---|
| The collector | hoike does not know and does not wait. journald keeps the entries on the node; `systemd-journal-upload` keeps its position and sends from there when the collector answers again. Nothing is lost unless journald discards the entries first. |
| journald on the node | The record is in the file and not in the journal. hoike keeps serving, says so on stderr, and counts it in `hoike_audit_log_journal_failures_total`. The collector's copy then has a gap, which `verify` reports there as a break. |
| journald at start | A node with `journal = true` and no journald socket does not start. `hoike check` reports it. |
| journald's rate limit is reached | journald drops entries without telling hoike (default 10 000 per 30 s per unit). `request_rejected` events can reach that under a flood. The collector's copy has a gap; the node's file does not. |

**What is tested.** `scripts/audit-journal-lab.sh`, which CI runs (job "Audit records off the host"), sends a node's records through journald and `systemd-journal-upload` to a collector, takes the collector away while the node goes on writing, brings it back, and checks that the collector's copy is the node's file line for line, that its checkpoints verify and that it ends at the node's head. The collector there is on loopback over plain HTTP. The TLS configuration, a journald that discards entries, and collectors other than `systemd-journal-remote` are not tested.

## Output and forwarding

Without `[audit]`, and in 0.3.2 and earlier, the log stream is the only copy. Audit events go to the same subscriber as operational logs, on stdout in the default `tracing` text format:

```text
2026-12-17T03:09:56.799134Z  INFO audit: authenticated bundle installation starting event="bundle_install" ca="demo-ca" producer=hoike-cli bundle_id=01a281f0-ccb1-775e-9c1b-46417d670ce0 epoch=1 signer=2cfea351262015a2f46c7cd27b07ef92a6d0024f854004945cd7554766ebec21 destination=/var/lib/hoike/bundles/demo-ca.ahu
2026-12-17T03:09:56.800650Z  INFO audit: authenticated bundle installation committed event="bundle_install_committed" ca="demo-ca" epoch=1 bundle_id=01a281f0-ccb1-775e-9c1b-46417d670ce0
```

After the `audit:` target marker comes an optional message, then `key=value` pairs. String values are quoted; numbers, identifiers and paths may be bare. Collectors reading this stream should key on the literal `audit:` marker and parse the `key=value` pairs, accepting both quoted and bare values. For JSON records, use [the audit file](#the-audit-file) or its journald copy.

Under systemd, stdout lands in journald; with the shipped units, read it with `journalctl -u hoike-edge` (or `hoike-signer`, `hoike-combined`) and filter on the ` audit: ` marker. In containers, the platform's log collector picks up stdout. On this stream hoike does not rotate, sign, or persist audit records itself — durability and tamper protection are provided by journald permissions, the collector, and the SIEM. With the audit file, hoike chains and can sign the records, and rotation and retention are still yours. Document those controls as part of the deployment; evaluators and STIG reviewers will ask for them.

### PKCS#11 events (0.3.1)

Added in 0.3.1 (not in 0.3.0): three
events from the PKCS#11 provider, all at info:

| `event` | Meaning |
|---------|---------|
| `pkcs11_provider_opened` | A PKCS#11 module and token were opened. Carries `module`, `slot`, `token_label`, `signing_mechanisms`, `session_pool_size`. |
| `pkcs11_key_loaded` | A signing key was located and its on-token self-test signature verified. Carries the token, the key selector, `key_algorithm` and the signature algorithm. |
| `pkcs11_session_recovered` | A lost session or stale key handle was reopened and the operation retried once. |

`hoike check` emits the first two as well, because its token probe opens the
provider and loads the key. See
[Signature Algorithms and Crypto Policy](/deploy/crypto-policy/#pkcs11-keys).

## Coverage and planned additions

The catalog covers the integrity-critical paths (what was loaded, what was signed, what was refused) and, since 0.4.0, login, failed login and logout with the operator's name, and the operator behind an admin-triggered reload, signing pass, rotation, activation or lease release. It does not record:

- the source address of a login;
- configuration reload;
- role-denied requests (`403`);
- TLS handshake failures on the admin listener.

The NIAP audit SFRs (FAU_GEN.1/2) and the Application Security and Development STIG ask for these. Fields will be added, not renamed, so existing parsers keep working.

## Metrics are not audit

The Prometheus endpoint (`metrics_listen`, `--features metrics`) exposes counters and gauges for capacity and freshness monitoring. It is aggregate and unauthenticated by design and should not be used as an audit source.
