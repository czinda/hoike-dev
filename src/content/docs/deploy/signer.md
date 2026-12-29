---
title: "Signer Mode"
description: "The signer is the security-critical half of hoike's split architecture. It holds private signing keys, reads revocation state from configured sources,…"
---

The signer is the security-critical half of hoike's split architecture. It holds private signing keys, reads revocation state from configured sources, and batch-produces **ahu bundles** — self-describing containers of pre-signed OCSP responses that edge nodes serve verbatim.

```mermaid
flowchart LR
    CRL[CRL / Dogtag] -->|revocation state| S[Signer]
    S -->|ahu bundle| G[Your distribution: shared volume, copy, media]
    G --> E1[Edge 1]
    G --> E2[Edge 2]
    G --> EN[Edge N]
```

## Enabling Signer Mode

Set `mode = "signer"` in the `[server]` section:

```toml
[server]
mode   = "signer"
listen = "127.0.0.1:2560"
```

A signer's job is to produce ahu bundles. It writes each generation to `bundle_dir/<label>.ahu`; **getting that file to the edges is up to you** — a shared read-only volume, a scheduled copy, or removable media (see [Edge Mode](/deploy/edge/#bundle-acquisition)). Gossip announces new generations; it fetches them only where pull-on-announce is switched on, which is off by default (see [Gossip Configuration](/deploy/gossip/#pulling-bundles-over-gossip)).

A signer still answers OCSP on `server.listen` — that is how edges relay nonce-bearing requests to it under `nonce_policy = "forward"` — but it is not meant to face relying parties. Bind it to a private interface, as the example does with `127.0.0.1`.

The shipped `hoike-signer.service` unit, its sandbox and the filesystem layout are described in [Deployment Packaging](/deploy/packaging/).

## Revocation Sources

Each `[[ca]]` section declares a revocation source that the signer polls for certificate status. See [Revocation Sources](/deploy/revocation-sources/) for the full reference.

### CRL (implemented)

The CRL adapter reads a DER- or PEM-encoded CRL from a local path, or fetches it from a URL:

```toml
[[ca]]
label  = "enterprise-issuing-01"

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/enterprise.crl"
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"   # required
```

The signer re-reads the CRL file on every batch cycle. With `path`, an external process (for example `cron` + `curl`) is responsible for keeping the file up to date: write the new CRL to a temporary file and rename it into place.

Since 0.4.0 the source takes `url` in place of `path` (exactly one of the two), and the signer fetches the CRL itself over `http://` or `https://`, or from a directory entry over `ldap://` or `ldaps://` (builds with `dogtag-sync`). The last accepted CRL is cached under `state_db/crl-cache/`, signing continues from the cache while the CRL host is down until the CRL's `nextUpdate`, and a CRL older than the cached one is refused. See [Revocation Sources](/deploy/revocation-sources/#crl-by-url).

A CRL lists revocations, not issuances. A CRL-backed scope is therefore `partial`, and with no further input it can answer only `revoked` (for a serial on the CRL) or `unauthorized` (for everything else, including every valid certificate you have issued). The one-shot `hoike sign` command accepts `--good-serials FILE` to add `good` entries; there is no configuration key for it, so a signer running as a service gets positive issuance only from a directory source. If you see `unauthorized` for a certificate you know is good, check this first.

### Dogtag 389 DS syncrepl (requires `--features dogtag-sync`)

RFC 4533 Content Synchronization against the Dogtag 389 DS certificate repository. This is the **positive issuance source** — it enumerates every issued certificate, enabling `authoritative-complete` bundles where a miss is confirmed "never issued."

```toml
[[ca]]
label  = "dogtag-ca-01"
completeness = "authoritative-complete"

[ca.source]
type             = "dogtag-sync"
ldap_url         = "ldap://ds-iot.cert-lab.local:3389"
base_dn          = "ou=certificateRepository,ou=ca,o=pki-iot-ca-CA"
bind_dn          = "cn=Directory Manager"
bind_password_env = "HOIKE_LDAP_PASSWORD"
```

The adapter performs an initial full refresh, then uses the sync cookie for incremental updates. Directories that do not expose the RFC 4533 Sync Request control (such as stock 389 DS) fall back to one full poll per batch — see [Revocation Sources](/deploy/revocation-sources/#change-feeds). Certificate statuses are mapped: `VALID`→Good, `REVOKED`→Revoked (with reason/time), `REVOKED_EXPIRED`→Revoked, `EXPIRED`/`INVALID`→skipped.

## Batch Production

The signer produces ahu bundles on a recurring schedule controlled by per-CA timing keys. All timing values are **integer seconds**:

| Key                  | Default | Description                                                                                       |
|----------------------|---------|---------------------------------------------------------------------------------------------------|
| `batch_interval`     | `3600`  | How often (seconds) the signer produces a new bundle                                              |
| `validity_secs`      | `86400` | Response validity window (`nextUpdate` − `thisUpdate`), in seconds                                 |
| `jitter_secs`        | `7200`  | Upper bound of per-certificate jitter added to `nextUpdate` (thundering-herd avoidance) |
| `max_age_fraction`   | `0.5`   | Fraction of the validity window advertised as the edge's HTTP `Cache-Control: max-age`; in `(0, 1]` |
| `archive_cutoff_secs`| `0`     | Drop entries for certificates expired more than this many seconds ago. **Only effective for dogtag-sync sources** — a CRL carries no per-certificate `notAfter` — and `hoike check` warns if you set it on a CRL-backed CA. Entries with unknown expiry are never dropped. |

```toml
[[ca]]
label           = "enterprise-issuing-01"
validity_secs   = 86400
batch_interval  = 3600
jitter_secs     = 7200

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/enterprise.crl"
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"
```

A scheduled pass runs `batch_interval` seconds after the previous one. In 0.3.2 and earlier, with `urgent_revocation` on, the interval was rounded up to a multiple of the 300-second urgent poll.

Each pass writes a `signer_generation` audit event. A pass that fails writes `signer_generation_failed` with its `trigger` and counts in `hoike_signer_generation_failures_total{trigger}`; the node keeps the generation it has and the loop tries again at the next `batch_interval`.

### Incremental Signing

By default every scheduled and on-demand pass signs a response for every certificate. With `incremental_signing = true` on a `[[ca]]` (off by default, new in 0.4.0), a pass keeps a certificate's responses when they still state what the source states and have at least half of a new response's validity left, signs the rest and the oldest kept responses up to the pass's share, and publishes an ordinary full bundle under a new epoch. Nothing changes on an edge.

```toml
[[ca]]
label               = "enterprise-issuing-01"
incremental_signing = true     # default false
batch_interval      = 3600
validity_secs       = 86400
```

- `batch_interval` must be under half of `validity_secs`; the configuration is refused otherwise.
- **Outage tolerance is about half the validity, not all of it.** A generation always has at least half of `validity_secs` ahead of it and no more is promised: about 12 hours with the defaults, where whole passes leave nearly all of it. Raise `validity_secs` if that matters more than the signing saved.
- A new signing key, responder certificate or algorithm means a whole generation; so does a signer that holds no generation of its own, or one that has just taken the lease.
- It saves signatures — HSM time — not I/O: the source is still read in full and the whole bundle is still written.

`hoike_signer_certificates_total{ca,how}` counts certificates `signed` and `kept`, and the `signer_generation` audit event carries both. Upstream tested this in one process with a list standing for the CA; it has not been measured on a large CA or an HSM. The [runbook](/operate/runbook/steady-state/) describes a pass.

### Signing Threads

`sign_threads` in the `[signer]` block signs a pass on several threads (default 1), for scheduled, on-demand and delta passes. The bundle does not depend on the thread count. With a PKCS#11 key the session pool (`session_pool_size`) bounds the useful count.

```toml
[signer]
sign_threads = 8
```

Upstream's one measurement: one million ECDSA P-256 entries on one laptop took 47.2 s on one thread and 10.0 s on eight — single runs, software keys.

### One Pass on Demand

A running signer signs on demand through the admin API (`POST /api/admin/sign/{label}` or `/sign/all`; see [Admin API and RBAC](/deploy/admin-api/)). For a signing host that is not left running, `hoike sign --config PATH [--ca LABEL]` (0.4.0) runs one pass from the signer's configuration and exits: the same sources, epoch numbering and `incremental_signing` as a running signer, installed the way `hoike import` installs a bundle. The signer must therefore pin its own seal certificate, and a generation its own trust policy refuses is a failed pass that leaves the bundle directory and the state as they were. The command holds the state directory's writer lock, so it fails while `hoike serve` is running there, and it refuses a configuration with `signer.standby` or `[signer.lease]`. With `--delta-out FILE` it also writes the delta from the generation held before — see [Air-Gap Deployments](/deploy/air-gap/#carrying-only-what-changed).

### Signer Outage Budget

The **outage budget** is the maximum time the signer can be offline before edge nodes begin serving expired responses:

```
outage_budget = validity_secs − batch_interval
```

With defaults: **86400 − 3600 = 82800 seconds (23 hours)**. This is the single most important number for capacity planning. If the signer goes down, edge nodes continue serving the last bundle until `nextUpdate` passes.

**That formula holds for a directory source.** A response's `thisUpdate` is the source's snapshot time, and for a CRL source that is the CRL's own `thisUpdate`, not the moment of signing. Signing the same CRL again advances the epoch but not the validity window, so:

```
outage_budget (CRL source) = validity_secs − (age of the newest CRL the signer has read)
```

Set `validity_secs` comfortably longer than the CA's CRL publication interval. A CA that publishes daily, signed at the default `validity_secs = 86400`, leaves no margin; and once the newest CRL is older than `validity_secs` the signer refuses to produce (`generated response would already be expired`). The [Operations Runbook](/operate/runbook/outage-budget/) works through both cases.

To increase the outage budget, increase `validity_secs` — but longer validity means revocation information takes longer to propagate. This is a fundamental trade-off.

### Jitter

The `jitter_secs` key bounds a per-entry offset added to each response's `nextUpdate`. This prevents all responses in a bundle from expiring at exactly the same instant, which would cause a cache stampede at relying parties. Jitter only ever lengthens a response's window, so the outage budget above is a floor. The result is then capped by the source's own `nextUpdate`: a CRL issued with a 6-hour `nextUpdate` caps every response — and your outage budget — at 6 hours, whatever `validity_secs` says. A directory snapshot is treated as good for 24 hours, so with a `dogtag-sync` source the default `validity_secs = 86400` already sits at the cap and the jitter is removed; lower `validity_secs` if you want the spread. `ahu inspect` shows the spread as `next_update_min` and `next_update_max`.

## Signing Configuration

### Signing Keys

hoike supports three key sources. The `[ca.signing_key]` table is required for signer/combined mode.

**PKCS#8 file:**
```toml
[ca.signing_key]
type = "file"
path = "/etc/hoike/ocsp-signing.key"
```

**PKCS#11 HSM** (requires `--features pkcs11`):
```toml
[ca.signing_key]
type        = "pkcs11"
module      = "/usr/lib/libCryptoki2_64.so"    # Thales Luna
token_label = "hoike-partition"
key_label   = "ocsp-signing"
pin_env     = "HOIKE_HSM_PIN"
```

`hoike serve`, scheduled and on-demand signing never prompt for a PIN: they resolve it from `pin`, then `pin_env`, and the signing pass fails if neither yields one. Only the one-shot `hoike sign` command can prompt interactively. Documented HSM module paths: Thales Luna, Entrust nShield, Utimaco CryptoServer, FutureX Vectera, Kryoptic (testing).

**Demo key** (testing only — produces a warning):
```toml
[ca.signing_key]
type = "demo"
```

On a signer or combined node `hoike check` loads each CA's signing key, applies the `[crypto]` policy, checks that `responder_cert` certifies the key, loads the seal pair and the live-nonce signer, and prints a `Signing Material` section; a failure exits 1 with the message `hoike serve` would stop with. `hoike serve` runs the same preflight before its first pass. In 0.3.2 and earlier a file signing key was not loaded by the check. The check does not read the revocation source.

### Delegated Signing

When a delegated OCSP signing certificate is configured, it is embedded in every `BasicOCSPResponse.certs` per RFC 9919 §3.2.2. The `ResponderID` is computed from the certificate's SPKI key hash (not the CA's key).

```toml
[[ca]]
label          = "enterprise-issuing-01"
responder_cert = "/etc/hoike/ocsp-responder.pem"
```

The responder certificate must have `id-kp-OCSPSigning` EKU and be issued by the CA.

### Signature Algorithms

| Algorithm    | Type           | Notes                              |
|--------------|----------------|------------------------------------|
| `ecdsa-p256` | Classical      | Default; widely supported          |
| `ml-dsa-44`  | Post-quantum   | NIST FIPS 204, security level 2    |
| `ml-dsa-65`  | Post-quantum   | NIST FIPS 204, security level 3    |
| `ml-dsa-87`  | Post-quantum   | NIST FIPS 204, security level 5    |

```toml
[[ca]]
label   = "pqc-ready-ca"
sig_alg = "ml-dsa-65"
```

> **Note:** Post-quantum algorithms produce significantly larger signatures. Verify that your relying parties support ML-DSA before switching.

### Responder ID

The `ResponderID` in produced responses is always the key-hash (by-key) form, computed from the SubjectPublicKeyInfo of the certificate that signs the response — the delegated responder certificate when `responder_cert` is set, otherwise the CA's own key. There is no configuration key for this; configure `responder_cert` and the identifier follows.

### CertID Compatibility

The `certid_compat` field controls which hash algorithms the signer uses for CertID matching:

| Value    | Behavior                                                          |
|----------|-------------------------------------------------------------------|
| `dual`   | Index by both SHA-256 and SHA-1 hashes (default, widest compat)   |
| `sha256` | SHA-256 only (RFC 9654 compliant, modern clients)                 |
| `sha1`   | SHA-1 only (legacy clients only — not recommended)                |

```toml
certid_compat = "dual"
```

## PKCS#11 / HSM Support

PKCS#11 integration allows the signer to use hardware security modules (HSMs) for key storage and signing operations, including ML-DSA via `CKM_ML_DSA`. Configure the signing key as a PKCS#11 reference:

```toml
[ca.signing_key]
type        = "pkcs11"
module      = "/usr/lib/libCryptoki2_64.so"    # Thales Luna
token_label = "hoike-partition"
key_label   = "ocsp-signing"
pin_env     = "HOIKE_HSM_PIN"
```

The server never prompts for a PIN — set `pin_env` (or `pin`); only the one-shot `hoike sign` command prompts interactively. Exercised against SoftHSM2 and Kryoptic; the Thales Luna, Entrust nShield, Utimaco CryptoServer and FutureX Vectera module paths are documented but **not qualified against the hardware**.

> **0.3.1** extends PKCS#11 signing from ECDSA P-256 and ML-DSA to P-384, P-521, RSA PKCS#1 v1.5 and RSASSA-PSS, adds `key_id` and a session pool, binds the key's public half with an on-token self-test, and makes `hoike check` and `hoike serve` probe the token before anything is signed. A delegated responder key whose public half is not on the token then needs `responder_cert`. See [Signature Algorithms and Crypto Policy](/deploy/crypto-policy/).

### Which binary can use an HSM

PKCS#11 needs a binary built with the `pkcs11` feature that can also load a shared library at run time. For the release artifacts that means (the table records what was run against the 0.3.0 artifacts):

| You have | PKCS#11 signing |
|---|---|
| A `-gnu` release archive | Yes — on a host with glibc 2.38 or later (RHEL 10, Debian 13, Ubuntu 24.04). It does not start on RHEL 9, Debian 12 or Ubuntu 22.04. |
| The musl release archive | **No.** A static binary cannot load the vendor module; the signer stops at its first pass with `Dynamic loading not supported`. |
| The container image | Yes, with the vendor module mounted into the container. Not exercised in CI. |
| A source build with `--features pkcs11` | Yes, on any supported host. |

For an HSM-backed signer on RHEL 9, use the container image or build from source. See [Release Artifacts](/project/release-artifacts/).

### Live Nonce Signing from an HSM

`nonce_policy = "live"` works with PKCS#11 keys as well as ECDSA file keys. Before serving live responses, the HSM key proves ownership of the responder certificate by signing a preflight message that hoike verifies under the certificate's public key — the private key never leaves the module.

`CKR_USER_ALREADY_LOGGED_IN` on login is treated as success, because PKCS#11 permits one logged-in user per token. Batch, live, and rotation signers can therefore coexist on the same token.

Since 0.3.1 live nonce signing uses the same key and `sig_alg` as batch signing, for file and PKCS#11 keys alike; 0.3.0 signed live responses with ECDSA P-256 only, and the demo key still does. One limit remains: the seal key is always a file, never HSM-backed.

## Dual-Algorithm Bundles

hoike can produce bundles containing both ECDSA and ML-DSA responses for the same certificates. Clients negotiate the preferred algorithm via RFC 6960 §4.4.7.1 `PreferredSignatureAlgorithms`.

```sh
hoike sign \
  --ca enterprise-ca \
  --crl ca.crl \
  --signing-key ecdsa.key \
  --sig-alg ecdsa-p256 \
  --dual-alg ml-dsa-87 \
  --pq-signing-key ml-dsa.key \
  --seal-key seal.p8 \
  --seal-cert seal.crt \
  -o dual.ahu
```

One bundle, both algorithms, no flag day. A client that prefers `ml-dsa-87` gets the ML-DSA response; all others get ECDSA. `--seal-key` and `--seal-cert` must be provided together for file-key signing (see [CMS Seal](#cms-seal)); `--demo-key` generates distinct ephemeral seal material instead.

## Key Rotation

hoike monitors OCSP signing certificate expiry and can execute a renewal command automatically.

```toml
[ca.key_rotation]
renew_before_days = 7
rotation_command  = "/usr/local/bin/renew-ocsp-cert.sh"
```

The signer checks the responder certificate once before startup and again before every generation pass. A CA with a `[ca.key_rotation]` block and a `responder_cert` is also checked every `check_interval_hours` (default `1`) between passes. When the certificate is within `renew_before_days` of expiry, hoike logs a warning and runs `rotation_command`. If the certificate is outside its validity window after that check, the pass is refused rather than producing responses nobody will trust — the epoch stops advancing and the outage budget starts to drain.

> In 0.3.2 and earlier `check_interval_hours` was parsed and ignored, so the cadence was `batch_interval`. `check_interval_hours = 0` is now a configuration error. See [Key Rotation](/operate/key-rotation/).

## CMS Seal

Each ahu bundle is sealed with a CMS `SignedData` signature (RFC 5652) that binds the manifest, index, and data regions. The seal key must be distinct from the OCSP signing key.

Production signing keys (`type = "file"` or `type = "pkcs11"`) require a **complete `seal_key` + `seal_cert` pair per CA**. A missing pair, or exactly one of the two, is a configuration error — there is no fallback to the OCSP signing key. Demo signing (`type = "demo"`) omits both and generates a **distinct ephemeral seal pair** for that signing pass (testing only, never pinned across generations).

```toml
[[ca]]
label     = "enterprise-issuing-01"
seal_key  = "/etc/hoike/keys/seal.p8"
seal_cert = "/etc/hoike/keys/seal.crt"   # PEM or DER
```

### Seal key algorithms

In 0.3.1 and earlier the seal key is an ECDSA P-256 PKCS#8 file.

Since 0.3.2 it may also be ML-DSA-44/65/87 or RSA
(2048–8192 bits). The type is read from the file, so a P-256 or ML-DSA key
needs no other setting. An RSA key seals with RSASSA-PSS and SHA-256 unless
`seal_alg` names another form:

```toml
seal_key  = "/etc/hoike/keys/seal-rsa-3072.p8"
seal_cert = "/etc/hoike/keys/seal-rsa-3072.crt"
seal_alg  = "rsa-pss-sha384"   # or rsa-pss-sha256|512, rsa-pkcs1-sha256|384|512
```

`[crypto] policy` applies to the seal key and refuses one outside the
profile. `hoike check` loads each configured seal key, makes a seal, verifies
it against `seal_cert` and prints the algorithm, so a wrong key, certificate
or `seal_alg` shows before the signer restarts. Edges on 0.3.1 or earlier
verify P-256 seals only: upgrade them before changing the algorithm.
[CMS Seals](/evaluate/cms-seals/) has the algorithm table and the
policy rules; the [runbook](/operate/runbook/rotation/#changing-the-seal-key-or-algorithm)
has the procedure.

### Key separation

The seal key must be **cryptographically distinct** from the CA's OCSP signing key. ECDSA signers prove this at every signing pass by signing the domain-separated message `hoike:seal-ocsp-key-separation:v1`, which hoike verifies under the seal public key. The same key material reached via different paths or symlinks is rejected — the proof is over the key, not the file name. A failed proof fails the signing pass before anything is produced or published. Since 0.3.2, where both keys may be of any supported algorithm, the signing path compares the two public keys, which covers every pairing.

### Seal preflight

The `seal_key`/`seal_cert` pair is proven with a **real CMS preflight seal on every signing pass**, so a mismatched or expired replacement fails closed before publication. Seal certificates are accepted in PEM or DER; both are normalized on load.

When seal trust (`seal_trust_anchors`, `seal_signer_pins`, or `seal_authorizations`) is configured in `[storage]`, bundles without a valid seal are rejected at admission. See [Seal Trust Policy](/deploy/seal-trust/).

## Urgent Revocation

When `urgent_revocation = true` (the default), the signer polls the revocation source for newly detected revocations every **300 seconds** and, upon detecting one, produces an **off-cycle bundle** immediately — without waiting for the next scheduled `batch_interval`. The off-cycle run emits a `signer_generation` audit event with `trigger = "urgent"`.

```toml
[[ca]]
urgent_revocation = true   # default
```

This is critical for high-security deployments where the standard batch interval creates an unacceptable revocation propagation delay. With `true` (or `"full"`, the same thing) the off-cycle bundle is a whole generation written to the same `<label>.ahu`; it reaches edges through whatever distribution you run, so your copy interval is part of your revocation latency. The poll interval can be changed with the `HOIKE_URGENT_POLL_SECS` environment variable; the source is read in full each time.

Set `urgent_revocation = false` only if your revocation SLA is satisfied by the regular batch interval.

### Delta Generations

New in 0.4.0 and off by default. With `urgent_revocation = "delta"` the off-cycle pass signs **only the newly revoked certificates**, keeps every other response of the generation it holds, and writes the result twice: as an ordinary sealed full bundle at the next epoch (`<label>.ahu`) and as `<label>.delta.ahu`, the difference from the generation before.

```toml
[[ca]]
urgent_revocation = "delta"   # true | "full" | false | "delta"
```

A node never serves a delta. A node that holds the previous generation rebuilds the signer's full bundle from it — byte for byte, or the attempt fails — and admits that bundle as it would any other, so there is no new trust rule, nothing to configure on an edge, and every node ends on the same manifest digest. A delta reaches a node by pull-on-announce, as a file in the bundle directory, or through `hoike import`; see [Edge Mode](/deploy/edge/#delta-files).

Limits upstream states:

- A delta applies only to the generation immediately before it. A node that holds anything else ignores it and needs the full bundle, which is always published alongside.
- A delta generation **expires when the generation it was built on does**: its kept responses are not re-signed. It buys revocation latency, not validity, and the scheduled pass must still run.
- The signer signs a whole generation instead when it holds no generation of its own to build on, when that one has under five minutes left, or when the responder certificate or algorithm changed.
- Scheduled and on-demand passes are unchanged. A node on 0.3.2 applies no delta; it needs the full bundle delivered as before.
- Tested between processes on one host; nothing here has run at scale or across hosts.

The `signer_generation` audit event carries `form` (`full` or `delta`), `bundle_bytes` and `delta_bytes`. The [runbook](/operate/runbook/steady-state/#pulling-bundles-over-gossip) covers operating it.

## Completeness

The `completeness` field declares the signer's knowledge of the CA's revocation state:

| Value                      | Meaning                                                       |
|----------------------------|---------------------------------------------------------------|
| `authoritative-complete`   | Signer has full revocation knowledge (direct CA access)       |
| `partial`                  | CRL-only; may miss certificates not yet on the CRL            |

```toml
completeness = "authoritative-complete"
```

A node answers for a serial its bundle does not hold from the generation it is serving: a scope counts as `authoritative-complete` only when this setting **and** the admitted bundle's manifest both say so. A generation the signer downgraded to `partial` is treated as partial on every node that admits it. In 0.3.2 and earlier the configured value alone decided ([#59](https://github.com/czinda/hoike/issues/59)); see [Nonce Policies](/deploy/nonce-policies/).

When set to `authoritative-complete`, a serial with no stored entry is provably never issued. On the live path, when the request carries a nonce, the signer signs a fresh RFC 6960 `certStatus: unknown` response for it on demand — a signed, checkable "never issued" answer. Keyless edges with `nonce_policy = "forward"` forward such requests to the scope's `forward_to` signer, which synthesizes the signed unknown. Downstream tooling can rely on this because the bundle's manifest asserts the population is complete, and the assertion is only stamped on a successful refresh.

When set to `partial`, a serial with no entry in the bundle is answered with the unsigned `unauthorized` error at serve time: the signer cannot assert `unknown` for a serial it cannot see, and it will never fabricate a `good`. The signed unknown is exclusive to `authoritative-complete` scopes.

## Standby Signers and Failover

Everything in this section is new in 0.4.0, lives in the `[signer]` block (signer and combined nodes), and is off until configured. The procedures are in the runbook: [A standby signer](/operate/runbook/steady-state/#a-standby-signer), [Signer failover](/operate/runbook/steady-state/#signer-failover), [Signer lease](/operate/runbook/steady-state/#signer-lease) and [Chained generations](/operate/runbook/steady-state/#chained-generations). Settings are in the [Configuration Reference](/reference/configuration/).

```toml
[signer]
standby           = true      # sign nothing until activated (default false)
on_foreign_signer = "stall"   # or "alert" (default); "stall" needs gossip
chain_generations = true      # default false; upgrade every edge first
```

### A Standby Signer

`standby = true` starts a node that loads and checks all its signing material, follows the bundles delivered to its bundle directory, and signs nothing — not at startup, on schedule, on a new revocation or on demand — until an Administrator calls `POST /api/admin/signer/activate`. A standby needs a bundle to start from: install the active signer's current bundle with `hoike import` first, and keep delivering each generation to it (or let it pull, which a standby does and an active signer never does) so that its first epoch after activation is the right one.

Activation is refused while another node has announced a generation the standby does not hold; `{"force": true}` overrides. `GET /api/admin/signer` reports the state, and `hoike check` prints the signer role. Set `standby = false` afterwards, or the next restart puts the node back in standby.

Without a lease **there is no election**: proving the old signer is stopped is the operator's step. A signer that receives another node's generation announcement for a CA it signs, ahead of or forked from its own, writes the audit event `foreign_signer_seen` and counts it in `hoike_signer_foreign_generation_total{ca}`. `on_foreign_signer = "stall"` also stops it signing until it is activated again. Detection needs gossip between the two signers.

### Signer Lease

`[signer.lease]` lets several signer hosts for a CA all run as active signers; one row per CA in a shared PostgreSQL or MariaDB database decides which one signs, and failover needs no operator.

```toml
[signer.lease]
backend     = "postgres"              # or "mariadb"; sqlite is refused
dsn_env     = "HOIKE_LEASE_DSN"       # the NAME of the variable holding the DSN
tls_ca      = "/etc/hoike/lease-ca.pem"
holder      = "signer-1"              # unique per host; default: gossip.node_name
ttl_secs    = 60                      # default 60; 15 to 3600
margin_secs = 15                      # default 15; 1 to ttl_secs / 3
```

- The database hands out every epoch and clears every sealed bundle for publication, to the current holder only. A signer that was paused or partitioned past its lease **discards the bundle it signed** instead of publishing it, so one epoch has at most one published generation. Nothing changes on an edge, in the bundle format or in gossip.
- A node without the lease behaves like a standby (`state: "no_lease"`) and signs a whole generation the moment it gains it. Deliver generations to every signer, as for a standby.
- An unplanned takeover takes up to `ttl_secs` plus a renewal interval — 80 s with the defaults. `POST /api/admin/signer/release` (Administrator) hands the lease over on purpose.
- **The lease database becomes a signing dependency.** While it is unreachable no signer signs; serving is unaffected, and the outage budget applies to the database too. It must not lose acknowledged writes on failover (synchronous replication), and its clock must not jump.
- It needs a build with `--features mirror-postgres` or `mirror-mariadb`; a default build refuses to start with `[signer.lease]`. The DSN follows the SQL mirror's TLS rules ([Revocation Sources](/deploy/revocation-sources/#state-and-migration)).
- A node with several CAs holds the lease for all of them or none.

Upstream tested the lease with two signer processes against single PostgreSQL and MariaDB servers on one host: no clustered or managed database, no database failover and no real network partition.

### Chained Generations

With `chain_generations = true` each generation carries the digest of the manifest it follows, so an edge refuses a next-epoch generation built on a different predecessor. A full bundle further ahead is still admitted on its epoch and seal, so an edge that missed a pass is not locked out.

**Upgrade every edge before switching it on.** Readers from 0.3.2 and earlier refuse every chained generation after one they missed, and stay that way until their state is restored.

## Full Signer Example

```toml
[server]
mode   = "signer"
listen = "127.0.0.1:2560"

[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db   = "/var/lib/hoike/state"
# The signer admits its own bundles under the same fail-closed seal policy
# as an edge, so it pins its own seal certificate.
seal_signer_pins = ["/etc/hoike/keys/seal.crt"]

# Optional: announce generations to the fleet view. Moves bundles only with
# pull-on-announce (server.publish_bundles, gossip.advertise_bundle_url).
[gossip]
enabled      = true
bind         = "0.0.0.0:7946"
identity_key = "/etc/hoike/gossip.key"
node_name    = "signer-01"

[[ca]]
label               = "enterprise-issuing-01"
sig_alg             = "ecdsa-p256"
certid_compat       = "dual"
nonce_policy        = "ignore"
completeness        = "partial"        # CRL sources cannot claim authoritative-complete
validity_secs       = 86400
batch_interval      = 3600
jitter_secs         = 7200
max_age_fraction    = 0.5
urgent_revocation   = true
responder_cert      = "/etc/hoike/ocsp-responder.pem"
seal_key            = "/etc/hoike/keys/seal.p8"    # required pair for file/pkcs11 keys
seal_cert           = "/etc/hoike/keys/seal.crt"
issuer_name_der_b64 = "MEUx…"   # DER of the issuer DN, base64
issuer_key_bytes_b64 = "A0IA…"  # issuer public-key bytes, base64

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/enterprise.crl"
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"

[ca.signing_key]
type = "file"
path = "/etc/hoike/ocsp-signing.key"
```

## Operational Considerations

- **Key protection:** The signer is the only component that touches private keys. Run it on a hardened host with restricted network access. In high-security deployments, consider an air-gapped signer that exports bundles to removable media (see [Air-Gap Deployments](/deploy/air-gap/)).

- **Monitoring:** Watch `hoike_signer_generation_duration_seconds` (histogram), `hoike_signer_generation_failures_total{trigger}` (the `HoikeSignerPassFailing` alert), `hoike_signer_state{state}`, `hoike_bundle_epoch` and `hoike_bundle_next_update_seconds` (gauges). Alert when `hoike_bundle_next_update_seconds` drops below a fraction of your outage budget, and when the epoch stops advancing. See [Monitoring and Alerting](/operate/monitoring/).

- **Bundle identity:** Every generation carries a UUIDv7 `bundle_id`, logged in the `signer_generation` audit event and shown by `ahu inspect`, `GET /api/admin/bundles` and the web UI. Quote it when correlating a signer pass with what an edge is serving.

- **Backup:** The `state_db` directory contains the epoch high-water marks used for [anti-rollback protection](/operate/anti-rollback/), the committed bundle snapshots and — for a directory source — the SQL issuance mirror. Back up the whole directory as one unit and restore it as one unit, to the same path. Restoring marks older than what the fleet has already admitted is a rollback of your own signer; the [Operations Runbook](/operate/runbook/backup-and-restore/) has the procedure.

- **One active signer per CA:** Two signers producing for the same scope is a fork, and edges will reject one chain. Without `[signer.lease]` there is no election or fencing: a second host runs as a standby and failover is a manual, deliberate act. With a lease the shared database decides which signer publishes. See [Standby Signers and Failover](#standby-signers-and-failover).

- **Scaling:** The signer does not need horizontal scaling. A pass can sign on several threads (`sign_threads`) and can keep responses that are still good (`incremental_signing`). For multiple CAs, configure multiple `[[ca]]` sections in a single signer (see [Multi-CA Routing](/deploy/multi-ca/)).
