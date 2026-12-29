---
title: "ahu CLI Reference"
description: "The ahu binary is a standalone tool for working with ahu bundle files. It does not require a running hoike server. All operations are read-only except…"
---

The `ahu` binary is a standalone tool for working with ahu bundle files.
It does not require a running hoike server. All operations are read-only
except `delta` (added in 0.4.0) and `apply`, which each write one output
file. The exact `--help` text of each command is on
[Command-line help](/reference/cli-help/).

## Global options

```
ahu [OPTIONS] <COMMAND>
```

| Option | Description |
|--------|-------------|
| `-h`, `--help` | Print help |
| `-V`, `--version` | Print the version (`ahu 0.3.0`). Added in 0.3.0. |

The `ahu` binary ships next to `hoike` in every
[release archive](/project/release-artifacts/) and in the container image
(`/usr/local/bin/ahu`).

---

## ahu inspect

Display the manifest, scopes, epochs, and entry counts of a bundle.

```
ahu inspect <FILE>
```

### Arguments

| Argument | Description |
|----------|-------------|
| `<FILE>` | Path to the ahu bundle file |

### Description

Reads the bundle's CBOR manifest and prints a human-readable summary:

- **Bundle ID** -- the identity of this generation (see below)
- **Producer**, creation time, bundle type (`full` or `delta`) and entry
  count
- **Window** -- `produced_at`, `this_update_min`, `next_update_min`,
  `next_update_max` as Unix seconds
- **Integrity** -- the index and data digests the seal covers
- **Continuity** -- delta chain length (and the base it applies to, for a
  delta). Since 0.4.0 it also prints `prev_manifest_digest` for a generation
  that names its predecessor (`signer.chain_generations`), and, for a delta
  that names the bundle it produces, a `produces manifest:` line with that
  bundle's manifest digest
- **CA scopes** -- one per CertID hash algorithm, each with the issuer
  name/key hashes, **epoch**, ResponderID and **completeness**
  (`partial` or `authoritative-complete`)
- **Layout** -- byte ranges of header, manifest, seal, index and data
- **Seal** (since 0.3.2) -- the seal's algorithm, signer key,
  manifest digest, signer subject and certificate fingerprint

This command does not verify the bundle's integrity or authenticate its
seal -- use `ahu verify` for that. It needs no configuration and no
running server.

### Example

```sh
ahu inspect /var/lib/hoike/bundles/demo-ca.ahu
```

```text
═══ ahu bundle ═══
  File:           /var/lib/hoike/bundles/demo-ca.ahu
  Format:         0.1
  Bundle ID:      01a281f0-ccb1-775e-9c1b-46417d670ce0
  Producer:       hoike-cli
  Created:        1797476371 (epoch)
  Type:           full
  Entry count:    6
  Index records:  6

── Window ──
  produced_at:      1797476371
  this_update_min:  1797476371
  next_update_min:  1797562771
  next_update_max:  1797569971

── Integrity ──
  index_digest: fcb8117fb049d8d216532616abe42c783b5edfc8fa4afff37872c9ec81f7e25e
  data_digest:  d1b53fbfe7ed5303bfd36131a92c992c1475f8267cd9404add073cfa030365f0

── Continuity ──
  chain_length: 0

── CA Scopes (2) ──
  [0]
    hash_algorithm:     608648016503040201
    issuer_name_hash:   0df513e0fb8843980f1bc3e3259a6720da9e74f77d172e880e26e4d86666bf86
    issuer_key_hash:    f84b96e80da5aad9ae56c006606c4c8f8bf5136104f89be54284549fe5f7094e
    epoch:              1
    responder_id:       475cf41faf5fe480fda9969f6b9a2fbc2bfb31b9 (byKey)
    signature_alg:
    completeness:       partial
  [1]
    hash_algorithm:     2b0e03021a
    ...

── Layout ──
  header:   0..64
  manifest: 64..408 (344 bytes)
  seal:     408..1116 (708 bytes)
  index:    1116..1404 (288 bytes, 6 records)
  data:     1404..2747 (1343 bytes)
```

Two scopes for one CA is normal: the default `certid_compat = "dual"`
publishes every certificate under both its SHA-256 and SHA-1 CertID, so
the bundle carries three certificates as six entries.

Since 0.3.2 the output has a Seal section before the layout. It
describes the seal and checks the signature only against the certificate
carried in the seal itself, which anyone can put there -- so it says `trust
NOT checked`. `ahu verify --config` is the trust decision.

```text
── Seal ──
  algorithm:      rsa-pss-sha384
  signer key:     rsa-3072
  manifest digest: sha384
  signer:         CN=hoike-wire-profile-0.1-rsa
  signer SHA-256: e92a6b65e53c54be650465a9bce7c804f3242558363edbe81cb2b1d5a1a84091
  signature:      consistent with the embedded certificate (trust NOT checked)
```

### Bundle ID

Since 0.3.0 every generation carries a unique **Bundle ID**, and the same
value appears in `hoike check`, the admin API (`bundle_id` on
`/api/admin/bundles` and in the on-demand sign response), the web UI
bundle table, and the `signer_generation`, `bundle_install` and
`bundle_install_committed` audit events. It is the handle that ties "the file on
this edge" to "the generation the signer produced at 14:02".

| Produced by | Identity |
|-------------|----------|
| `hoike sign`, the signer loop, on-demand signing | A fresh UUIDv7 (time-ordered) per generation |
| `ahu apply` | A UUIDv8 derived from the delta-chain head digest -- the materialized result gets its own identity instead of inheriting the base's, and two nodes applying the same chain derive the same ID |

Before 0.3.0 the field was all zeros (`00000000-0000-0000-0000-000000000000`).
Bundles produced by 0.2.0 still load; they simply show the nil ID until
the signer's next generation replaces them.

---

## ahu verify

Authenticate a bundle against explicit trust, or check its structure only.

```
ahu verify <FILE> (--config <PATH> | --structure-only) [OPTIONS]
```

### Arguments

| Argument | Description |
|----------|-------------|
| `<FILE>` | Path to the ahu bundle file |

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--config <PATH>` | One of the two modes | -- | Config file with the seal trust and scope authorizations to authenticate against |
| `--structure-only` | One of the two modes | false | Check structure and digests only; authenticity is not checked |
| `--entries` | No | false | Also check each entry's OCSP signature with the keys embedded in the responses (requires `--config`) |

### Description

Exactly one verification mode is required -- a bare `ahu verify FILE`
fails rather than defaulting. (An earlier version reported success
without verifying the seal at all, which is why the mode is now explicit.)

- **`--config <PATH>`** (authenticated): the CMS seal must verify and the
  signer certificate must chain to the locally configured trust -- a
  chain carried inside the bundle is never sufficient on its own.
  Structure, digests, and index sort order are checked as well. Since
  0.3.2 the output names the algorithm of the authenticated seal
  (`Seal algorithm: ml-dsa-87 (signer key ml-dsa-87, manifest digest
  sha512)`).
- **`--structure-only`**: structural integrity only -- header, manifest
  digests against the index and data sections, and sort order.
  Authenticity is not checked.
- **`--entries`**: additionally verifies each individual OCSP response
  signature using the responder keys embedded in the responses (not
  responder-chain trust). More thorough but takes longer on large
  bundles.

Exit code 0 on success, non-zero on any verification failure.

### Example

```sh
# Authenticated verification
ahu verify enterprise.ahu --config /etc/hoike/hoike.toml

# Structure and digests only (no trust)
ahu verify enterprise.ahu --structure-only

# Full verification including individual entries
ahu verify enterprise.ahu --config /etc/hoike/hoike.toml --entries
```

---

## ahu extract

Extract a single pre-signed OCSP response by its CertID entry key.

```
ahu extract <FILE> --certid <HEX> [-o <FILE>]
```

### Arguments

| Argument | Description |
|----------|-------------|
| `<FILE>` | Path to the ahu bundle file |

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `--certid <HEX>` | Yes | -- | Hex-encoded entry key (SHA-256 of the DER CertID, 64 hex chars) |
| `-o <FILE>` | No | stdout (hex) | Output file for the raw DER response |

### Description

Performs a binary search of the bundle's sorted index for the given entry
key and writes the matching pre-signed OCSP response to stdout as hex, or
to a file as raw DER bytes with `-o`.

The entry key is the SHA-256 of the DER-encoded CertID (see
[ahu Bundle Format](/evaluate/ahu-format/)). Use `ahu inspect` to
see available entries.

Returns exit code 0 if found, non-zero if the entry key is not present in
the bundle.

### Example

```sh
# Extract a response and save it as DER
ahu extract enterprise.ahu \
  --certid 3a7f2b... -o response.der

# Decode the extracted response with OpenSSL
openssl ocsp -respin response.der -resp_text
```

---

## ahu diff

Show differences between two bundle generations.

```
ahu diff <A> <B>
```

### Arguments

| Argument | Description |
|----------|-------------|
| `<A>` | Path to the older (base) bundle |
| `<B>` | Path to the newer bundle |

### Description

Compares two ahu bundles and reports:

- **Added entries** -- CertIDs present in B but not in A
- **Removed entries** -- CertIDs present in A but not in B
- **Changed entries** -- CertIDs present in both but with different
  response content (e.g., status changed from good to revoked)
- **Manifest differences** -- changes in epoch, timestamps, signature
  algorithm, or entry counts

This is useful for auditing what changed between bundle generations before
deploying an update.

### Example

```sh
ahu diff enterprise-epoch41.ahu enterprise-epoch42.ahu
```

---

## ahu delta

Build the delta that carries one generation to a holder of the one before
it. Added in 0.4.0.

```
ahu delta <BASE> <TARGET> -o <OUT>
```

### Arguments

| Argument | Description |
|----------|-------------|
| `<BASE>` | The generation the destination holds (a full bundle) |
| `<TARGET>` | The generation to carry there (a full bundle, later epoch) |

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `-o <OUT>` | Yes | -- | Output path for the delta. It must not be the base or the target file |

### Description

Builds a delta from any two generations of a CA, wherever both files are.
It needs no key: the delta names the target's manifest and seal, and
applying it gives back `TARGET` itself, under the seal `TARGET` already
has. The delta's own seal is left empty because nothing relies on it.

Before anything is written, the command applies the delta to the base and
checks that the result is the target byte for byte. If it is not, it fails
and says to transfer the full bundle instead.

The output reports the delta's size next to the full bundle's, how many
records were added, changed and removed, and the two manifest digests:

```text
Wrote delta: enterprise.delta.ahu (… bytes; the full bundle is … bytes)
  Records: … added or changed, … removed, of … in the target
  Applies to manifest …
  Produces manifest   …
```

Things to know:

- **The delta is small only if most responses are the same in both
  bundles.** Two whole generations signed at different times share no
  response, and their delta is larger than the bundle; the command prints a
  note when the delta is no smaller. The saving needs
  `incremental_signing`, or an urgent pass with
  `urgent_revocation = "delta"`. See
  [Configuration Reference](/reference/configuration/#delta-generations).
- A delta applies only to the generation it was built from. A node that
  holds anything else needs the full bundle.
- A node never serves a delta. `hoike import --bundle <delta>` on a stopped
  node, a `<label>.delta.ahu` file in the bundle directory, or `ahu apply`
  rebuilds the full bundle, and that bundle is what admission checks.
- `hoike sign --config <PATH> --delta-out <FILE>` signs a pass and writes
  this delta in one step; see
  [hoike CLI Reference](/reference/hoike-cli/#one-pass-from-a-configuration---config).

Upstream holds deltas that name their target to test vectors assembled
independently of the writer, and carries one across the air gap in a CI
job, with bundles of a few hundred certificates. Delta chains are not
covered. See [Air-Gap Deployments](/deploy/air-gap/).

### Example

```sh
ahu delta enterprise-epoch41.ahu enterprise-epoch42.ahu \
  -o enterprise.delta.ahu

# At the destination, without installing: rebuild the bundle and verify it
ahu apply enterprise-epoch41.ahu enterprise.delta.ahu -o rebuilt.ahu
ahu verify rebuilt.ahu --config /etc/hoike/hoike.toml
```

---

## ahu apply

Apply one or more delta bundles to a base bundle, producing a materialized
full bundle.

```
ahu apply <BASE> <DELTAS>... -o <OUT> [OPTIONS]
```

### Arguments

| Argument | Description |
|----------|-------------|
| `<BASE>` | Path to the base bundle |
| `<DELTAS>...` | One or more delta bundle files to apply, in order |

### Options

| Flag | Required | Default | Description |
|------|----------|---------|-------------|
| `-o <OUT>` | Yes | -- | Output path for the resulting bundle |
| `--seal-key <FILE>` | No | -- | PKCS#8 seal key: ECDSA P-256, and since 0.3.2 also ML-DSA or RSA. Omit to produce an unsigned intermediate |
| `--seal-cert <FILE>` | No | -- | PEM or DER certificate matching `--seal-key` |
| `--seal-alg <ALG>` | No | from the key | Since 0.3.2. Seal algorithm for an RSA `--seal-key`: `rsa-pss-sha256` (default), `rsa-pss-sha384\|512` or `rsa-pkcs1-sha256\|384\|512`. Requires `--seal-key` |
| `--input-signer-pin <FILE>` | No | -- | Trusted input signer certificate (repeat for multiple signers) |

### Description

Applies delta bundles to a base bundle to produce a new full bundle.
Deltas are applied in the order specified on the command line. The
resulting bundle is a complete, self-contained ahu file.

There are two cases.

**A single delta that names its target** (since 0.4.0) -- the kind
`ahu delta`, `hoike sign --config --delta-out` and a signer with
`urgent_revocation = "delta"` write. With no `--seal-key`, the output is
the producer's own sealed bundle, byte for byte, or the command fails. No
key is needed, the bundle keeps the producer's seal, epoch and Bundle ID,
and the destination admits it like any other bundle.

**Any other delta, or several deltas.** By default the output is an
**unsigned intermediate bundle** -- fine for inspection, but not
installable on a serving node. Passing `--seal-key` together with
`--seal-cert` and at least one `--input-signer-pin` (the three are required
as a set) produces an authenticated, sealed result suitable for
installation.

In that second case the output bundle:

- Contains all entries from the base, with additions and modifications
  from the deltas applied
- Is sealed over the merged content when seal material is provided;
  otherwise unsigned
- Carries an epoch one above the highest epoch seen in the base and the
  applied deltas, so it always advances past its inputs
- Carries its **own Bundle ID** (0.3.0): a UUIDv8 derived from the
  delta-chain head digest, not a copy of the base bundle's ID

> **Where deltas come from.** Since 0.4.0 a running signer writes a delta
> beside the full bundle on an urgent pass with
> `urgent_revocation = "delta"`, and `hoike sign --config --delta-out` and
> `ahu delta` build one between any two generations. Each applies to the
> one generation before it: there are no delta chains in what hoike
> produces, and a serving node never serves a delta. 0.3.2 and earlier
> produced no delta at all. See
> [Delivery Status](/project/delivery-status/).

### Example

```sh
# Apply a single delta. If it names its target, the output is the
# producer's sealed bundle; otherwise an unsigned intermediate
ahu apply base.ahu delta-42.ahu -o merged.ahu

# Apply multiple deltas in sequence, then seal the result for installation
ahu apply base.ahu delta-42.ahu delta-43.ahu \
  --seal-key seal.key --seal-cert seal.crt \
  --input-signer-pin signer.crt \
  -o merged.ahu

# Verify the result
ahu verify merged.ahu --config /etc/hoike/hoike.toml
```
