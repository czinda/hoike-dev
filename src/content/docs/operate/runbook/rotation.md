---
title: "Key and certificate rotation"
description: "The OCSP signing key and the seal key have different lifetimes and must be distinct keys — hoike enforces this and refuses a half-configured seal pair."
---

The OCSP signing key and the seal key have different lifetimes and must be
distinct keys — hoike enforces this and refuses a half-configured seal pair.

**Monitoring.** When `responder_cert` is configured, the signer checks its
validity once before startup and again before every generation pass. A CA
with a `[ca.X.key_rotation]` block is also checked every
`check_interval_hours` (default 1, minimum 1) between passes, so a
`batch_interval` of a day does not mean a daily check. It warns
`renew_before_days` (default 7, and applied even with no `[ca.X.key_rotation]`
block) before expiry, and if `[ca.X.key_rotation].rotation_command` is set it
is run as `sh -c <command>` — with **no arguments**, so the command must know
which CA and certificate it renews — then the certificate is re-read. It runs
when the certificate is inside the renewal window *or already expired*. hoike **monitors and invokes**; it does not itself
obtain a new certificate. What your command does is your integration.

`hoike check` prints the cadence that results, per CA:

```
Expiry check: every 21600 s (key_rotation.check_interval_hours = 6), and at each signing pass
```

Without a `[ca.X.key_rotation]` block there is no timer and the check runs at
each signing pass only. A check between passes renews the certificate and
reloads the live signer; it does not produce a generation. In releases through
0.3.2 `check_interval_hours` was parsed and ignored, and the cadence was
`batch_interval` whatever it said.

Rotation is also reachable on demand: `POST /api/admin/rotate/{label}`, and
`GET /api/admin/rotation` reports the current posture.

**Rotating the OCSP signing key.** Install the new key and the new responder
certificate, then produce a generation. Responses in previously published
bundles remain valid until their `nextUpdate` — they were signed by the old
key, and relying parties validate them against the responder certificate
embedded in the response (RFC 9919 §3.2.2 delegated signing), not against
whatever key you have now. Keep the old responder certificate's validity
overlapping the outage budget ([The signer outage budget](/operate/runbook/outage-budget/)) so nothing in flight breaks.

**Rotating the seal key.** The seal authenticates bundles to your own edges,
not to relying parties. Add the new seal certificate to each edge's
`seal_signer_pins` **before** the signer starts using the new key, confirm with
`hoike check` on each edge that both pins load, then switch the signer. Remove
the old pin only after no edge is serving a bundle sealed with it. Reversing
that order fails admission on every edge at once with `reason="bundle"`.
Changing the seal *algorithm* is the same rotation with one step in front;
see the next section.

**Expired responder certificate.** After the renewal check, the signer
re-reads the certificate and refuses to proceed if it is outside its validity
window — `responder certificate is not currently valid after renewal check` —
rather than emitting responses nobody will trust. The symptom is a signer that
logs `OCSP signing certificate has EXPIRED` and then fails each pass, an epoch
that stops advancing (`HoikeEpochNotAdvancing`), and the budget from [The signer outage budget](/operate/runbook/outage-budget/)
draining. This guard applies only where `responder_cert` is configured.

## Changing the seal key or algorithm

Seal keys other than ECDSA P-256 arrive in 0.3.2; earlier artifacts do not
have them. The seal key may be ECDSA P-256, ML-DSA-44/65/87 or RSA (README,
"Seal keys and algorithms"). Moving between them — P-256 to ML-DSA-87 for a
post-quantum mandate, P-256 to RSA for a classical-only one — is a seal-key
rotation. Nothing about it reaches a relying party: they never see the seal.
What it can do is stop every edge admitting bundles at once, so the order
matters.

0. **Upgrade every edge first.** An edge on 0.3.1 or earlier verifies P-256
   seals only. It refuses an ML-DSA or RSA seal with `seal verification
   failed` (`reason="bundle"`), keeps serving the generation it has, and runs
   down the outage budget from [The signer outage budget](/operate/runbook/outage-budget/). Confirm the version on every edge before
   going further; there is no setting that makes an old edge accept a new
   algorithm.
1. **Provision the new seal key and certificate** on the signer, without
   configuring them yet. `openssl genpkey -algorithm ML-DSA-87` (OpenSSL 3.5
   or later) or `-algorithm RSA -pkeyopt rsa_keygen_bits:3072` both write a
   file hoike loads. The certificate needs the `digitalSignature` key usage;
   with `seal_trust_anchors` it must be issued directly by a configured
   anchor — the anchor may be of a different algorithm than the signer, so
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
   RSA key that should not use the `rsa-pss-sha256` default), run
   `hoike check` — it loads the key, makes a seal, verifies it against the
   certificate, applies `[crypto] policy`, and prints the algorithm — then
   restart the signer. The next generation is sealed with the new key at the
   next epoch and chains to the previous one; the algorithm of an earlier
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

**Policy.** `[crypto] policy` on the signer now governs the seal key and
refuses a non-conforming one before anything is signed: `cnsa-2.0` needs an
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

The README's "Signature algorithms and cryptographic policy" section is the
reference for which `sig_alg` values, key types and policy profiles exist.
This is what changing them does to a running deployment.

**Where each setting acts.** `sig_alg` (per CA) selects the OCSP response
signature, and the signing key's type must match it exactly. `[crypto] policy`
is a **signer-side** control: it is checked on every signing pass — for the
signing key and, since 0.3.2, the seal key — and when a
live-nonce key is loaded. It is not applied to bundles a node admits or
serves, or to CRL verification. Setting a strict policy on an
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
stops that node at startup, before it signs or serves anything:

```
Signing material preflight failed for internal-ca: CA 'internal-ca': sig_alg ecdsa-p384: cryptographic policy 'cnsa-2.0' forbids sha384 in ecdsa-with-sha384 signatures
```

The process exits 1, on a combined node too: a configuration the signer cannot
use is refused, not served around. So move the key and algorithm first,
confirm a generation under the new algorithm, and tighten the policy last.

`hoike check` is the dry run. On a signer or combined node it loads each CA's
signing material through the code the first pass uses and exits 1 with the
message the node would stop with:

```
  ── Signing Material (internal-ca) ──
    Policy:    compatibility
    sig_alg:   ecdsa-p384 — allowed
    Key:       file /etc/hoike/ocsp.p8 — loaded (software provider)
    CertID:    sha256 — allowed
    Responder cert: none configured
    Live nonce: off
    Status:    OK
```

```
  ── Signing Material (internal-ca) ──
    Status:    FAIL — CA 'internal-ca': signing key: key/algorithm mismatch: key is ec-p384 but sig_alg is ecdsa-p256 (which needs a ec-p256 key)
```

It covers the policy against `sig_alg` and `certid_compat`, the signing key
(file, PKCS#11 or demo), that `responder_cert` certifies that key, the seal
pair, the separation of seal and signing keys, and the live-nonce signer. It
runs for file, PKCS#11 and demo keys alike. It does not read the revocation
source, so it cannot tell you the source is reachable or fresh; that is what
the first pass finds. Run it as the service user, so the key files are read
with the permissions the node will have. On an edge the section is absent: an
edge holds no signing key. Releases through 0.3.2 did not load a file signing
key in `hoike check` at all, and a policy violation or key mismatch showed
only at the restart.

**When the first pass fails.** After the preflight, `hoike serve` runs one
signing pass before it loads bundles. What happens when that pass fails
depends on the mode:

| Mode | First pass fails |
|---|---|
| `signer` | Exits 1 with `Initial signer pass failed: …`. |
| `combined` | Prints the same line, then `Continuing in combined mode: serving the generation already on disk`, and serves it. The loop retries at the next `batch_interval`; `POST /api/admin/sign/all` retries sooner. |
| `combined`, no loadable generation | Exits 1 at the bundle load. |

With the signing material already checked, what fails here is the revocation
source: unreachable, or older than `validity_secs`. A combined node used to
exit there, which turned a source outage at restart into an OCSP outage with
a valid generation on disk. It now reports the failure three ways — stderr,
the `signer_generation_failed` audit event with `trigger="startup"`, and
`hoike_signer_generation_failures_total{trigger="startup"}` — and the
`HoikeSignerPassFailing` alert holds until a later pass succeeds. The
generation on disk is only served while its window is open: the freshness
alerts in [Monitoring](/operate/runbook/steady-state/#monitoring) say how long that is.

**Turning off SHA-1 CertIDs.** `allow_sha1_certid = false` (implied by the
`cnsa-1.0` and `cnsa-2.0` profiles) forbids `certid_compat = "dual"` and
`"sha1"`; the signer refuses to start and names the fix (`hoike check` reports
the same line):

```
Signing material preflight failed for internal-ca: CA 'internal-ca': certid_compat = "dual": cryptographic policy 'enterprise (customized)' forbids SHA-1 CertIDs (use certid_compat = "sha256")
```

With `certid_compat = "sha256"` the bundle carries SHA-256 CertIDs only, and a
client that asks with a SHA-1 CertID is answered `unauthorized`. That is still
what many clients send by default — `openssl ocsp` does unless given
`-sha256`. Before switching, read `hoike_certid_hash_alg_total` on the edges
to see what your relying parties actually send; if SHA-1 requests are a
meaningful share, this change is an outage for them. The `alg` label is the
digest's OID for SHA-1 (`1.3.14.3.2.26`), SHA-224, SHA-256, SHA-384 and
SHA-512, and `other` for any other OID a request names: the label never
takes a value from a request, so what clients send cannot add series.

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
bounds that CA's nonce throughput. Hardware ML-DSA and vendor HSMs are not
exercised by this repository's tests ([Not covered here](/operate/runbook/#not-covered-here)).
