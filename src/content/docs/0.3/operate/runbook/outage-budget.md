---
title: The signer outage budget
description: If you remember one thing, remember this. A hoike edge serves
  pre-signed responses. It keeps answering correctly while those responses are
  still inside…
slug: 0.3/operate/runbook/outage-budget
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
node *started* in that state exits ([Operational sharp edges](/0.3/operate/runbook/sharp-edges/)).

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

***
