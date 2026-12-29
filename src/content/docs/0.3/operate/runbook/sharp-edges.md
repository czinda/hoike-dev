---
title: Operational sharp edges
description: "Collected from the sections above, for the person reading this at 3 a.m.:"
slug: 0.3/operate/runbook/sharp-edges
---

Collected from the sections above, for the person reading this at 3 a.m.:

* `bundle_dir/<label>.ahu` is the only filename the server looks for. Dated
  filenames are not picked up.
* State is never created implicitly. `hoike init-state`, once, deliberately.
* `hoike check` exits 1 until a generation exists — not a liveness probe on a
  cold volume.
* No `good_serials` config key exists; only `--good-serials` on the CLI. A
  CRL-only signer answers `unauthorized` for good certificates.
* A revoked serial that the good-serial list repeats with different
  zero-padding produces a duplicate entry key that only fails at load, not at
  signing. Fixed on `main`, not yet released.
* `issuer_name_hash` and `issuer_key_hash` under `[[ca]]` do nothing in
  0.3.2 and earlier, and are refused on `main`, not yet released. Delete
  them. Routing comes from the admitted manifest; restriction is
  `[[storage.seal_authorizations]]`.
* On 0.3.2 and earlier a CA configured `authoritative-complete` keeps
  answering `unknown` to nonce requests from a downgraded or expired
  generation. Fixed on `main`, not yet released ([Steady state](/0.3/operate/runbook/steady-state/#steady-state)).
* On a forwarding node, 0.3.2 and earlier count a `tryLater` or
  `internalError` they generated themselves as `status="forwarded"`. Fixed
  on `main`, not yet released.
* `server.mode` is not validated in 0.3.2 and earlier: a typo of `signer` or
  `combined` runs as a node that never signs. Read the `Mode:` line of
  `hoike check`. Fixed on `main`, not yet released, where a mistyped mode
  refuses to start.
* With a CRL source, a response's validity counts from the CRL's `thisUpdate`,
  not from when hoike signed it. Re-signing does not extend it; a newer CRL
  does. `validity_secs` must exceed the CA's CRL publication interval ([The signer outage budget](/0.3/operate/runbook/outage-budget/)).
* A signer or combined node whose initial signing pass fails **exits** — it
  does not fall back to serving the bundle already on disk. A CRL older than
  `validity_secs` and a `[crypto]` policy the key violates both do this. A
  failed pass on a node that is already running is only logged
  (`signer_generation_failed`), and it keeps serving. On `main`, not yet
  released, a combined node no longer exits on a failed first pass; a signer
  still does.
* `hoike check` does not load file signing keys (0.3.1): a `[crypto]` policy
  violation or a key that does not match `sig_alg` passes the check and then
  refuses to start ([Key and certificate rotation](/0.3/operate/runbook/rotation/)). PKCS#11 keys are probed and do fail the check.
  Fixed on `main`, not yet released.
* `[crypto]` policy is signer-side. It does not filter what an edge admits or
  serves.
* `certid_compat = "sha256"` answers `unauthorized` to SHA-1 CertID requests,
  which is what `openssl ocsp` sends by default.
* `.writer.lock` must never be deleted, and bounds writers on one host only.
  Never share a state directory between hosts.
* `state.json` and `generations/` are one backup unit, restored to the same
  absolute path.
* There is no rollback override. Roll forward.
* Add a new seal pin to every edge before the signer starts using it.
* The edge poll re-verifies the entire bundle every 15 s; at large bundle sizes
  that is measurable CPU.
* Gossip carries no serving dependency: a gossip alert is informational.
  Pull-on-announce is not implemented.
* The container image runs as uid 65532. Mounted state volumes must be
  writable by it; the bundle volume may stay read-only.

***
