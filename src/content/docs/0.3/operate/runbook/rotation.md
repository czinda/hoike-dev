---
title: Key and certificate rotation
description: The OCSP signing key and the seal key have different lifetimes and
  must be distinct keys — hoike enforces this and refuses a half-configured seal
  pair.
slug: 0.3/operate/runbook/rotation
---

The OCSP signing key and the seal key have different lifetimes and must be
distinct keys — hoike enforces this and refuses a half-configured seal pair.

**Monitoring.** When `responder_cert` is configured, the signer checks its
validity once before startup and again before every generation pass — so the
effective cadence is `batch_interval`, not a separate timer. It warns
`renew_before_days` (default 7, and applied even with no `[ca.X.key_rotation]`
block) before expiry, and if `[ca.X.key_rotation].rotation_command` is set it
is executed through `sh -c` exactly as written — hoike appends no arguments,
so put the CA label and paths in the command string — and then the
certificate is re-read. hoike **monitors and invokes**; it does not itself
obtain a new certificate. What your command does is your integration.

One caveat: `check_interval_hours` is accepted by the configuration parser but
is not consumed by anything in 0.3.2 and earlier. Setting it changes no
behaviour there; treat the check cadence as `batch_interval`. It is fixed on
`main`, not yet released: a CA with a `[ca.X.key_rotation]` block is checked
on that interval between passes ([Key Rotation](/0.3/operate/key-rotation/)).

Rotation is also reachable on demand: `POST /api/admin/rotate/{label}`, and
`GET /api/admin/rotation` reports the current posture.

**Rotating the OCSP signing key.** Install the new key and the new responder
certificate, then produce a generation. Responses in previously published
bundles remain valid until their `nextUpdate` — they were signed by the old
key, and relying parties validate them against the responder certificate
embedded in the response (RFC 9919 §3.2.2 delegated signing), not against
whatever key you have now. Keep the old responder certificate's validity
overlapping the outage budget ([The signer outage budget](/0.3/operate/runbook/outage-budget/)) so nothing in flight breaks.

**Rotating the seal key.** The seal authenticates bundles to your own edges,
not to relying parties. Add the new seal certificate to each edge's
`seal_signer_pins` **before** the signer starts using the new key, confirm with
`hoike check` on each edge that both pins load, then switch the signer. Remove
the old pin only after no edge is serving a bundle sealed with it. Reversing
that order fails admission on every edge at once with `reason="bundle"`.
Moving the seal to a different algorithm is the same rotation with one more
precondition; see
[Changing the seal key or algorithm](#changing-the-seal-key-or-algorithm).

**Expired responder certificate.** After the renewal check, the signer
re-reads the certificate and refuses to proceed if it is outside its validity
window — `responder certificate is not currently valid after renewal check` —
rather than emitting responses nobody will trust. The symptom is a signer that
logs `OCSP signing certificate has EXPIRED` and then fails each pass, an epoch
that stops advancing (`HoikeEpochNotAdvancing`), and the budget from [The signer outage budget](/0.3/operate/runbook/outage-budget/)
draining. This guard applies only where `responder_cert` is configured.

## Changing the seal key or algorithm

> **Since 0.3.2.** In 0.3.1 and earlier the
> seal key is ECDSA P-256 and this section does not apply.

The seal key may be ECDSA P-256, ML-DSA-44/65/87 or RSA
([CMS Seals](/0.3/evaluate/cms-seals/#supported-seal-algorithms)). Moving
between them — P-256 to ML-DSA-87 for a post-quantum mandate, P-256 to RSA
for a classical-only one — is a seal-key rotation. Nothing about it reaches a
relying party: they never see the seal. What it can do is stop every edge
admitting bundles at once, so the order matters.

0. **Upgrade every edge first.** An edge on 0.3.1 or earlier verifies P-256
   seals only. It refuses an ML-DSA or RSA seal with `seal verification
   failed` (`reason="bundle"`), keeps serving the generation it has, and runs
   down the outage budget from [The signer outage budget](/0.3/operate/runbook/outage-budget/). Confirm the version on every edge before
   going further; there is no setting that makes an old edge accept a new
   algorithm.
1. **Provision the new seal key and certificate** on the signer, without
   configuring them yet. `openssl genpkey -algorithm ML-DSA-87` (OpenSSL 3.5
   or later) or `-algorithm RSA -pkeyopt rsa_keygen_bits:3072` both write a
   file hoike loads. The certificate needs the `digitalSignature` key usage;
   with `seal_trust_anchors` it must be issued directly by a configured
   anchor. The anchor may be of a different algorithm than the signer, so
   the existing seal CA can issue it.
2. **Make every edge trust both signers.** With pins: add the new
   certificate to `seal_signer_pins` beside the old one and restart each
   edge; `hoike check` on the edge must still report `Seal: authenticated`
   for the bundle it is serving. With anchors and a signer issued by the same
   CA, there is nothing to change on the edges. If you use
   `seal_authorizations`, add an entry for the new signer's certificate
   fingerprint for each producer/CA scope — an authorization names a
   certificate, and the new one is a different certificate.
3. **Switch the signer.** Set `seal_key`, `seal_cert` (and `seal_alg` for an
   RSA key that should not use the `rsa-pss-sha256` default), then run
   `hoike check`. It loads the key, makes a seal, verifies it against the
   certificate, applies `[crypto] policy`, and prints the algorithm. Restart
   the signer. The next generation is sealed with the new key at the next
   epoch and chains to the previous one; the algorithm of an earlier
   generation's seal plays no part in the rollback or fork checks.
4. **Confirm on every edge** that the new generation was admitted:
   `hoike check` prints `Seal: authenticated (ml-dsa-87, signer SHA-256: …)`,
   and `hoike_bundle_epoch` advanced.
5. **Remove the old pin** (and the old authorization) once every edge is
   serving a generation sealed with the new key. Not before: an edge that
   restarts while its committed generation is still the old seal, with only
   the new pin configured, fails to load it. After the old pin is gone the
   old key can no longer install anything on that edge, and a replay of an
   old-seal generation is refused as a rollback regardless of trust.

To go back, run the same sequence in the other direction; while both pins
are in place either signer's next generation is admitted.

**Policy.** `[crypto] policy` on the signer governs the seal key and refuses
a non-conforming one before anything is signed: `cnsa-2.0` needs an
ML-DSA-87 seal, `pqc-only` any ML-DSA seal, `cnsa-1.0` an RSA seal of at
least 3072 bits with `seal_alg = "rsa-pss-sha384"` (or `rsa-pkcs1-sha384`),
`high-assurance` RSA-4096 with SHA-384/512 or ML-DSA. A signer that ran one
of those profiles with a P-256 seal on 0.3.1 stops signing after the upgrade
until its seal is migrated — do steps 0 to 2 on the old version, then upgrade
the signer and switch the seal in one restart. The policy remains a
signer-side control: an edge verifies whatever seal algorithm its trusted
signer used.

**Sizes.** An ML-DSA-87 seal with its certificate is about 12 KB against
about 0.6 KB for P-256 and 1.7 KB for RSA-3072 — once per bundle, not per
response, so it does not matter to bundle size. Verification cost on the
edge is one signature per load in every case.

## Signature algorithm and cryptographic policy (0.3.1)

These settings arrive in 0.3.1; the 0.3.0 artifacts do not have them.
[Signature Algorithms and Crypto Policy](/0.3/deploy/crypto-policy/) is the reference
for which `sig_alg` values, key types and policy profiles exist. This is what
changing them does to a running deployment.

**Where each setting acts.** `sig_alg` (per CA) selects the OCSP response
signature, and the signing key's type must match it exactly. `[crypto] policy`
is a **signer-side** control: it is checked on every signing pass and when a
live-nonce key is loaded. It is not applied to bundles a node admits or
serves, to CMS seals, or to CRL verification. Setting a strict policy on an
edge changes nothing — an edge with `policy = "cnsa-2.0"` goes on serving an
ECDSA bundle. Set it on signer and combined nodes.

**Changing a CA's algorithm.** This is a signing-key rotation with one more
line of configuration: install the new key and the responder certificate that
certifies it, set `sig_alg`, restart the signer. The next generation is
produced at the next epoch with the new algorithm and is admitted like any
other; responses already published stay valid until their `nextUpdate`.
hoike cannot tell you whether your relying parties verify the new algorithm.
Confirm with the clients you actually run before switching a production CA,
and read the signature algorithm off a served response afterwards:

```bash
openssl ocsp -issuer ca.pem -cert leaf.pem -url http://127.0.0.1:2560 -resp_text | grep 'Signature Algorithm'
```

The demo key signs ECDSA P-256 and ML-DSA only; every other algorithm needs a
file or PKCS#11 key.

**Tightening the policy.** A policy the CA's current key or algorithm violates
stops that node signing — and, at startup, stops it altogether:

```
Initial signer pass failed: CA 'internal-ca': sig_alg ecdsa-p384: cryptographic policy 'cnsa-2.0' forbids sha384 in ecdsa-with-sha384 signatures
```

The process exits 1. A combined node therefore stops *serving* as well, even
though the bundle on disk is still valid. So move the key and algorithm first,
confirm a generation under the new algorithm, and tighten the policy last.

What `hoike check` tells you beforehand depends on the key backend:

| Key | `hoike check` on a policy violation |
|---|---|
| PKCS#11 | Reports it and exits 1 — the token probe applies the policy. |
| File | **Exits 0 and says nothing.** The violation appears only when the node starts. |
| Any, unknown profile name | Fails, naming the valid profiles. |

`hoike check` does not load a file signing key at all, so the same holds for
a key whose type does not match `sig_alg` (`key/algorithm mismatch: key is
ec-p384 but sig_alg is ecdsa-p256`): check passes, start fails. For a file key
there is no dry run: the restart is the test. Do it on a signer
while the edges have budget ([The signer outage budget](/0.3/operate/runbook/outage-budget/)), keep the previous configuration to hand, and
on a combined node treat it as a change that can take the responder down.

> **Fixed on `main`, not yet released.** Two things in this section change in
> the next release.
>
> * `hoike check` becomes the dry run. On a signer or combined node it loads
>   each CA's signing material as the first pass does and exits 1 with the
>   message the node would stop with, for file, PKCS#11 and demo keys alike.
>   It does not read the revocation source.
> * A combined node whose first signing pass fails no longer exits. It
>   prints `Initial signer pass failed: …` and `Continuing in combined
>   mode`, serves the generation on disk, and retries at the next
>   `batch_interval`. A signer still exits, and signing material the node
>   cannot use still stops both modes before the first pass. The failure is
>   counted in `hoike_signer_generation_failures_total{trigger="startup"}`
>   and raises the `HoikeSignerPassFailing` alert.
>
> See [Release Notes](/0.3/project/release-notes/#unreleased).

**Turning off SHA-1 CertIDs.** `allow_sha1_certid = false` (implied by the
`cnsa-1.0` and `cnsa-2.0` profiles) forbids `certid_compat = "dual"` and
`"sha1"`; the signer refuses to start and names the fix:

```
Initial signer pass failed: CA 'internal-ca': certid_compat = "dual": cryptographic policy 'enterprise (customized)' forbids SHA-1 CertIDs (use certid_compat = "sha256")
```

With `certid_compat = "sha256"` the bundle carries SHA-256 CertIDs only, and a
client that asks with a SHA-1 CertID is answered `unauthorized`. That is still
what many clients send by default — `openssl ocsp` does unless given
`-sha256`. Before switching, read `hoike_certid_hash_alg_total` on the edges
to see what your relying parties actually send; if SHA-1 requests are a
meaningful share, this change is an outage for them.

**PKCS#11 keys.** `hoike check` and `hoike serve` open the token for every
signing CA, log in, make one self-test signature per key, and print the
token, key type and chosen mechanism; a token that cannot serve the
configuration fails there rather than at the first pass. Run `hoike check`
with the PIN available (`pin_env`) and expect it to touch the HSM. Sessions
are pooled (`session_pool_size`, default 4). A lost session or stale key
handle is reopened and retried once and recorded as
`pkcs11_session_recovered` in the audit log: an occasional one after HSM
maintenance is expected, a steady stream means the token or its network path
is unhealthy. `pkcs11_provider_opened` and `pkcs11_key_loaded` mark each open.
Live nonce signing for one CA is serialised, so the HSM's signing latency
bounds that CA's nonce throughput. The repository's tests exercise two
software tokens — SoftHSM2, and Kryoptic for ML-DSA — and no vendor HSM
([Not covered here](/0.3/operate/runbook/#not-covered-here)).

***
