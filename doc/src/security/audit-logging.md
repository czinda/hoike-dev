# Audit Logging

hoike emits a structured audit log on a dedicated `tracing` target named `audit`. Every event is a single structured record with an `event` field and a small set of typed fields; key on `event`, not on the accompanying message text. Most events are logged at `INFO`; the ones that signal something an operator should look at (`routing_collision`, `completeness_downgraded`, `pkcs11_session_recovered`, an unauthenticated demo `bundle_admission`) are logged at `WARN`. The `audit` target is always compiled in, whatever feature flags the binary was built with.

> **Filter caveat.** Audit events pass through the same `RUST_LOG` filter as everything else. The default filter is `info,tower_http=debug`, which includes them. If you tighten logging (for example `RUST_LOG=warn`), add an explicit directive so audit is never silenced: `RUST_LOG=warn,audit=info`.

## Event catalog

| `event` | Emitted by | Fields | Meaning |
|---------|-----------|--------|---------|
| `request_rejected` | edge, OCSP handler | `reason`, `serial` | An OCSP request was refused. Today the only reason is `unauthorized` (request for a CertID under a scope the node is not authorized to serve). |
| `bundle_load_failed` | edge, signer, CLI | `trigger`, `reason`, `ca` (when known) | A bundle was rejected at load. `trigger` is one of `initial_load`, `scheduled_reload`, `admin_reload`, `on_demand_reload`, `on_demand_all_reload`. |
| `signer_generation` | signer | `ca`, `trigger`, `epoch`, `bundle_id`, `entry_count` (`new_revocations` on `urgent`) | A new generation was produced and published. `trigger` is `scheduled`, `on_demand`, `on_demand_all`, or `urgent`. `urgent` marks an off-cycle urgent-revocation pass — a bundle produced shortly after a newly detected revocation (the urgent poll runs every 300 seconds) — as opposed to a scheduled batch pass. `bundle_id` (since 0.3.0) is the generation's UUIDv7 identity. |
| `signer_generation_failed` | signer | `ca` (when known), `trigger`, `error` | Production failed; the previous generation stays in service. Includes `[crypto]` policy refusals, a key type that does not match `sig_alg`, and a `responder_cert` that does not certify the signing key. |
| `completeness_downgraded` | signer (`WARN`) | `ca`, `bound_secs`, `age_secs` | A generation that would have claimed `authoritative-complete` was downgraded to `partial` because the timestamp feed's delete view was older than its `reconcile_secs` bound. Also counted in `hoike_completeness_downgrades_total`. |
| `bundle_admission` | any node (`WARN`) | `trust`, `producer` | A bundle was admitted with `trust = "unauthenticated_demo"` — structure-only demo admission under `allow_unauthenticated_bundles`. Should never appear in production. |
| `bundle_install` | `hoike import` | `ca`, `producer`, `bundle_id`, `epoch`, `signer`, `destination` | An authenticated installation is starting; `signer` is the SHA-256 fingerprint of the seal signer certificate. |
| `bundle_install_committed` | `hoike import` | `ca`, `epoch`, `bundle_id` | The installation committed: the state descriptor names the new generation. |
| `bundle_install_publication_warning` | `hoike import` | `ca` | The installation committed, but publishing the convenience bundle path failed; retrying the identical import repairs it. |
| `routing_collision` | edge, OCSP handler (`WARN`) | `scopes`, `serial`, `ca` | More than one configured scope holds an entry for the requested serial under the same issuer hashes; the response came from `ca`, the first by configuration order. Also counted in `hoike_routing_collisions_total{ca}` and `hoike_routing_collision_scopes{ca}`. See [Multi-CA Routing](../operator/multi-ca.md#routing-collisions). |
| `serials_query` | signer, admin API | `ca`, `kind`, `operator` (`serial` on point lookups) | A [serials query route](admin-api.md#serials-query-routes) was called. `kind` is `enumerate`, `point`, or `changes`. Logged after the parameter-length bounds are checked, so an over-long parameter never reaches the log. |
| `pkcs11_provider_opened` | signer | `module`, `slot`, `token_label`, `signing_mechanisms`, `session_pool_size` | A PKCS#11 module was loaded and the PIN proven. |
| `pkcs11_key_loaded` | signer | `token`, `key`, `key_algorithm`, `signature_algorithm`, `mechanism` | A token key was located and passed the public-key self-test. |
| `pkcs11_session_recovered` | signer (`WARN`) | `token`, `key`, `error` | A lost PKCS#11 session or stale key handle was discarded and the signature retried once on a fresh session. Repeated occurrences point at the token or its network path. |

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

### Correlating by `bundle_id`

Since 0.3.0 a generation can be followed end to end by its `bundle_id`: the signer's `signer_generation` event, an enclave's `bundle_install` / `bundle_install_committed` events, `GET /api/admin/bundles` on each edge, and `ahu inspect` on the file all report the same value. It is more precise than the epoch, which only orders generations within one scope.

## Output and forwarding

Audit events go to the same subscriber as operational logs, on stdout in the default `tracing` text format:

```
2026-09-17T14:02:11.318Z  INFO audit: event="bundle_load_failed" trigger="scheduled_reload" reason="rollback" ca="enterprise-ca"
```

Fields are `key="value"` pairs after the `audit:` target marker. A JSON formatter and a journald sink are planned; until then, collectors should key on the literal `audit:` marker and parse the `key="value"` pairs.

Under systemd, stdout lands in journald; filter with `journalctl -u hoike -o json | jq 'select(.target=="audit")'`. In containers, the platform's log collector picks up stdout. hoike does not rotate, sign, or persist audit records itself — durability and tamper protection are provided by journald permissions, the collector, and the SIEM. Document those controls as part of the deployment; evaluators and STIG reviewers will ask for them.

## Coverage and planned additions

The current catalog covers the integrity-critical paths (what was loaded, what was signed, what was refused). It does not yet record:

- login success, failure, and logout with operator name and source address;
- the operator behind an admin-triggered reload, sign, or rotate (only `serials_query` carries the operator name today);
- configuration reload;
- role-denied requests (`403`);
- TLS handshake failures on the admin listener.

These are required by the NIAP audit SFRs (FAU_GEN.1/2) and the Application Security and Development STIG and are scheduled for a later release. Fields will be added, not renamed, so existing parsers keep working.

## Metrics are not audit

The Prometheus endpoint (`metrics_listen`, `--features metrics`) exposes counters and gauges for capacity and freshness monitoring. It is aggregate and unauthenticated by design and should not be used as an audit source.
