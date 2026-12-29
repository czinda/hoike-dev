---
title: Audit Logging
description: hoike emits a structured audit log on a dedicated tracing target
  named audit. Every event is a single structured record at INFO or WARN level
  with an…
slug: 0.3/operate/audit-logging
---

hoike emits a structured audit log on a dedicated `tracing` target named `audit`. Every event is a single structured record at `INFO` or `WARN` level with an `event` field and a small set of typed fields. Some carry a short human-readable message as well; parsers should key on `event` and the fields and ignore the message. The audit target is always compiled in, whatever features the binary was built with.

> **Filter caveat.** Audit events pass through the same `RUST_LOG` filter as everything else. The default filter is `info,tower_http=debug`, which includes them. If you tighten logging (for example `RUST_LOG=warn`), add an explicit directive so audit is never silenced: `RUST_LOG=warn,audit=info`.

## Event catalog

Eleven events, as of 0.3.0.

### Bundle production (signer, combined)

| `event` | Level | Fields | Meaning |
|---------|-------|--------|---------|
| `signer_generation` | info | `ca`, `trigger`, `epoch`, `bundle_id`, `entry_count`; `new_revocations` on urgent passes | A new generation was produced and published. `trigger` is `scheduled`, `on_demand`, `on_demand_all`, or `urgent`. `urgent` marks an off-cycle pass produced shortly after a newly detected revocation (the urgent poll runs every 300 seconds). |
| `signer_generation_failed` | info | `ca` (when known), `trigger`, `error` | Production failed; the previous generation stays in service. On `main`, not yet released, the pass at startup also emits it, with `trigger = "startup"`. |
| `completeness_downgraded` | warn | `ca`, `bound_secs`, `age_secs` | A generation that claimed `authoritative-complete` was produced as `partial` because the timestamp feed's delete view was older than `reconcile_secs`. Also counted in `hoike_completeness_downgrades_total`. |

### Bundle admission and installation (every node)

| `event` | Level | Fields | Meaning |
|---------|-------|--------|---------|
| `bundle_load_failed` | info | `trigger`, `reason`, `error`, `ca` (when known) | A bundle was rejected at load; the previous generation keeps serving. `trigger` is one of `initial_load`, `scheduled_reload`, `admin_reload`, `on_demand_reload`, `on_demand_all_reload`. |
| `bundle_admission` | warn | `trust`, `producer` | A bundle was admitted **without** authenticating its seal, under `storage.allow_unauthenticated_bundles = true`. `trust` is `unauthenticated_demo`. Should never appear outside a local demo. |
| `bundle_install` | info | `ca`, `producer`, `bundle_id`, `epoch`, `signer`, `destination` | `hoike import` authenticated a bundle and is about to install it. `signer` is the SHA-256 fingerprint of the seal signer certificate. |
| `bundle_install_committed` | info | `ca`, `epoch`, `bundle_id` | The installation's state descriptor was committed — the point of no return for that generation. |
| `bundle_install_publication_warning` | info | `ca` | The installation is committed, but writing the convenience copy at the configured bundle path failed. Startup recovers from the committed snapshot; retrying the import repairs the path. |

### Serving and administration

| `event` | Level | Fields | Meaning |
|---------|-------|--------|---------|
| `request_rejected` | info | `reason`, `serial` | An OCSP request was refused. Today the only reason is `unauthorized` (a CertID under no scope this node serves). |
| `routing_collision` | warn | `ca`, `scopes`, `serial` | One CertID matched more than one loaded scope. The responder answered from `ca`, the first by configuration order; `scopes` is how many matched. Also counted in `hoike_routing_collisions_total`. *New in 0.3.0.* |
| `serials_query` | info | `ca`, `kind`, `operator`; `serial` on point lookups | A serials query API request. `kind` is `enumerate`, `point` or `changes`. This is the one event that names the operator. |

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

## Output and forwarding

Audit events go to the same subscriber as operational logs, on stdout in the default `tracing` text format:

```text
2026-12-17T03:09:56.799134Z  INFO audit: authenticated bundle installation starting event="bundle_install" ca="demo-ca" producer=hoike-cli bundle_id=01a281f0-ccb1-775e-9c1b-46417d670ce0 epoch=1 signer=2cfea351262015a2f46c7cd27b07ef92a6d0024f854004945cd7554766ebec21 destination=/var/lib/hoike/bundles/demo-ca.ahu
2026-12-17T03:09:56.800650Z  INFO audit: authenticated bundle installation committed event="bundle_install_committed" ca="demo-ca" epoch=1 bundle_id=01a281f0-ccb1-775e-9c1b-46417d670ce0
```

After the `audit:` target marker comes an optional message, then `key=value` pairs. String values are quoted; numbers, identifiers and paths may be bare. A JSON formatter and a journald sink are planned; until then, collectors should key on the literal `audit:` marker and parse the `key=value` pairs, accepting both quoted and bare values.

Under systemd, stdout lands in journald; with the shipped units, read it with `journalctl -u hoike-edge` (or `hoike-signer`, `hoike-combined`) and filter on the `audit:` marker. In containers, the platform's log collector picks up stdout. hoike does not rotate, sign, or persist audit records itself — durability and tamper protection are provided by journald permissions, the collector, and the SIEM. Document those controls as part of the deployment; evaluators and STIG reviewers will ask for them.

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
[Signature Algorithms and Crypto Policy](/0.3/deploy/crypto-policy/#pkcs11-keys).

## Coverage and planned additions

The current catalog covers the integrity-critical paths (what was loaded, what was signed, what was refused). It does not yet record:

* login success, failure, and logout with operator name and source address;
* the operator behind an admin-triggered reload, sign, or rotate (only `serials_query` names its operator today);
* configuration reload;
* role-denied requests (`403`);
* TLS handshake failures on the admin listener.

These are required by the NIAP audit SFRs (FAU_GEN.1/2) and the Application Security and Development STIG and are scheduled for the next release. Fields will be added, not renamed, so existing parsers keep working.

## Metrics are not audit

The Prometheus endpoint (`metrics_listen`, `--features metrics`) exposes counters and gauges for capacity and freshness monitoring. It is aggregate and unauthenticated by design and should not be used as an audit source.
