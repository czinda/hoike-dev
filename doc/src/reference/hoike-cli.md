# hoike CLI Reference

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
| `-V`, `--version` | Print the version and exit |

`hoike --version` prints the binary's name and workspace version, for
example (a build from current `main`):

```
$ hoike --version
hoike 0.3.1
```

The string comes from the crate version, so a released binary or container
image can say what it is (software identification, FPT_IDV_EXT.1). The
flag was added in 0.3.0; earlier builds fail with
`error: unexpected argument '--version' found`.

Every subcommand that takes `--config` defaults to `hoike.toml` in the
current directory when the flag is omitted.

---

## hoike serve

Start the OCSP responder server.

```
hoike serve --config <PATH>
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--config <PATH>` | No | `hoike.toml` | Path to the `hoike.toml` configuration file |

### Description

Starts the axum-based HTTP server that serves pre-signed OCSP responses
from loaded ahu bundles. The server operates in the mode specified in the
configuration file (`edge`, `signer`, or `combined`).

In **edge mode**, the server loads bundle files into memory and serves
responses at memory-read speed with no cryptographic work at request time.

If gossip is enabled in the configuration, the server also starts a SWIM
protocol listener for fleet coordination and bundle distribution.

`serve` requires an initialized state directory (see `hoike init-state`)
and holds its exclusive writer lock for the life of the process.

Before binding any listener, `serve` checks the configuration against the
features the binary was built with. A configured `admin_tls` or
`metrics_tls` without the `tls` feature, or a configured
`metrics_listen` without the `metrics` feature, is a configuration error
and the server does not start. (Before 0.3.0 a `metrics_listen` in a build
without `metrics` bound the port and answered every scrape with HTTP 503.)

In `signer` and `combined` mode, each CA whose signing key is held in
PKCS#11 is probed at startup exactly as `hoike check` probes it (see
below); if the token cannot serve the configuration, `serve` prints
`PKCS#11 signing key check failed for <label>: ...` and exits 1 rather
than starting. (Startup probing is 0.3.1 behavior.)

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
| `--config <PATH>` | No | `hoike.toml` | Path to the `hoike.toml` configuration file |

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

Validate configuration, bundles, and connectivity without starting the
server.

```
hoike check --config <PATH>
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--config <PATH>` | No | `hoike.toml` | Path to the `hoike.toml` configuration file |

### Description

Performs a read-only pre-flight check. It never creates state, changes
rollback marks, or installs snapshots. In order:

1. **Config parsing** -- validates the TOML configuration syntax and
   structure, then prints the `Mode:`, `Listen:` and `Bundle:` lines.
2. **Build/transport** -- checks the configuration against the features
   this binary was built with, listener pairing (`admin_tls` requires
   `admin_listen`, `metrics_tls` requires `metrics_listen`) and the
   mode's requirements. A failure is reported as
   `Build/transport: FAIL — ...` (before 0.3.0 it was mislabelled
   `Mode: FAIL`). A configured `metrics_listen` in a build without the
   `metrics` feature fails here with `metrics_listen configured but this
   binary was built without the metrics feature; rebuild with --features
   metrics or remove metrics_listen`.
3. **Responder certificates** -- for each `[[ca]]` with a
   `responder_cert`, prints subject, issuer, days remaining and whether the
   OCSP Signing EKU is present, and warns within 30 days of expiry.
4. **PKCS#11 signing keys** -- in `signer` and `combined` mode, for each CA
   whose signing key is held in PKCS#11, opens the token, reports the
   mechanism `sig_alg` will use, locates the key, verifies a self-test
   signature made on the token, applies the `[crypto]` policy and confirms
   that `responder_cert` certifies the key. It logs in and makes one
   signature per key; it writes nothing. Any failure exits 1. A build
   without the `pkcs11` feature reports `FAIL — this build has no 'pkcs11'
   feature` for such a CA. (0.3.1.)
5. **Transport / Trusted Channels (NIAP PPCA)** -- reports the effective
   posture of the management and inter-component channels (admin and
   metrics listeners, forwarding, directory sources, gossip). An edge with
   none of these configured prints
   `None configured — the OCSP data plane on server.listen is the only
   channel, and it is plaintext by design (responses carry their own
   signatures and CMS seal).` rather than an empty heading.
6. **Bundle selection and verification** -- resolves the configured bundle
   paths, then loads each one and checks it against the same admission
   trust policy the server uses. Errors name the file, for example
   `reading bundle /var/lib/hoike/bundles/demo-ca.ahu: ...`, so a missing
   `bundle_dir/<label>.ahu` is identifiable.

Exit code 0 on success, non-zero on failure. On a fresh signer volume with
no generation yet, the bundle stage fails because there is nothing to
serve; that is expected, but it means `hoike check` is not a liveness probe
on a cold volume without a start period.

> **Known issue: read the `Mode:` line.** An unrecognised `server.mode`
> value is accepted. Only `signer` and `combined` enable signing; any other
> string -- including a typo of either -- validates and runs serving-only,
> so a misconfigured signer never produces a generation. Confirm that the
> `Mode:` line printed by `hoike check` says what you intended. This is
> still open upstream.

### Example

```sh
hoike check --config /etc/hoike/hoike.toml
```

---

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
| `--signing-key <FILE>` | * | -- | PKCS#8 PEM/DER signing key. Mutually exclusive with `--demo-key`. |
| `--demo-key` | * | false | Use an ephemeral key (testing only). Mutually exclusive with `--signing-key`. |
| `-o <FILE>` | No | `output.ahu` | Output bundle file path |
| `--sig-alg <ALG>` | No | `ecdsa-p256` | Signature algorithm (see below) |
| `--certid-compat <MODE>` | No | `dual` | CertID hash compatibility mode (see below) |
| `--epoch <N>` | No | `1` | Epoch number for anti-rollback |
| `--good-serials <FILE>` | No | -- | File of hex serial numbers to mark as good |
| `--issuer-name-b64 <B64>` | No | derived from `--issuer` | Base64-encoded DER issuer name for correct CertID hashes |
| `--issuer-key-b64 <B64>` | No | derived from `--issuer` | Base64-encoded issuer public key bytes |
| `--seal-key <FILE>` | No | -- | PKCS#8 PEM/DER P-256 seal key, paired with `--seal-cert` or omitted entirely. Required for production signing keys; must be distinct from the signing key |
| `--seal-cert <FILE>` | No | -- | PEM or DER seal certificate matching `--seal-key` |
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

| Value | Algorithm | Key type | `--demo-key` |
|-------|-----------|----------|--------------|
| `ecdsa-p256` (default) | ECDSA with P-256 | EC P-256 | yes |
| `ecdsa-p384` | ECDSA with P-384 | EC P-384 | no |
| `ecdsa-p521` | ECDSA with P-521 | EC P-521 | no |
| `rsa-pkcs1-sha256`, `rsa-pkcs1-sha384`, `rsa-pkcs1-sha512` | RSA PKCS#1 v1.5 | RSA 2048–8192 bits | no |
| `rsa-pss-sha256`, `rsa-pss-sha384`, `rsa-pss-sha512` | RSASSA-PSS (full RFC 4055 parameters) | RSA 2048–8192 bits | no |
| `ml-dsa-44` | ML-DSA-44 (FIPS 204) | ML-DSA-44 | yes |
| `ml-dsa-65` | ML-DSA-65 (FIPS 204) | ML-DSA-65 | yes |
| `ml-dsa-87` | ML-DSA-87 (FIPS 204) | ML-DSA-87 | yes |

The ECDSA P-384/P-521, RSA PKCS#1 v1.5 and RSASSA-PSS values are 0.3.1;
0.3.0 and earlier accept only `ecdsa-p256` and the ML-DSA values.

The key file passed with `--signing-key` must match `--sig-alg` exactly; a
mismatch fails before anything is written. RSA and the larger curves
require `--signing-key`: with `--demo-key` they are refused, not
substituted (`--demo-key supports ecdsa-p256, ml-dsa-44, ml-dsa-65 and
ml-dsa-87, not <alg>; use --signing-key for RSA and the larger curves`).
An unknown `--sig-alg` value is rejected with the list of supported
names.

The ML-DSA algorithms provide post-quantum signing. Use these when your
PKI deployment requires quantum-resistant certificate status. See
[Signature Algorithms and Crypto Policy](../compliance/crypto-agility.html)
for the `[crypto]` policy profiles that restrict which algorithms a
configured signer may use.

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
miss handling (see the [Request Path](../architecture/request-path.md)).

A CRL enumerates revocations, not issuances. Without `--good-serials`, a
CRL-backed bundle with `partial` completeness answers `unauthorized` for
every serial that is not on the CRL -- including every valid certificate
you have issued. There is no configuration key for good serials; this flag
is the only input.

A serial that appears both in the CRL and in this file resolves to
revoked when the two are byte-identical. If they differ only in
zero-padding (`0A` in the CRL, `000A` here), `hoike sign` writes two
entries with the same CertID without complaint and the bundle is rejected
at load with `duplicate entry key`. Write serials in the CA's own hex form
(`openssl x509 -noout -serial`) and run `hoike check` on the bundle before
it leaves the signer.

### Epoch numbering

The epoch is a monotonically increasing integer that prevents rollback
attacks. Serving nodes refuse a bundle whose epoch is not greater than the
recorded high-water mark for the CA (an equal epoch is accepted only for an
identical generation, such as a restart replay).

`hoike sign` is offline: it reads no serving state and writes none. There
is no auto-increment -- `--epoch` defaults to `1`, and the operator
supplies the next epoch for the CA explicitly when producing successive
generations.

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

Install a bundle for air-gap or enclave deployments where gossip is not
available.

```
hoike import --bundle <PATH> --ca <LABEL> --config <PATH>
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--bundle <PATH>` | Yes | -- | Path to the ahu bundle file to install |
| `--ca <LABEL>` | Yes | -- | Configured CA label whose destination to install into |
| `--config <PATH>` | No | `hoike.toml` | Path to hoike.toml (determines the CA destination and state directory) |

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

---

## hoike query

Query a running OCSP responder with optional algorithm preference
negotiation.

```
hoike query --url <URL> --cert <FILE> --issuer <FILE> [OPTIONS]
hoike query --url <URL> --serial <HEX> --issuer <FILE> [OPTIONS]
hoike query --url <URL> --serial <HEX> --issuer-name-b64 <B64> --issuer-key-b64 <B64> [OPTIONS]
```

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--url <URL>` | Yes | -- | Responder URL (e.g., `http://localhost:2560`) |
| `--cert <FILE>` | * | -- | Subject certificate (PEM or DER). Supplies the serial number, and its issuer field is cross-checked against `--issuer` |
| `--issuer <FILE>` | \*\* | -- | Issuing CA certificate (PEM or DER). Supplies both issuer hashes. Mutually exclusive with `--issuer-name-b64` / `--issuer-key-b64` |
| `--serial <HEX>` | * | -- | Hex-encoded serial number. Not needed with `--cert`; if given with it, the two must agree |
| `--issuer-name-b64 <B64>` | \*\* | -- | Base64-encoded DER issuer name (pre-extracted). Requires `--issuer-key-b64` |
| `--issuer-key-b64 <B64>` | \*\* | -- | Base64-encoded issuer public key bytes (pre-extracted). Requires `--issuer-name-b64` |
| `--prefer <ALGS>` | No | -- | Comma-separated preferred algorithms (e.g., `ml-dsa-87,ecdsa-p256`) |

\* A serial number is required: pass `--cert` or `--serial`.

\*\* An issuer is required: pass `--issuer`, or both `--issuer-name-b64`
and `--issuer-key-b64`.

The certificate-file flags (`--cert`, `--issuer`) were added in 0.3.0.
Earlier builds take only `--serial`, `--issuer-name-b64` and
`--issuer-key-b64`, all required.

### Description

Builds an OCSP request for the given serial number and issuer, sends it
to the specified responder, and prints the parsed response: per-response
certificate status (**GOOD** / **REVOKED** with reason / **UNKNOWN**),
signature algorithm, timestamps, and nonce handling.

**Deriving the CertID from certificate files.** With `--issuer`, the
issuer hashes are derived with the same rules the signer uses: the issuing
certificate's **subject** Name as DER, and the raw bits of its
SubjectPublicKeyInfo public key. `--cert` contributes only the serial
number -- the issuer hashes cannot be derived from a leaf -- so it still
needs an issuer.

Given both `--cert` and `--issuer`, the query is refused before anything
is sent if the issuer did not issue the certificate (the leaf's issuer
Name does not match the issuer's subject):

```
--issuer did not issue --cert: the certificate names issuer '...' but
--issuer has subject '...'. The responder would answer 'unauthorized' for
this pair.
```

Likewise, `--serial` together with `--cert` is refused when the two
disagree (`--serial 01 does not match the serial number in --cert (0A)`).

Before sending, the command prints the serial and the derived SHA-256
issuer hashes, so a failing query can be compared directly against the
CA scopes shown by `ahu inspect`:

```
Sending OCSP request to http://localhost:2560
  Serial:    0A
  Issuer name hash (SHA-256): <64 hex>
  Issuer key hash  (SHA-256): <64 hex>
  Request:   <n> bytes
```

`--issuer-name-b64` / `--issuer-key-b64` remain for cases with no issuer
certificate at hand; they produce a byte-identical CertID to the
certificate-file form.

When `--prefer` is specified, the request includes an RFC 6960 §4.4.7.1
`PreferredSignatureAlgorithms` extension built from the comma-separated
algorithm list. This is used to test dual-algorithm bundle negotiation --
requesting `ml-dsa-87` from a responder serving a dual-algorithm bundle
returns the ML-DSA response.

### Example

```sh
# Basic query: the certificate supplies the serial, the issuer
# certificate both issuer hashes
hoike query \
  --url http://localhost:2560 \
  --cert leaf.pem \
  --issuer ca.pem

# Query with post-quantum preference
hoike query \
  --url http://localhost:2560 \
  --cert leaf.pem \
  --issuer ca.pem \
  --prefer ml-dsa-87

# Pre-extracted CertID parameters (no issuer certificate at hand)
hoike query \
  --url http://localhost:2560 \
  --serial 0A1B2C \
  --issuer-name-b64 "..." \
  --issuer-key-b64 "..."
```
