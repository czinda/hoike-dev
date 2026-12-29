---
title: "The signer outage budget"
description: "If you remember one thing, remember this. A hoike edge serves pre-signed responses. It keeps answering correctly while those responses are still inside…"
---

If you remember one thing, remember this. A hoike edge serves pre-signed
responses. It keeps answering correctly while those responses are still inside
their validity window, whether or not the signer is alive. So:

```
signer outage budget  =  validity_secs  −  batch_interval
```

With the defaults (`validity_secs = 86400`, `batch_interval = 3600`) the budget
is **82 800 seconds — 23 hours**. That is how long the signer, the CA database,
the directory server and the operator can all be unavailable before relying
parties start seeing expired responses.

**That formula assumes the window starts when hoike signs, which is true for a
directory source and not for a CRL source.** A response's `thisUpdate` is the
source's own snapshot time, and `nextUpdate` is counted from it:

| Source | `thisUpdate` is | What refills the budget |
|---|---|---|
| Directory (`dogtag-sync`) | The moment the signer read the mirror — effectively the generation time. | Every signing pass. The formula above applies. |
| CRL | The CRL's own `thisUpdate`. | **A newer CRL from the CA.** Re-signing an unchanged CRL every `batch_interval` advances the epoch and `producedAt` but produces the same `thisUpdate` and the same `nextUpdate`. |

So for a CRL source the budget at any instant is:

```
signer outage budget  =  validity_secs  −  (age of the newest CRL the signer has read)
```

and the number to design around is the CA's CRL publication interval, not
`batch_interval`. `validity_secs` has to be comfortably longer than that
interval. A CA that publishes a CRL every 24 hours, signed with the default
`validity_secs = 86400`, leaves responses expiring at about the moment the
next CRL arrives — a budget of zero. Once the newest CRL is older than
`validity_secs`, the signer refuses to produce at all (`generated response
would already be expired`); a running node logs `signer_generation_failed`
and keeps serving what it has until that expires, and a signer or combined
node *started* in that state exits ([Operational sharp edges](/operate/runbook/sharp-edges/)).

A CRL source configured by `url` adds nothing to this arithmetic and removes
one failure: the signer fetches the CRL itself and keeps the last one it
accepted, so the CRL host being down costs nothing until that CRL's
`nextUpdate`. The budget is still set by the age of the newest CRL the signer
holds — watch `hoike_crl_next_update_seconds` and the `HoikeCrlExpiringSoon`
alert.

The `url` may be an `ldap://` or `ldaps://` URL when the CA publishes its CRL
to a directory (build with `dogtag-sync`; the README gives the settings). The
same holds: the directory being down costs nothing until the cached CRL's
`nextUpdate`. Three things are particular to a directory:

- Give the signer a read-only bind, or none. The password is read from the
  environment variable named by `ldap_bind_password_env` at each fetch; put it
  in the unit's `EnvironmentFile`, mode 0600, next to the other secrets. A bind
  is refused over cleartext `ldap://`.
- Pin the directory's CA with `ca_cert`. Without it the platform's trust
  store decides, which a private directory CA is usually not in.
- `hoike check` prints the directory, the entry, the transport and whether
  the password variable is set; `hoike check --online` binds, reads and
  verifies the CRL and writes nothing. An entry the bind may not read looks
  the same as one that is not there: the error says so.

Three further corrections apply in practice:

| Factor | Effect |
|---|---|
| `jitter_secs` (default 7200) | A per-certificate offset (deterministic, from a hash of the serial), *added* to `nextUpdate` so a fleet does not expire in lockstep. It only ever extends the window, so the budget above is the floor, not the average — unless the source's `nextUpdate` (next row) cuts it off. Confirm with `ahu inspect`: `next_update_max − next_update_min` is `jitter_secs`, or less when capped. |
| The source's own `nextUpdate` | No response outlives the source it came from. A CRL issued with a 6-hour `nextUpdate` caps your budget at 6 hours regardless of `validity_secs`. A directory snapshot is treated as good for 24 hours from the moment it was read, so with a `dogtag-sync` source `validity_secs` above 86400 has no effect, and at the default 86400 the jitter is capped away: every response in a generation carries the same `nextUpdate`. Lower `validity_secs` if you want the spread. |
| `max_age_fraction` (default 0.5) | Downstream HTTP caches are told to hold a response for half its validity. It does not change the budget, but it does mean a client may serve a cached response for up to that long after you publish a correction. |

Widening the budget means raising `validity_secs`, which lengthens the window
during which a freshly revoked certificate can still be answered `good` by a
response that was signed before the revocation. `urgent_revocation = true`
(the default) is the mitigation: the signer produces an off-cycle bundle as
soon as it sees a new revocation rather than waiting for the next
`batch_interval`. Pick `validity_secs` for your outage tolerance and rely on
urgent production for revocation latency; do not try to make `validity_secs`
small enough to serve as a revocation deadline.

Write the computed budget for your deployment into your own runbook and alert
on `hoike_bundle_next_update_seconds` crossing a fraction of it
(`HoikeBundleExpiringSoon` ships with a 4-hour threshold — retune it).

## Recovery objectives

Two numbers per failure. **RTO** here is how long you have before relying
parties see expired responses, not how long a repair takes: that part is
yours. **RPO** is how stale the revocation data being served can get, since
hoike holds no data of its own that can be lost — the source of record is
the CA.

`B` below is the signer outage budget above (23 hours at the defaults).

| Failure | Service to relying parties | RTO (time to act) | RPO (staleness of what is served) |
|---|---|---|---|
| One edge of several | Unaffected, if the load balancer uses `/readyz` ([Monitoring](/operate/runbook/steady-state/#monitoring)). | None for the service. | None: the other edges serve the current generation. |
| Every edge | Down. | Zero. An edge restarts from its bundle file and state directory; restore those per [Backup and restore](/operate/runbook/backup-and-restore/), or start a fresh edge and `hoike import` the current bundle. | None once an edge is back with the current bundle. |
| Signer, no standby | Edges keep answering from the last generation. | `B`, counted from the last generation. | Grows from zero: every revocation since the last generation is unserved until a signer returns. |
| Signer, standby without lease | As above until you activate the standby ([Steady state](/operate/runbook/steady-state/#steady-state), "Signer failover"). | `B`, and the failover is manual. | As above, until activation. |
| Signer, with `[signer.lease]` | As above until the standby takes the lease. | `B`; the takeover needs no operator and happens after the lease's `ttl_secs` (default 60). | About `ttl_secs` plus one signing pass. |
| Revocation source (CA database, directory, CRL host) | Edges keep answering from the generations they hold. | At most `B`. For a CRL source, the newest CRL's `nextUpdate` if that is sooner (see the table above). | Grows from zero for as long as the source is unreachable. |
| Lease database | A signer that cannot renew stops signing; edges keep answering. | `B`. | Grows from zero until the database returns or you run a signer without the lease. |
| State directory of a signer | The signer cannot start without it. | `B`. Restore the paired backup ([Backup and restore](/operate/runbook/backup-and-restore/)), or bring the node level with `hoike import` of the last published bundle. | None from the restore itself; the outage counts as a signer outage. |

Three things these numbers rest on:

- **Staleness is bounded by `B`, not by the outage.** After `B` the edges are
  not serving stale answers, they are serving expired ones, and `/readyz`
  takes them out.
- **With the signer up, the RPO is one pass.** A revocation reaches the next
  generation within `batch_interval`, or at once with `urgent_revocation`
  on, plus the time to distribute it. `hoike_revocation_propagation_seconds`
  ([Monitoring](/operate/runbook/steady-state/#monitoring)) is the measured figure.
- **None of these has been measured on a production fleet.** They are
  derived from the settings. Rehearse the ones you depend on.
