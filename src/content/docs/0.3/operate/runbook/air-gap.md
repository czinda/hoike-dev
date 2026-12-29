---
title: Air-gapped operation
description: "Exercised end to end by scripts/enclave-smoke.sh, which runs in CI
  on both pipelines. The flow:"
slug: 0.3/operate/runbook/air-gap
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
refused with `reason="rollback"`. That is the mechanism working; see [Failure triage by load-failure reason](/0.3/operate/runbook/failure-triage/#failure-triage-by-load-failure-reason).

An enclave configuration has no admin listener, no metrics listener, no
revocation source, no `forward_to` and no gossip. If you need any of those,
you are not running an enclave.

***
