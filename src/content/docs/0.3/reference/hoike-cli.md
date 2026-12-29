---
title: hoike CLI Reference
description: "The hoike binary is the main entry point for the OCSP responder.
  It provides six subcommands: serve, init-state, check, sign, import, and
  query."
slug: 0.3/reference/hoike-cli
---

The `hoike` binary is the main entry point for the OCSP responder. It
provides six subcommands: `serve`, `init-state`, `check`, `sign`, `import`,
and `query`.

## Global options

```
hoike [OPTIONS] <COMMAND>
```

| Option | Description |
|--------|-------------|
| `-h`, `--help` | Print help |
| `-V`, `--version` | Print the version (`hoike 0.3.0`). Added in 0.3.0. |

`--config` defaults to `hoike.toml` in the current directory on every subcommand that takes it; in practice, always pass it.

***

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
off-cycle when a new revocation is seen.

If gossip is enabled in the configuration, the server also starts a SWIM
protocol listener for fleet membership and generation announcements.
Gossip does not distribute bundles.

`serve` requires an initialized state directory (`hoike init-state`) and
holds its exclusive writer lock for the life of the process. It refuses a
configuration that needs a feature the binary was built without --
`admin_tls` or `metrics_tls` without `tls`, `metrics_listen` without
`metrics`.

### Example

```sh
hoike serve --config /etc/hoike/hoike.toml
```

***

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

***

## hoike check

Validate configuration and authenticate bundles without starting the
server or touching state.

```
hoike check --config <PATH>
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--config <PATH>` | No | `hoike.toml` | Path to the configuration file |

### Description

A read-only pre-flight check. It never creates or changes state and does
not take the writer lock, so it can run alongside a serving process.

1. **Configuration** -- parses the TOML (unknown keys are errors) and
   applies the same validation rules as `serve`.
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

Exit code 0 on success, non-zero on failure. Three things to know:

* It **fails until a bundle exists**, so it is a pre-flight check, not a
  liveness probe on a cold volume.
* It does **not** consult the anti-rollback store: whether a bundle's
  epoch would be accepted is decided at `serve` or `import` time
  ("Installation eligibility not checked").
* Run it with the binary you will deploy. The build checks depend on the
  features compiled in.

### Example

```sh
hoike check --config /etc/hoike/hoike.toml
```

```text
  Config:    OK (/etc/hoike/hoike.toml)
  Mode:      edge
  Listen:    0.0.0.0:2560
  Bundle:    /var/lib/hoike/bundles

  ── Transport / Trusted Channels (NIAP PPCA) ──
    None configured — the OCSP data plane on server.listen is the only channel, and it is plaintext by design (responses carry their own signatures and CMS seal).

  Bundle:    /var/lib/hoike/bundles/demo-ca.ahu
    Seal: authenticated (signer SHA-256: 2cfea351262015a2f46c7cd27b07ef92a6d0024f854004945cd7554766ebec21)
    Scope: f84b96e80da5aad9ae56c006606c4c8f8bf5136104f89be54284549fe5f7094e epoch=1 completeness=Partial
    Scope: 475cf41faf5fe480fda9969f6b9a2fbc2bfb31b9 epoch=1 completeness=Partial

  Bundles:   1
  Scopes:    2
  Entries:   6

  Read-only configuration and bundle authentication checks passed.
  Installation eligibility not checked.
```

***

## hoike sign

Produce a signed ahu bundle from a CRL and optional good-serials list.

```
hoike sign --ca <LABEL> --crl <FILE> [OPTIONS]
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--ca <LABEL>` | Yes | -- | CA scope label for the bundle |
| `--crl <FILE>` | Yes | -- | Path to the CRL file (PEM or DER) |
| `--issuer <FILE>` | Yes | -- | Issuer certificate (PEM or DER) for CertID computation. CRL sources require independent issuer authorization: the CRL signature must verify under this certificate |
| `--signing-key <FILE>` | \* | -- | PKCS#8 PEM/DER signing key. Mutually exclusive with `--demo-key`. |
| `--demo-key` | \* | false | Use an ephemeral key (testing only). Mutually exclusive with `--signing-key`. |
| `-o <FILE>` | No | `output.ahu` | Output bundle file path |
| `--sig-alg <ALG>` | No | `ecdsa-p256` | Signature algorithm (see below) |
| `--certid-compat <MODE>` | No | `dual` | CertID hash compatibility mode (see below) |
| `--epoch <N>` | No | `1` | Epoch number for anti-rollback |
| `--good-serials <FILE>` | No | -- | File of hex serial numbers to mark as good |
| `--issuer-name-b64 <B64>` | No | derived from `--issuer` | Base64-encoded DER issuer name for correct CertID hashes |
| `--issuer-key-b64 <B64>` | No | derived from `--issuer` | Base64-encoded issuer public key bytes |
| `--seal-key <FILE>` | No | -- | PKCS#8 PEM/DER seal key (ECDSA P-256; since 0.3.2 also ML-DSA or RSA), paired with `--seal-cert` or omitted entirely. Required for production signing keys; must be distinct from the signing key |
| `--seal-cert <FILE>` | No | -- | PEM or DER seal certificate matching `--seal-key` |
| `--seal-alg <ALG>` | No | from the key | Since 0.3.2. Seal algorithm for an RSA `--seal-key`: `rsa-pss-sha256` (default), `rsa-pss-sha384\|512` or `rsa-pkcs1-sha256\|384\|512`. Requires `--seal-key` |
| `--dual-alg <ALG>` | No | -- | Produce a dual-algorithm bundle alongside `--sig-alg` (e.g., `ml-dsa-87`) |
| `--pq-signing-key <FILE>` | No | -- | PKCS#8 PEM/DER PQ signing key file (required with `--dual-alg`) |

\* One of `--signing-key` or `--demo-key` is required. hoike refuses to sign without an explicit key source.

The seal key and seal certificate are a paired choice: exactly one of the
two is an error, and reusing the OCSP signing key as the seal key is
rejected (the ECDSA signer proves separation by signing a
domain-separated message verified under the seal public key). Production
signing keys (file or PKCS#11) require a complete seal pair; `--demo-key`
generates a distinct ephemeral seal pair instead.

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
[Signature Algorithms and Crypto Policy](/0.3/deploy/crypto-policy/).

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

Certificates listed here are marked as **good** in the OCSP responses.
Certificates found in the CRL are marked as **revoked**. Certificates in
neither list produce no bundle entry; serving nodes answer them per their
miss handling (see the [Request Path](/0.3/evaluate/request-path/)).
Blank lines and lines starting with `#` are ignored.

Without this file, a CRL-backed bundle holds revoked entries only and
answers `unauthorized` for every valid certificate. There is no
configuration-file equivalent: `--good-serials` exists only on this
command.

> **Known issue.** If a serial is on the CRL and also in this file, the
> revocation wins -- as long as the two are byte-identical. A revoked
> serial repeated here with different zero-padding (`0A` vs `000A`) is
> emitted as a second entry for the same CertID: `hoike sign` exits 0 and
> the bundle is then rejected at load with `duplicate entry key`. Use the
> CA's own hex form, and run `hoike check` against the bundle before it
> leaves the signer.
>
> **Fixed on `main`, not yet released.** There a serial is read as a number,
> so `0A`, `000A`, `0x0a` and `00:0a` are one entry, signed as revoked, and
> `hoike sign` prints how many good serials were already revoked. A line
> that is not a hexadecimal serial of at most 20 octets is an error naming
> the file and line; 0.3.2 and earlier skip it with a warning.

### Epoch numbering

The epoch is a monotonically increasing integer that prevents rollback
attacks. Serving nodes refuse a bundle whose epoch is not greater than the
recorded high-water mark for the CA (an equal epoch is accepted only for an
identical generation, such as a restart replay).

`hoike sign` is offline: it reads no serving state and writes none. There
is no auto-increment -- `--epoch` defaults to `1`, and the operator
supplies the next epoch for the CA explicitly when producing successive
generations. (A signer running under `hoike serve` derives the next epoch
itself.)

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

***

## hoike import

Install a bundle from a file, offline. This is the installation path for
air-gap and enclave deployments.

```
hoike import --bundle <PATH> --ca <LABEL> --config <PATH>
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--bundle <PATH>` | Yes | -- | Path to the ahu bundle file to install |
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

### Example

```sh
hoike import --bundle /mnt/usb/enterprise.ahu \
  --ca enterprise-issuing-01 \
  --config /etc/hoike/hoike.toml
```

***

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
| `--cert <FILE>` | \* | -- | The certificate to ask about (PEM or DER). Supplies the serial number, and is cross-checked against `--issuer`. *Added in 0.3.0.* |
| `--issuer <FILE>` | † | -- | The issuing CA certificate (PEM or DER). Supplies both issuer hashes. *Added in 0.3.0.* |
| `--serial <HEX>` | \* | -- | Hex-encoded serial number; not needed with `--cert` |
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
