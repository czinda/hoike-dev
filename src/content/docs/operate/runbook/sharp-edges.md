---
title: "Operational sharp edges"
description: "Collected from the sections above, for the person reading this at 3 a.m.:"
---

Collected from the sections above, for the person reading this at 3 a.m.:

- `bundle_dir/<label>.ahu` is the only filename the server looks for. Dated
  filenames are not picked up.
- State is never created implicitly. `hoike init-state`, once, deliberately.
- `hoike check` exits 1 until a generation exists — not a liveness probe on a
  cold volume.
- No `good_serials` config key exists; only `--good-serials` on the CLI. A
  CRL-only signer answers `unauthorized` for good certificates.
- An unreadable line in `--good-serials` stops `hoike sign`; it is not skipped.
  A serial that is also revoked is signed as revoked, however it is padded.
- `issuer_name_hash` / `issuer_key_hash` under `[[ca]]` are refused. Routing
  comes from the admitted manifest; restriction is
  `[[storage.seal_authorizations]]`.
- A scope is authoritative only while the generation being served says so and
  is inside its window. A downgraded generation gets `unauthorized` on a miss;
  an expired or not-yet-valid one gets `tryLater` for a nonce request ([Steady state](/operate/runbook/steady-state/#steady-state)).
- `server.mode` is `edge`, `signer` or `combined`, exact lowercase. Anything
  else, `Signer` included, is refused by `hoike check` and `hoike serve`.
  Releases through 0.3.2 ran a mistyped mode as a node that never signed.
- With a CRL source, a response's validity counts from the CRL's `thisUpdate`,
  not from when hoike signed it. Re-signing does not extend it; a newer CRL
  does. `validity_secs` must exceed the CA's CRL publication interval ([The signer outage budget](/operate/runbook/outage-budget/)).
- A **signer** whose initial signing pass fails exits. A **combined** node
  reports the failure and serves the generation already on disk, until that
  generation's window closes ([Key and certificate rotation](/operate/runbook/rotation/)). A CRL older than `validity_secs` does
  this. A failed pass on a node that is already running is logged
  (`signer_generation_failed`) and counted, and it keeps serving.
- Signing material the node cannot use — a `[crypto]` policy the key violates,
  a key that does not match `sig_alg`, an unreadable key file — stops a signer
  and a combined node at startup. `hoike check` loads the same material and
  fails first ([Key and certificate rotation](/operate/runbook/rotation/)). It does not read the revocation source.
- `key_rotation.check_interval_hours` is a timer only for a CA with a
  `[ca.X.key_rotation]` block; `0` is refused.
- `[crypto]` policy is signer-side. It does not filter what an edge admits or
  serves.
- `certid_compat = "sha256"` answers `unauthorized` to SHA-1 CertID requests,
  which is what OpenSSL, NSS, Go and Java send by default
  ([`docs/interop-matrix.md`](https://github.com/czinda/hoike/blob/v0.4.0/docs/interop-matrix.md)).
- `rsa-pss-*` responses are not verifiable by Go's `x/crypto/ocsp` or Python
  `cryptography`. Use `rsa-pkcs1-sha256` or ECDSA where those clients exist.
- `.writer.lock` must never be deleted, and bounds writers on one host only.
  Never share a state directory between hosts.
- `state.json` and `generations/` are one backup unit, restored to the same
  absolute path.
- There is no rollback override. Roll forward.
- Add a new seal pin to every edge before the signer starts using it — and
  upgrade every edge before sealing with ML-DSA or RSA.
- The edge poll re-verifies the entire bundle every 15 s; at large bundle sizes
  that is measurable CPU.
- Gossip carries no serving dependency: a node cut off from the mesh keeps
  serving what it holds. With pull-on-announce on, it also stops receiving
  new generations until it rejoins — the expiry alerts still cover that.
- Pull-on-announce never delivers a node's first bundle, and a pulling node
  wants a writable `bundle_dir` ([Steady state](/operate/runbook/steady-state/#steady-state)).
- The container image runs as uid 65532. Mounted state volumes must be
  writable by it; the bundle volume may stay read-only.
