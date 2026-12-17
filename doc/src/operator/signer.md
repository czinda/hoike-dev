# Signer Mode

The signer is the security-critical half of hoike's split architecture. It holds private signing keys, reads revocation state from configured sources, and batch-produces **ahu bundles** — self-describing containers of pre-signed OCSP responses that edge nodes serve verbatim.

```mermaid
flowchart LR
    CRL[CRL / Dogtag] -->|revocation state| S[Signer]
    S -->|ahu bundle| G[Shared volume / copy / media]
    G --> E1[Edge 1]
    G --> E2[Edge 2]
    G --> EN[Edge N]
```

## Enabling Signer Mode

Set `mode = "signer"` in the `[server]` section:

```toml
[server]
mode   = "signer"
listen = "0.0.0.0:2560"
```

In signer mode, hoike does **not** serve OCSP responses to clients directly. Its job is to produce ahu bundles; getting them to edge nodes is your choice — a shared read-only volume, `rsync`, an artifact store, or removable media. Gossip announces new generations but does not carry them: automatic pull-on-announce is designed but **not implemented**.

## Revocation Sources

Each `[[ca]]` section declares a revocation source that the signer polls for certificate status. See [Revocation Sources](./revocation-sources.md) for the full reference.

### CRL (implemented)

The CRL adapter reads a DER- or PEM-encoded CRL from a local path:

```toml
[[ca]]
label  = "enterprise-issuing-01"

[ca.source]
type        = "crl"
path        = "/var/lib/hoike/crls/enterprise.crl"
issuer_cert = "/etc/hoike/trust/enterprise-ca.crt"   # required
```

The signer re-reads the CRL file on every batch cycle. An external process (e.g., `cron` + `curl`) is responsible for keeping the CRL file up to date.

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

The adapter performs an initial full refresh, then uses the sync cookie for incremental updates. Directories that do not expose the RFC 4533 Sync Request control (such as stock 389 DS) fall back to one full poll per batch — see [Revocation Sources](./revocation-sources.md#change-feeds). Certificate statuses are mapped: `VALID`→Good, `REVOKED`→Revoked (with reason/time), `REVOKED_EXPIRED`→Revoked, `EXPIRED`/`INVALID`→skipped.

## Batch Production

The signer produces ahu bundles on a recurring schedule controlled by per-CA timing keys. All timing values are **integer seconds**:

| Key                  | Default | Description                                                                                       |
|----------------------|---------|---------------------------------------------------------------------------------------------------|
| `batch_interval`     | `3600`  | How often (seconds) the signer produces a new bundle                                              |
| `validity_secs`      | `86400` | Response validity window (`nextUpdate` − `thisUpdate`), in seconds                                 |
| `jitter_secs`        | `7200`  | Upper bound of randomized jitter added to `nextUpdate` (thundering-herd avoidance)                |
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

### Signer Outage Budget

The **outage budget** is the maximum time the signer can be offline before edge nodes begin serving expired responses:

```
outage_budget = validity_secs − batch_interval
```

With defaults: **86400 − 3600 = 82800 seconds (23 hours)**. This is the single most important number for capacity planning: it is how long the signer, the CA database, the directory server and the operator can all be unavailable before relying parties start seeing expired responses. If the signer goes down, edge nodes continue serving the last bundle until `nextUpdate` passes.

Two factors move the real figure. `jitter_secs` only ever *extends* individual responses' windows, so the formula is the floor, not the average. And a bundle's window is capped by the source's own `nextUpdate`: a CRL issued with a 6-hour `nextUpdate` caps the budget at 6 hours regardless of `validity_secs`.

To increase the outage budget, increase `validity_secs` — but longer validity means a response signed before a revocation can be answered `good` for longer. Pick `validity_secs` for outage tolerance and rely on [urgent revocation](#urgent-revocation) for revocation latency. Write the computed budget into your runbook and alert on `hoike_bundle_next_update_seconds` crossing a fraction of it; see the [Operations Runbook](operations.md).

### Jitter

The `jitter_secs` key bounds a per-certificate offset added to each response's `nextUpdate`. The offset is deterministic — derived from a hash of the serial — so a certificate gets the same offset in every generation. This prevents all responses in a bundle from expiring at exactly the same instant, which would cause a cache stampede at relying parties. Jitter only ever extends a response's window, and the result is capped by the source's own `nextUpdate`. `ahu inspect` shows the spread: `next_update_max − next_update_min` equals `jitter_secs` when the source does not cap it.

## Signing Configuration

### Signing Keys

hoike supports three key sources. The `[ca.signing_key]` table is required for signer/combined mode.

**PKCS#8 file:**
```toml
[ca.signing_key]
type = "file"
path = "/etc/hoike/ocsp-signing.key"
```

**PKCS#11 HSM** (requires `--features pkcs11`; see [PKCS#11 / HSM Support](#pkcs11--hsm-support)):
```toml
[ca.signing_key]
type        = "pkcs11"
module      = "/usr/lib/libCryptoki2_64.so"    # Thales Luna
token_label = "hoike-partition"
key_label   = "ocsp-signing"
pin_env     = "HOIKE_HSM_PIN"
```

**Demo key** (testing only — produces a warning):
```toml
[ca.signing_key]
type = "demo"
```

### Delegated Signing

When a delegated OCSP signing certificate is configured, it is embedded in every `BasicOCSPResponse.certs` per RFC 9919 §3.2.2. The `ResponderID` is computed from the certificate's SPKI key hash (not the CA's key).

```toml
[[ca]]
label          = "enterprise-issuing-01"
responder_cert = "/etc/hoike/ocsp-responder.pem"
```

The responder certificate must have `id-kp-OCSPSigning` EKU and be issued by the CA, and it must certify the signing key actually configured. Since 0.3.1 this is enforced: a `responder_cert` that does not certify a file-based signing key fails the signing pass (earlier releases embedded the mismatched certificate and produced responses relying parties could not verify), and for a PKCS#11 key the startup probe and `hoike check` refuse it.

### Signature Algorithms

| `sig_alg` | Key | File | PKCS#11 | Demo |
|-----------|-----|------|---------|------|
| `ecdsa-p256` (default) | EC P-256 | yes | yes | yes |
| `ecdsa-p384` | EC P-384 | yes | yes | no |
| `ecdsa-p521` | EC P-521 | yes | yes | no |
| `rsa-pkcs1-sha256`, `-sha384`, `-sha512` | RSA 2048–8192 | yes | yes | no |
| `rsa-pss-sha256`, `-sha384`, `-sha512` | RSA 2048–8192 | yes | yes | no |
| `ml-dsa-44`, `ml-dsa-65`, `ml-dsa-87` | ML-DSA (FIPS 204) | yes | yes | yes |

The ECDSA P-384/P-521 and RSA rows are new in 0.3.1. A "no" is refused at configuration validation; hoike never substitutes a different algorithm, or a software key for a hardware one.

```toml
[[ca]]
label   = "pqc-ready-ca"
sig_alg = "ml-dsa-65"
```

The **signing key's type must match `sig_alg` exactly.** Since 0.3.1 a file key of the wrong type (a P-256 key under `ecdsa-p384`, an EC key under an RSA `sig_alg`) fails the signing pass before anything is written. The configured [`[crypto]` policy](configuration.md#crypto) is checked on every pass too, before any key is used.

> **Note:** Post-quantum algorithms produce significantly larger signatures, and RSA responses are larger than ECDSA ones. Verify that your relying parties support the algorithm before switching. The full algorithm table, RSASSA-PSS parameters, and policy profiles are on [Signature Algorithms and Crypto Policy](../compliance/crypto-agility.md).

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

PKCS#11 integration allows the signer to use hardware security modules (HSMs) for key storage and signing. Since 0.3.1 HSM keys sign **every** `sig_alg` — ECDSA P-256, P-384 and P-521, RSA PKCS#1 v1.5, RSASSA-PSS, and ML-DSA — through a `pkcs11` crypto provider. Configure the signing key as a PKCS#11 reference:

```toml
[ca.signing_key]
type              = "pkcs11"
module            = "/usr/lib/libCryptoki2_64.so"    # Thales Luna
token_label       = "hoike-partition"
key_label         = "ocsp-signing"
# key_id          = "01a2"                            # hex CKA_ID; with key_label, both must match
pin_env           = "HOIKE_HSM_PIN"
# session_pool_size = 4
```

Build with HSM support (the published release archives and container image already include it):

```sh
cargo build --release --features pkcs11
```

The PIN comes from `pin_env` (or an inline `pin`, which logs a warning). `hoike serve` and on-demand signing never prompt: with neither configured, the signing pass fails. Only the one-shot `hoike sign` command can prompt interactively.

> **The musl archive cannot sign through PKCS#11.** A static binary cannot load the vendor module, so a PKCS#11 signer built from `x86_64-unknown-linux-musl` stops at its first pass with `Dynamic loading not supported`. Use a `-gnu` archive (glibc 2.38 or later), the container image with the vendor module mounted in, or build from source on the host. See [Upgrading](upgrading.md#upgrading-to-030).

### Mechanism discovery

The token's signing mechanisms are read once when the provider opens, asking only about the mechanisms hoike can use. For each algorithm hoike prefers the token's **combined** hash-and-sign mechanism (`CKM_ECDSA_SHA256`/`384`/`512`, `CKM_SHA256_RSA_PKCS` and friends, `CKM_SHA256_RSA_PKCS_PSS` and friends, `CKM_ML_DSA`) and otherwise uses the **raw** one (`CKM_ECDSA`, `CKM_RSA_PKCS`, `CKM_RSA_PKCS_PSS`), hashing the public message in-process and, for raw RSA PKCS#1, building the `DigestInfo` itself. ECDSA mechanisms return fixed-width `r || s`, which hoike converts to the DER `ECDSA-Sig-Value` OCSP carries.

A token with neither mechanism for the configured `sig_alg` fails — **there is never a software fallback**; the private-key operation does not move off the token.

### Key lookup and the public-key self-test

The private key is located by `key_label`, `key_id` (hex `CKA_ID`), or both. Zero matches, or more than one, is an error ("narrow with key_label and key_id"): hoike will not sign with whichever key happens to come first.

The private key is never read. Its public half is established at load by a **self-test**: the token signs a fixed message, and hoike binds the first public key that verifies that signature, trying in order the token's matching public-key object, the RSA private-key object's public attributes (modulus and exponent), `responder_cert`, and — for CA-direct signing — the configured CA key. If none verifies, signing is refused:

```
cannot establish the public key for PKCS#11 key [...]: the token exposes no matching public key
object and no configured certificate verifies its signature — store the public key on the token
or configure responder_cert
```

This is a 0.3.1 change. Previously a delegated responder key on a token that exposes no public-key object was used unverified; it now **requires `responder_cert`**. A `responder_cert` that does not certify the token key is refused.

### Session pool and recovery

Up to `session_pool_size` sessions (default **4**) are opened on demand and reused; a caller blocks when all are busy. A session the token reports as invalid, closed, or logged out — or a stale key handle — is discarded, the key is looked up again, and the operation is retried **once** on a fresh session. `CKR_USER_ALREADY_LOGGED_IN` on login is treated as success, because PKCS#11 permits one logged-in user per token, so batch, live, and rotation signers can coexist on the same token.

Three events are written to the [audit log](../security/audit-logging.md):

| `event` | When |
|---------|------|
| `pkcs11_provider_opened` | The module was loaded and the PIN proven, with module, slot, token label, number of usable signing mechanisms, and pool size |
| `pkcs11_key_loaded` | A key was located and passed the self-test, with key algorithm, signature algorithm, and chosen mechanism |
| `pkcs11_session_recovered` | A lost session or stale key handle was recovered (logged at `WARN`, with the triggering error) |

### Startup probe

For each signing CA with a PKCS#11 key, `hoike check` opens the token, reports the mechanism `sig_alg` will use, locates the key, verifies an on-token self-test signature, applies the `[crypto]` policy, and confirms `responder_cert` certifies the key. Any failure exits 1. `hoike serve` runs the same probe at startup and refuses to start on failure. The probe logs in and makes one signature per key.

### What has been tested

A SoftHSM2-backed test covers ECDSA on three curves and both RSA paddings end to end, with hoike and OpenSSL verifying the results, and runs in CI. **Hardware ML-DSA and vendor HSMs (Thales Luna, Entrust nShield, Utimaco, FutureX, Kryoptic) are not exercised by these tests**; the vendor module paths above are documentation, not qualification.

### Live nonce signing from an HSM

`nonce_policy = "live"` uses the same provider path, mechanisms, key, and `[crypto]` policy as batch signing, for every `sig_alg`, on file and PKCS#11 keys. The live key must be the one `responder_cert` (or, for CA-direct signing, the configured issuer key) certifies. Live requests for one CA are signed one at a time, so the HSM's signing latency bounds that CA's nonce throughput. See [Nonce Policies](nonce-policies.md).

Seal keys are a separate matter: configured bundle seals are software P-256 keys (`seal_key` PKCS#8 file) whatever backend the OCSP signing key uses.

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
rotation_command  = "/usr/local/bin/renew-ocsp-cert.sh enterprise-issuing-01"
```

The signer checks the responder certificate before every signing pass, so the effective cadence is `batch_interval` — `check_interval_hours` is parsed but not used. When the certificate is within `renew_before_days` (default 7) of expiry, or already expired, hoike logs and runs `rotation_command` as `sh -c <command>` with no arguments, then re-reads the certificate. If it is still outside its validity window, the pass is refused rather than emitting responses nobody will trust. See [Key Rotation](key-rotation.md).

## CMS Seal

Each ahu bundle is sealed with a CMS `SignedData` signature (RFC 5652) that binds the manifest, index, and data regions. The seal key must be distinct from the OCSP signing key.

Production signing keys (`type = "file"` or `type = "pkcs11"`) require a **complete `seal_key` + `seal_cert` pair per CA**. A missing pair, or exactly one of the two, is a configuration error — there is no fallback to the OCSP signing key. Demo signing (`type = "demo"`) omits both and generates a **distinct ephemeral seal pair** for that signing pass (testing only, never pinned across generations).

```toml
[[ca]]
label     = "enterprise-issuing-01"
seal_key  = "/etc/hoike/keys/seal.p8"
seal_cert = "/etc/hoike/keys/seal.crt"   # PEM or DER
```

### Key separation

The seal key must be **cryptographically distinct** from the CA's OCSP signing key. ECDSA signers prove this at every signing pass by signing the domain-separated message `hoike:seal-ocsp-key-separation:v1`, which hoike verifies under the seal public key. The same key material reached via different paths or symlinks is rejected — the proof is over the key, not the file name. A failed proof fails the signing pass before anything is produced or published.

### Seal preflight

The `seal_key`/`seal_cert` pair is proven with a **real CMS preflight seal on every signing pass**, so a mismatched or expired replacement fails closed before publication. Seal certificates are accepted in PEM or DER; both are normalized on load.

When seal trust (`seal_trust_anchors`, `seal_signer_pins`, or `seal_authorizations`) is configured in `[storage]`, bundles without a valid seal are rejected at admission. See [Seal Trust Policy](./seal-trust.md).

## Urgent Revocation

When `urgent_revocation = true` (the default), the signer polls the revocation source for newly detected revocations every **300 seconds** and, upon detecting one, produces an **off-cycle bundle** immediately — without waiting for the next scheduled `batch_interval`. The off-cycle run emits a `signer_generation` audit event with `trigger = "urgent"`.

```toml
[[ca]]
urgent_revocation = true   # default
```

This is critical for high-security deployments where the standard batch interval creates an unacceptable revocation propagation delay. The off-cycle bundle reaches edges by whatever distribution you already use — a shared volume, `rsync`, an artifact store; edges pick it up on their next reload poll.

Set `urgent_revocation = false` only if your revocation SLA is satisfied by the regular batch interval.

## Bundle Identity

Every generation the signer produces carries its own `bundle_id`, a UUIDv7 assigned at production (added in 0.3.0; earlier bundles all carried the nil UUID). It appears in `ahu inspect`, in the `signer_generation` and `bundle_install*` [audit events](../security/audit-logging.md), in the `POST /api/admin/sign*` responses, in `GET /api/admin/bundles`, and in the [web UI](webui.md)'s bundle table. Quote it when correlating a signer pass with what an edge is serving — it is more precise than an epoch number, which only orders generations within a scope.

## On-Demand Signing

Besides the scheduled loop, an operator can produce a generation through the [admin API](../security/admin-api.md#signing-and-rotation-signer-or-combined-mode-only):

- `POST /api/admin/sign/{label}` — one CA
- `POST /api/admin/sign/all` — every CA (the all-CA route is `/sign/all`, not `/sign`)

Both share the background loop's signer mutex, so epoch derivation never races, and both return the new `bundle_id`.

## Completeness

The `completeness` field declares the signer's knowledge of the CA's revocation state:

| Value                      | Meaning                                                       |
|----------------------------|---------------------------------------------------------------|
| `authoritative-complete`   | Signer has full revocation knowledge (direct CA access)       |
| `partial`                  | CRL-only; may miss certificates not yet on the CRL            |

```toml
completeness = "authoritative-complete"
```

When set to `authoritative-complete`, a serial with no stored entry is provably never issued. On the live path, when the request carries a nonce, the signer signs a fresh RFC 6960 `certStatus: unknown` response for it on demand — a signed, checkable "never issued" answer. Keyless edges with `nonce_policy = "forward"` forward such requests to the scope's `forward_to` signer, which synthesizes the signed unknown. Downstream tooling can rely on this because the bundle's manifest asserts the population is complete, and the assertion is only stamped on a successful refresh.

When set to `partial`, a serial with no entry in the bundle is answered with the unsigned `unauthorized` error at serve time: the signer cannot assert `unknown` for a serial it cannot see, and it will never fabricate a `good`. The signed unknown is exclusive to `authoritative-complete` scopes.

### The good-serials trap

**A CRL-backed signer with no good-serial list can only answer `revoked` or `unauthorized`.** A CRL enumerates revocations, not issuances. There is no `good_serials` configuration key — only the `hoike sign --good-serials FILE` CLI flag, taking a file of hex serials — so a configured CRL-backed CA answers `unauthorized` for every valid certificate it has issued. Operators who see `unauthorized` for a certificate they know is good should check this first. Either pass `--good-serials` to a one-shot `hoike sign`, or use a directory source, which populates the [issuance mirror](../architecture/issuance-mirror.md).

A related trap: a revoked serial that also appears in `--good-serials` *with different zero-padding* (`0A` in the CRL, `000A` in your list) produces two entries with the same CertID. `hoike sign` writes that bundle without complaint; the server rejects it at load with `bundle error: duplicate entry key at index N: <hex>`. A byte-identical repeat is harmless — the revocation wins. Write good serials in the CA's own hex form (`openssl x509 -noout -serial`) and run `hoike check` on the bundle before it leaves the signer.

## Full Signer Example

```toml
[server]
mode   = "signer"
listen = "127.0.0.1:2560"

[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db   = "/var/lib/hoike/state"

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

- **Key protection:** The signer is the only component that touches private keys. Run it on a hardened host with restricted network access. In high-security deployments, consider an air-gapped signer that exports bundles to removable media (see [Air-Gap Deployments](./air-gap.md)).

- **Monitoring:** Watch `hoike_signer_generation_duration_seconds` (histogram) and `hoike_bundle_next_update_seconds` (gauge). Alert when `hoike_bundle_next_update_seconds` drops below a fraction of your outage budget; the shipped `HoikeBundleExpiringSoon` and `HoikeSignerGenerationSlow` rules are a starting point. Metrics need a build with the `metrics` feature (the published artifacts have it) and `server.metrics_listen`.

- **Mode check:** An unrecognised `server.mode` — a typo of `signer` included — is accepted and runs serving-only, so the signer never produces a generation. Read the `Mode:` line of `hoike check` (known issue C17; see [Configuration Reference](configuration.md#mode-validation)).

- **Backup:** The `state_db` directory contains epoch high-water marks used for [anti-rollback protection](./anti-rollback.md). Back it up — but never restore an old snapshot, as this could allow rollback attacks.

- **Scaling:** The signer does not need horizontal scaling — bundle production is inherently serial per CA. For multiple CAs, configure multiple `[[ca]]` sections in a single signer (see [Multi-CA Routing](./multi-ca.md)).
