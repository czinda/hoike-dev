---
title: "Air-gapped operation"
description: "Exercised end to end by scripts/enclave-smoke.sh, which runs in CI on both pipelines. The flow:"
---

Exercised end to end by `scripts/enclave-smoke.sh`, which runs in CI on both
pipelines. The flow:

1. The signer side produces a sealed bundle. It never talks to the edge.
2. Exactly two files cross the gap: the `.ahu` bundle and the seal signer
   certificate the edge pins it against. No keys, no DSN, no network.
3. The edge installs it offline with the server stopped:

   ```bash
   hoike import --bundle /media/transfer/demo-ca.ahu --ca demo-ca \
     --config /etc/hoike/hoike.toml
   ```

   `import` holds the writer lock, so it fails cleanly if `serve` is running
   and tells you to stop it. Success prints that the CMS seal authenticated
   against the configured trust policy and commits the snapshot.
4. `hoike check` on the enclave edge reports `Seal: authenticated` and, for the
   trusted-channel section, `None configured — the OCSP data plane on
   server.listen is the only channel, and it is plaintext by design (responses
   carry their own signatures and CMS seal)`. That is the expected posture for
   an enclave, not a finding.

Replaying an older bundle across the gap — the classic sneakernet failure — is
refused with `reason="rollback"`. That is the mechanism working; see [Failure triage by load-failure reason](/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason).

**Carrying only what changed.** After the first bundle, a later generation
can cross as a delta. The same script exercises this with a second signing
host and a second edge.

1. Run the signer as a configuration, one pass at a time, with
   `incremental_signing = true` on the CA and the same signing key from pass
   to pass:

   ```bash
   hoike sign --config /etc/hoike/signer.toml --ca demo-ca \
     --delta-out /media/transfer/demo-ca.delta.ahu
   ```

   The pass signs what changed and its share of renewals, keeps the rest,
   installs the generation as `hoike import` would and writes the delta from
   the generation the node held before. The signer's configuration must pin
   its own seal certificate, since it admits what it signs; a generation it
   refuses is a failed pass, and nothing of it is in the bundle directory.
   The pass replaces the `--delta-out` file — it will not start if the file
   there is anything but a delta — so after a pass the file is that pass's
   delta or is not there. The first pass has nothing to build on and says
   so: carry `bundle_dir/<label>.ahu` that once. With `[audit]` each pass is
   in the signer's audit file ([Monitoring](/operate/runbook/steady-state/#monitoring), "The audit file"). A key on a token takes
   its PIN from `pin_env`, as on a running signer: the pass does not prompt.
2. Carry the delta. It holds no key and needs none to build: `ahu delta OLD
   NEW -o FILE` makes the same file from two bundles, on any host that has
   both.
3. On the edge, with the server stopped, `hoike import --bundle
   /media/transfer/demo-ca.delta.ahu --ca demo-ca --config …`. The edge
   rebuilds the signer's bundle byte for byte and admits it under its own
   seal. The delta is not trusted and not served.

A delta applies to exactly one generation. If the edge holds another — it
missed a transfer, or was restored — the import fails, says so, and changes
nothing: carry the full bundle. Applied twice, the second import is a no-op.
Keep each full bundle on the signer side until the next has crossed.

The delta is small only when the pass kept most responses, and the pass says
how many it kept. A response is kept while it still states what the source
states and has at least half of a new response's validity ahead of it. So
every response is signed again once in half its validity, and over that time
the deltas add up to about one bundle however the passes are spaced. For a
signer run by hand that means:

- `validity_secs` well over twice the longest gap you will leave between
  passes: the longer it is against the gap, the smaller each delta. With a
  CRL source it is counted from the CRL's `thisUpdate`, so the CRL's age when
  you sign comes off it, and the CRL's `nextUpdate` has to be as far out: a
  response does not outlive the CRL it was signed from. The default, a day
  of validity, keeps nothing across passes more than half a day apart.
- `batch_interval` set to the gap you usually leave. It sizes each pass's
  share of renewals — certificates × `batch_interval` ÷ half the validity —
  and that share is in every delta, whether or not anything was revoked.
  Left at an hour with passes a day apart, the deltas are small until the
  responses of one pass come due together, and that delta is most of the
  bundle.

A pass that reports `0 kept` signed the whole CA: its delta is larger than
the bundle, the pass says so, and the bundle is what to carry. Besides a gap
that was too long, that happens when the signing key, responder certificate
or algorithm changed, when less than two batch intervals of validity are left
to sign for, and when the source gives the certificates another status or
revocation time than before.

An enclave configuration has no admin listener, no metrics listener, no
revocation source, no `forward_to` and no gossip. If you need any of those,
you are not running an enclave.
