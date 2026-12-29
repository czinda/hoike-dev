---
title: "hoike CLI Reference"
description: "The hoike binary is the main entry point for the OCSP responder. It provides seven subcommands: serve, init-state, check, sign, import, query, and audit."
---

The `hoike` binary is the main entry point for the OCSP responder. It
provides seven subcommands: `serve`, `init-state`, `check`, `sign`, `import`,
`query`, and `audit` (added in 0.4.0). The exact `--help` text of each is on
[Command-line help](/reference/cli-help/).

## Global options

```
hoike [OPTIONS] <COMMAND>
```

| Option | Description |
|--------|-------------|
| `-h`, `--help` | Print help |
| `-V`, `--version` | Print the version (`hoike 0.3.0`). Added in 0.3.0. |

`--config` defaults to `hoike.toml` in the current directory on every subcommand that takes it; in practice, always pass it.

---

## hoike serve

Start the OCSP responder server.

```
hoike serve --config <PATH>
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--config <PATH>` | No | `hoike.toml` | Path to the configuration file |

### Description

Starts the axum-based HTTP server that serves pre-signed OCSP responses
from loaded ahu bundles. The server operates in the mode specified in the
configuration file (`edge`, `signer`, or `combined`).

In **edge mode**, the server loads bundle files into memory and serves
responses at memory-read speed with no cryptographic work at request time.

In **signer** and **combined** mode it also runs the signer loop, producing
a new generation every `batch_interval` and, with `urgent_revocation`,
off-cycle when a new revocation is seen. Before the first pass it runs the
same signing-material preflight as `hoike check`.

Since 0.4.0:

- A **combined** node whose first signing pass fails keeps serving. It
  prints `Initial signer pass failed: …` and `Continuing in combined mode`,
  serves the generation it has, and retries at the next `batch_interval`.
  0.3.2 and earlier exited there. A `signer` still exits, as does a combined
  node with no loadable generation. A supervisor that relied on the exit to
  notice a failed first pass must watch
  `hoike_signer_generation_failures_total` or the
  `signer_generation_failed` audit event instead.
- With `signer.standby = true` the node loads and checks its signing
  material, follows its bundle directory as an edge does, and signs nothing
  until `POST /api/admin/signer/activate`. With `[signer.lease]` it signs
  only while it holds the lease. See
  [Configuration Reference](/reference/configuration/#signer).
- With `[audit] path` the node opens the audit file after it takes the
  state directory's lock, and does not start if it cannot open it.
- With `server.health_listen` it serves `GET /healthz` and `GET /readyz` on
  that listener.

If gossip is enabled in the configuration, the server also starts a SWIM
protocol listener for fleet membership and generation announcements.
Gossip carries no certificate status and no bundle. Since 0.4.0 a node with
`[gossip.pull]` enabled fetches the bundle an announcement names over
HTTP(S) and admits it as `hoike import` would; without it, bundles are
delivered as files, as before.

`serve` requires an initialized state directory (`hoike init-state`) and
holds its exclusive writer lock for the life of the process. It refuses a
configuration that needs a feature the binary was built without --
`admin_tls` or `metrics_tls` without `tls`, `metrics_listen` without
`metrics`.

### Example

```sh
hoike serve --config /etc/hoike/hoike.toml
```

---

## hoike init-state

Initialize a fresh state directory.

```
hoike init-state --config <PATH>
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--config <PATH>` | No | `hoike.toml` | Path to the configuration file |

### Description

One-time bootstrap for the state directory. `hoike serve` never creates
state implicitly: on a fresh deployment, run `hoike init-state` once
before the first `hoike serve`.

Initialization is the operator's acknowledgment that the directory is new.
Existing state or recovery material in the directory is refused, and there
is no `--force` reset -- to recover a lost state directory, restore the
anti-rollback marks and bundle snapshots together. The command holds the
state directory's exclusive writer lock while initializing, so it cannot
race a concurrent writer.

### Example

```sh
hoike init-state --config /etc/hoike/hoike.toml
```

---

## hoike check

Validate configuration and authenticate bundles without starting the
server or touching state.

```
hoike check --config <PATH> [--online]
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--config <PATH>` | No | `hoike.toml` | Path to the configuration file |
| `--online` | No | false | Since 0.4.0. Also contact outside services: fetch each CRL configured by `url` and verify it, and print each CA's signer lease row. Nothing is written. |

### Description

A read-only pre-flight check. It never creates or changes state and does
not take the writer lock, so it can run alongside a serving process.

1. **Configuration** -- parses the TOML (unknown keys are errors) and
   applies the same validation rules as `serve`. Since 0.4.0 the `Mode:`
   line says what the mode implies (`produces bundles: yes` or
   `produces bundles: no, holds no signing key`), and an unrecognised
   `server.mode` is an error here.
2. **Build and transport** -- refuses a configuration this binary cannot
   honour: `admin_tls` or `metrics_tls` in a build without `tls`,
   `metrics_listen` in a build without `metrics`. These are reported under
   a `Build/transport:` label.
3. **Trusted channels** -- reports the effective posture of every
   management and inter-component channel (admin listener, metrics
   listener, directory source, forwarding, gossip authentication mode and
   whether unsigned gossip frames are accepted). When there are none it
   says so explicitly:
   `None configured — the OCSP data plane on server.listen is the only
   channel, and it is plaintext by design`.
4. **Bundles** -- for each configured `[[ca]]`, loads
   `bundle_dir/<label>.ahu` (or the CA's `bundle_file`) and authenticates
   its CMS seal under the configured trust policy, reporting the signer
   fingerprint and each scope's epoch and completeness. A missing or
   rejected bundle is reported with the path that was looked for.

Without `--online` the check contacts nothing outside the host. It does not
read the revocation source.

Since 0.3.2 two things are added. The bundle line names the seal
algorithm, as in `Seal: authenticated (ecdsa-p256, signer SHA-256: …)`. And
on a signer, each CA with a `seal_key` gets a seal-key check: the key is
loaded, a seal is made and verified against `seal_cert`, and `[crypto]
policy` is applied. A failure there makes `hoike check` exit non-zero. It
also warns when `sig_alg` is ML-DSA and the seal key is classical.

```text
  ── Seal Key (enterprise-ca) ──
    seal_alg:  rsa-pss-sha384
    Key:       rsa (3072 bits)
    Signer SHA-256: …
    Policy:    cnsa-1.0 — allowed
    Self-test: seal made and verified against seal_cert
    Status:    OK
```

Since 0.4.0 the check covers more of what the first signing pass and the
new settings depend on. Each of these is printed only where it applies:

- **Signing material** -- on a signer or combined node, each CA's signing
  key (file, PKCS#11 or demo) is loaded the way the first pass loads it:
  `[crypto]` policy is applied to `sig_alg` and `certid_compat`,
  `responder_cert` is checked against the key, and the live-nonce signer is
  loaded. A failure exits 1 with the message `hoike serve` would stop with.
  0.3.2 and earlier did not load a file signing key here, so a policy
  violation or a key that did not match `sig_alg` passed the check and
  failed at the restart.
- **Expiry check** -- for a CA with a `responder_cert`, how often the
  certificate's expiry is checked, from `key_rotation.check_interval_hours`
  and `batch_interval`.
- **Signer role** -- whether the node starts active or as a standby
  (`Start: STANDBY`), whether a second signer can be detected
  (`on_foreign_signer`, or `NOT DETECTED` when gossip is off), whether
  generations are chained, and the signing thread count.
- **Signer lease** -- the backend, this node's holder name, the TTL and
  margin, and the channel to the lease database. `--online` adds each CA's
  row.
- **CRL by URL** -- for a CRL source with `url`: the URL, TLS trust or
  directory transport and bind, the limits, and the cached CRL's remaining
  validity. Offline, a missing or expired cache is reported and is not a
  failure. With `--online` the CRL is fetched and verified, and one that
  cannot be fetched or does not verify is a failure.
- **Audit** -- where audit records go, the public key checkpoints will be
  signed with, and whether records also go to journald. `journal = true`
  with no journald socket is a failure.
- **Health** -- the `health_listen` address.
- **Publish / Pull** -- whether bundles are served at `/.well-known/ahu/`
  and under which announced URL, and which hosts announced generations are
  fetched from. It warns when pull is on and no seal trust is configured,
  because every pulled bundle would be refused.
- **SQL mirror channel** -- the channel each PostgreSQL or MariaDB issuance
  mirror would use, when run with the signer's environment.

```text
  ── Signing Material (enterprise-ca) ──
    Policy:    …
    sig_alg:   ecdsa-p256 — allowed
    Key:       … — loaded (… provider)
    CertID:    dual — allowed
    Responder cert: certifies the signing key
    Live nonce: off
    Status:    OK
```

Exit code 0 on success, non-zero on failure. Three things to know:

- It **fails until a bundle exists**, so it is a pre-flight check, not a
  liveness probe on a cold volume.
- It does **not** consult the anti-rollback store: whether a bundle's
  epoch would be accepted is decided at `serve` or `import` time
  ("Installation eligibility not checked").
- Run it with the binary you will deploy. The build checks depend on the
  features compiled in.

### Example

```sh
hoike check --config /etc/hoike/hoike.toml
```

```text
  Config:    OK (/etc/hoike/hoike.toml)
  Mode:      edge (produces bundles: no, holds no signing key)
  Listen:    0.0.0.0:2560
  Bundle:    /var/lib/hoike/bundles

  ── Transport / Trusted Channels (NIAP PPCA) ──
    None configured — the OCSP data plane on server.listen is the only channel, and it is plaintext by design (responses carry their own signatures and CMS seal).
    Audit:     on the diagnostic stream only; no [audit] file, nothing to verify

  Bundle:    /var/lib/hoike/bundles/demo-ca.ahu
    Seal: authenticated (ecdsa-p256, signer SHA-256: 2cfea351262015a2f46c7cd27b07ef92a6d0024f854004945cd7554766ebec21)
    Scope: f84b96e80da5aad9ae56c006606c4c8f8bf5136104f89be54284549fe5f7094e epoch=1 completeness=Partial
    Scope: 475cf41faf5fe480fda9969f6b9a2fbc2bfb31b9 epoch=1 completeness=Partial

  Bundles:   1
  Scopes:    2
  Entries:   6

  Read-only configuration and bundle authentication checks passed.
  Installation eligibility not checked.
```

---

## hoike sign

Produce a signed ahu bundle. The command has two forms:

```
hoike sign --ca <LABEL> (--crl <FILE> | --crl-url <URL>) [OPTIONS]
hoike sign --config <PATH> [--ca <LABEL>] [--delta-out <FILE>]
```

The first form builds one bundle from a CRL and an optional good-serials
list, with everything given on the command line. The second form, added in
0.4.0, runs one signing pass from a signer's configuration and exits; see
[One pass from a configuration](#one-pass-from-a-configuration---config).
The two cannot be combined: with `--config`, only `--ca` and `--delta-out`
are accepted.

### Options

The options of the form without a configuration:

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--ca <LABEL>` | Yes | -- | CA scope label for the bundle |
| `--crl <FILE>` | † | -- | Path to the CRL file (PEM or DER). Mutually exclusive with `--crl-url`. |
| `--crl-url <URL>` | † | -- | Since 0.4.0. Fetch the CRL from this URL instead of a file: `http://`, `https://`, or (in a build with `dogtag-sync`) an `ldap://` or `ldaps://` URL read anonymously over TLS. One fetch, 30-second limit, no cache. |
| `--issuer <FILE>` | Yes | -- | Issuer certificate (PEM or DER) for CertID computation. CRL sources require independent issuer authorization: the CRL signature must verify under this certificate |
| `--signing-key <FILE>` | * | -- | PKCS#8 PEM/DER signing key. Mutually exclusive with `--demo-key`. |
| `--demo-key` | * | false | Use an ephemeral key (testing only). Mutually exclusive with `--signing-key`. |
| `-o <FILE>` | No | `output.ahu` | Output bundle file path |
| `--sig-alg <ALG>` | No | `ecdsa-p256` | Signature algorithm (see below) |
| `--certid-compat <MODE>` | No | `dual` | CertID hash compatibility mode (see below) |
| `--epoch <N>` | No | `1` | Epoch number for anti-rollback |
| `--good-serials <FILE>` | No | -- | File of hex serial numbers to mark as good, one per line. See [Good-serials file format](#good-serials-file-format). |
| `--issuer-name-b64 <B64>` | No | derived from `--issuer` | Base64-encoded DER issuer name for correct CertID hashes |
| `--issuer-key-b64 <B64>` | No | derived from `--issuer` | Base64-encoded issuer public key bytes |
| `--seal-key <FILE>` | No | -- | PKCS#8 PEM/DER seal key (ECDSA P-256; since 0.3.2 also ML-DSA or RSA), paired with `--seal-cert` or omitted entirely. Required for production signing keys; must be distinct from the signing key |
| `--seal-cert <FILE>` | No | -- | PEM or DER seal certificate matching `--seal-key` |
| `--seal-alg <ALG>` | No | from the key | Since 0.3.2. Seal algorithm for an RSA `--seal-key`: `rsa-pss-sha256` (default), `rsa-pss-sha384\|512` or `rsa-pkcs1-sha256\|384\|512`. Requires `--seal-key` |
| `--dual-alg <ALG>` | No | -- | Produce a dual-algorithm bundle alongside `--sig-alg` (e.g., `ml-dsa-87`) |
| `--pq-signing-key <FILE>` | No | -- | PKCS#8 PEM/DER PQ signing key file (required with `--dual-alg`) |

\* One of `--signing-key` or `--demo-key` is required. hoike refuses to sign without an explicit key source.
† One of `--crl` or `--crl-url` is required.

The seal key and seal certificate are a paired choice: exactly one of the
two is an error, and reusing the OCSP signing key as the seal key is
rejected (the ECDSA signer proves separation by signing a
domain-separated message verified under the seal public key). Production
signing keys (file or PKCS#11) require a complete seal pair; `--demo-key`
generates a distinct ephemeral seal pair instead.

### One pass from a configuration (`--config`)

Since 0.4.0.

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--config <PATH>` | Yes | -- | A signer or combined configuration. Runs the pass a running signer runs and exits. |
| `--ca <LABEL>` | No | every CA that has a source | Sign this CA only. It then depends on no other CA. |
| `--delta-out <FILE>` | No | -- | Also write the delta from the generation held before the pass to the one it produced. Needs exactly one CA: name it with `--ca` when more than one has a source. |

The pass takes its sources, keys and settings from the configuration and
numbers the generation from the state directory, as a running signer does.
`incremental_signing` applies as it does there. It is for a signing host
that is not left running.

- The generation is installed the way `hoike import` installs a bundle,
  authenticated against the node's own trust policy. The signer must
  therefore pin its own seal certificate, and a generation the node refuses
  is a failed pass that leaves the bundle directory and the state as they
  were.
- The command holds the state directory's writer lock, so it fails while
  `hoike serve` is running there.
- It refuses a configuration whose `server.mode` does not sign, and one
  with `signer.standby` or `[signer.lease]`: only a running node can take
  its turn that way.
- With `[audit]`, the pass is recorded in the audit file
  (`audit_log_opened` with `command = "sign"`, then `signer_generation`
  with `trigger = "command"`), and a checkpoint is signed if there is a
  key. A pass that cannot open the audit file does not sign.
- The pass **replaces** the file `--delta-out` names. It does not start if
  something other than a delta is there, or if the path is the CA's bundle.
  It removes the file as soon as it holds the state directory, so afterwards
  the file is that pass's delta or it is not there.

Together with [`ahu delta`](/reference/ahu-cli/#ahu-delta) this carries a
later generation to an air-gapped edge as only what changed. A delta between
two whole generations is larger than the bundle: the saving needs
`incremental_signing` and passes less than half a response's validity apart.
See [Air-Gap Deployments](/deploy/air-gap/).

```sh
hoike sign --config /etc/hoike/hoike.toml \
  --ca enterprise-issuing-01 \
  --delta-out /srv/transfer/enterprise-issuing-01.delta.ahu
```

### Signature algorithms (`--sig-alg`)

| Value | Algorithm | Key type |
|-------|-----------|----------|
| `ecdsa-p256` | ECDSA with P-256/SHA-256 | EC P-256 |
| `ml-dsa-44` | ML-DSA-44 (FIPS 204) | ML-DSA-44 |
| `ml-dsa-65` | ML-DSA-65 (FIPS 204) | ML-DSA-65 |
| `ml-dsa-87` | ML-DSA-87 (FIPS 204) | ML-DSA-87 |

The ML-DSA algorithms provide post-quantum signing. Use these when your
PKI deployment requires quantum-resistant certificate status.

**0.3.1** also accepts `ecdsa-p384`,
`ecdsa-p521`, `rsa-pkcs1-sha256`, `-sha384`, `-sha512` and `rsa-pss-sha256`,
`-sha384`, `-sha512`. The key file's type must match (`key/algorithm
mismatch` otherwise), and RSA and the larger curves need `--signing-key`:
`--demo-key` supports only `ecdsa-p256` and ML-DSA. From the same release,
`hoike check` probes each PKCS#11 signing key on its token. See
[Signature Algorithms and Crypto Policy](/deploy/crypto-policy/).

### CertID compatibility (`--certid-compat`)

| Value | Behavior |
|-------|----------|
| `dual` | Produce both SHA-256 and SHA-1 CertID entries for each certificate. Maximizes client compatibility. |
| `sha256` | SHA-256 CertID entries only. Standards-compliant but may not work with older clients. |
| `sha1` | SHA-1 CertID entries only. Legacy compatibility mode. |

### Good-serials file format

A plain text file with one hex-encoded serial number per line:

```
01A3F2
01A3F3
01B7C0
```

A serial is read as a number, so `0A`, `000A`, `0x0a` and `00:0a` are one
serial and one entry.

Certificates listed here are marked as **good** in the OCSP responses.
Certificates found in the CRL are marked as **revoked**. Certificates in
neither list produce no bundle entry; serving nodes answer them per their
miss handling (see the [Request Path](/evaluate/request-path/)).
Blank lines and lines starting with `#` are ignored.

Without this file, a CRL-backed bundle holds revoked entries only and
answers `unauthorized` for every valid certificate. There is no
configuration-file equivalent: `--good-serials` exists only on this
command.

If a serial is on the CRL and also in this file, the revocation wins
however the two are written: the certificate is signed once, as revoked,
and `hoike sign` prints how many serials in the file were already revoked.

A line that is not a hexadecimal serial of at most 20 octets stops
`hoike sign` with the file and line number, and nothing is written.

> **Upgrading from 0.3.2 or earlier.** Those releases skipped an unreadable
> line with a warning, which left that certificate answering
> `unauthorized`; a script that relied on the skip now fails. They also
> compared serials byte for byte, so a revoked serial repeated here with
> different zero-padding (`0A` vs `000A`) produced a bundle with a
> duplicate entry key that readers refused at load. See
> [Release Notes](/project/release-notes/#040--2026-12-28).

### Epoch numbering

The epoch is a monotonically increasing integer that prevents rollback
attacks. Serving nodes refuse a bundle whose epoch is not greater than the
recorded high-water mark for the CA (an equal epoch is accepted only for an
identical generation, such as a restart replay).

`hoike sign` is offline: it reads no serving state and writes none. There
is no auto-increment -- `--epoch` defaults to `1`, and the operator
supplies the next epoch for the CA explicitly when producing successive
generations. (A signer running under `hoike serve`, and a pass run with
`hoike sign --config`, derive the next epoch from the state directory.)

### Bundle identity

Every bundle `hoike sign` produces is assigned a fresh UUIDv7 `bundle_id`,
shown by `ahu inspect`. Signing the same inputs twice yields two bundles
with different IDs.

### Example

```sh
# Production (with PKCS#8 key files and a seal pair)
hoike sign \
  --ca enterprise-issuing-01 \
  --crl /var/lib/pki/ca.crl \
  --issuer /var/lib/pki/ca.crt \
  --signing-key /etc/pki/ocsp-signer.key \
  --seal-key /etc/pki/ocsp-seal.key \
  --seal-cert /etc/pki/ocsp-seal.crt \
  --good-serials /var/lib/pki/good-serials.txt \
  --sig-alg ecdsa-p256 \
  --certid-compat dual \
  --epoch 42 \
  -o /var/lib/hoike/bundles/enterprise.ahu

# Testing (with demo key and ephemeral seal pair)
hoike sign \
  --ca test-ca \
  --crl test.crl \
  --issuer test-ca.crt \
  --demo-key \
  -o test.ahu
```

---

## hoike import

Install a bundle from a file, offline. This is the installation path for
air-gap and enclave deployments. Since 0.4.0 the file may also be a delta
that names the bundle it produces (`<label>.delta.ahu`).

```
hoike import --bundle <PATH> --ca <LABEL> --config <PATH>
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--bundle <PATH>` | Yes | -- | Path to the ahu bundle file to install: a full bundle or, since 0.4.0, a delta from the generation this node holds |
| `--ca <LABEL>` | Yes | -- | Configured CA label whose destination to install into |
| `--config <PATH>` | No | `hoike.toml` | Path to the configuration file (determines the CA destination and state directory) |

### Description

Offline, authenticated, recoverable installation. The import:

1. Verifies the bundle seal and integrity against the configured seal
   trust
2. Checks anti-rollback (epoch) and chain continuity for the CA scope
3. Reads the source bundle once and takes an immutable snapshot
4. Atomically commits the state descriptor and publishes the bundle at
   the CA's destination path

Import is offline by design: it holds the state directory's exclusive
writer lock for the full installation, so it fails promptly while a server
holds the same lock -- stop the writer process first. There is no
`--force`; recovery means restoring the state marks and snapshots
together.

Given a delta, the import rebuilds the full bundle from the delta and the
generation the node holds -- byte for byte the bundle the signer wrote, or
the attempt fails -- and admits that bundle through the same four steps.
A delta applies only to the generation immediately before it: if the node
does not hold the delta's base, `hoike import` says so and exits non-zero,
and the node needs the full bundle. `hoike import` does not write the
`[audit]` file; its `bundle_install` records are in the command's own log
output only.

### Example

```sh
hoike import --bundle /mnt/usb/enterprise.ahu \
  --ca enterprise-issuing-01 \
  --config /etc/hoike/hoike.toml
```

---

## hoike query

Query a running OCSP responder, with optional algorithm preference
negotiation.

```
hoike query --url <URL> --cert <FILE> --issuer <FILE> [OPTIONS]
hoike query --url <URL> --serial <HEX> --issuer <FILE> [OPTIONS]
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--url <URL>` | Yes | -- | Responder URL (e.g., `http://localhost:2560`) |
| `--cert <FILE>` | * | -- | The certificate to ask about (PEM or DER). Supplies the serial number, and is cross-checked against `--issuer`. *Added in 0.3.0.* |
| `--issuer <FILE>` | † | -- | The issuing CA certificate (PEM or DER). Supplies both issuer hashes. *Added in 0.3.0.* |
| `--serial <HEX>` | * | -- | Hex-encoded serial number; not needed with `--cert` |
| `--issuer-name-b64 <B64>` | † | -- | Base64-encoded DER issuer name, pre-extracted. Prefer `--issuer`. |
| `--issuer-key-b64 <B64>` | † | -- | Base64-encoded issuer public key bytes, pre-extracted. Prefer `--issuer`. |
| `--prefer <ALGS>` | No | -- | Comma-separated preferred algorithms (e.g., `ml-dsa-87,ecdsa-p256`) |

\* One of `--cert` or `--serial`. † Either `--issuer`, or both
`--issuer-name-b64` and `--issuer-key-b64`.

### Description

Builds an OCSP request, sends it to the responder, and prints the parsed
response: HTTP status, OCSP response status, signature algorithm, and the
per-response certificate status (**GOOD** / **REVOKED** / **UNKNOWN**).

With `--issuer`, the issuer hashes are derived with the same rules the
signer uses -- the issuing certificate's subject DER and the raw bits of
its SPKI key -- and the derived SHA-256 issuer name and key hashes are
printed before the request is sent. They are the values `ahu inspect`
shows for the bundle's CA scope, so a query that comes back `unauthorized`
can be diagnosed by comparing the two.

With both `--cert` and `--issuer`, the pair is checked first. If the
issuer did not issue the certificate the query is refused, with the two
names, rather than sent to a responder that could only answer
`unauthorized`.

The pre-extracted base64 flags remain for cases with no issuer certificate
at hand. They produce a byte-identical CertID.

When `--prefer` is specified, the request includes an RFC 6960 §4.4.7.1
`PreferredSignatureAlgorithms` extension built from the comma-separated
algorithm list. This is used to test dual-algorithm bundle negotiation --
requesting `ml-dsa-87` from a responder serving a dual-algorithm bundle
returns the ML-DSA response.

### Example

```sh
# Ask about a certificate
hoike query \
  --url http://localhost:2560 \
  --cert /etc/pki/leaf.pem \
  --issuer /etc/pki/ca.pem

# Ask about a serial with no certificate at hand
hoike query --url http://localhost:2560 --serial 0A1B2C --issuer /etc/pki/ca.pem

# Query with post-quantum preference
hoike query \
  --url http://localhost:2560 \
  --cert /etc/pki/leaf.pem \
  --issuer /etc/pki/ca.pem \
  --prefer ml-dsa-87
```

```text
Sending OCSP request to http://localhost:2560
  Serial:    28AB08A357ADD0AAF564525D12DB54DA740A4788
  Issuer name hash (SHA-256): 0df513e0fb8843980f1bc3e3259a6720da9e74f77d172e880e26e4d86666bf86
  Issuer key hash  (SHA-256): f84b96e80da5aad9ae56c006606c4c8f8bf5136104f89be54284549fe5f7094e
  Request:   115 bytes

── Response ──
  HTTP status: 200 OK
  Body size:   436 bytes
  OCSP status: Successful
  Algorithm:   ecdsa-p256-sha256
  Signature:   71 bytes
  Responses:   2
    [0] Status: GOOD
    [1] Status: GOOD
```

---

## hoike audit

Work with the audit file written under `[audit] path`. Added in 0.4.0. It
has one subcommand, `verify`.

```
hoike audit verify <FILES>... [--expect-head <SEQ:DIGEST>] [--checkpoint-key <FILE>]...
```

### Arguments

| Argument | Description |
|----------|-------------|
| `<FILES>...` | One or more audit files, oldest first (a rotated log: `audit.jsonl.1 audit.jsonl`) |

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--expect-head <SEQ:DIGEST>` | No | -- | The sequence number and digest of the last record, as an earlier run printed them on its `head:` line, held somewhere the file's writers cannot reach. The files must contain that record. |
| `--checkpoint-key <FILE>` | No | -- | The public half of the node's `[audit] checkpoint_key` (PEM or DER, as `openssl pkey -pubout` writes it). Every checkpoint must be signed by it and there must be at least one. May be repeated, for a key that was replaced. |

### Description

With `[audit] path` set, a node appends every audit event to a file as one
JSON record per line. Each record carries a sequence number (`seq`) and the
SHA-256 of the line before (`prev`), and the chain continues across restarts
and across rotation by rename. `hoike audit verify` reads the files, needs
no configuration and no running server, and reports the file and line after
any record that was changed, removed or inserted.

```sh
hoike audit verify /var/log/hoike/audit.jsonl
```

```text
records:  1841 (sequence 1 to 1841)
head:     1841:5b0e…c41a
result:   the chain holds
```

| Exit code | Meaning |
|-----------|---------|
| 0 | The chain holds, and every check that was asked for passed |
| 1 | One or more faults: a broken chain, an `--expect-head` record that is not in the files, or `--checkpoint-key` given and no checkpoint signed by it |
| 2 | A file or checkpoint key could not be read, or `--expect-head` is not `SEQ:DIGEST` |

What each option adds:

- **The chain alone does not protect the end of the file.** Someone who can
  write the file can cut records off the end, or write the whole file again
  with a new chain, and a plain `verify` passes it. Copy the `head:` line
  off the host on a schedule and check a later capture with
  `--expect-head`; that fails if the record, exactly as it was, is no
  longer in the file.
- With `--checkpoint-key`, every `audit_checkpoint` record must be signed
  by the given key. The output gains a `signed:` line saying how far the
  signatures reach: records after the last checkpoint are not signed for,
  and a file cut back to an earlier checkpoint still verifies. Without the
  option, checkpoints are counted and not judged.
- A newer file given without the older one verifies with a note that it
  starts mid-chain; records before its first sequence number were not
  checked.

The checkpoint key is a file the node reads: someone who can run as the
service account, or as root, can read it and sign a rewritten file. Rotate
the audit file by rename (logrotate `create`); `copytruncate` breaks the
chain. See [Audit Logging](/operate/audit-logging/) and the
[`[audit]` settings](/reference/configuration/#audit).

### Example

```sh
# A rotated set, oldest first
hoike audit verify /var/log/hoike/audit.jsonl.1 /var/log/hoike/audit.jsonl

# Against a head kept off the host
hoike audit verify --expect-head 1841:5b0e…c41a /var/log/hoike/audit.jsonl

# Requiring signed checkpoints
hoike audit verify --checkpoint-key audit-checkpoint.pub.pem /var/log/hoike/audit.jsonl
```
