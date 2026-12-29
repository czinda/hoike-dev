---
title: Command-line help
description: The --help output of every hoike and ahu command, captured from the released binaries.
---

This page is generated. It is the `--help` output of the **0.4.0** release binaries
(`x86_64-unknown-linux-gnu`), captured by `scripts/release-facts.mjs`, so it cannot drift
from what the release accepts. For explanation and examples see the
[hoike CLI](/reference/hoike-cli/) and [ahu CLI](/reference/ahu-cli/) pages.

## hoike

```text
hoike — OCSP responder for pre-signed ahu bundles

Usage: hoike <COMMAND>

Commands:
  serve       Start the OCSP responder
  init-state  Explicitly initialize a fresh state directory (refuses existing state)
  check       Check configuration and bundle trust without installing or changing state
  sign        Produce a signed ahu bundle from a revocation source
  query       Query a running OCSP responder with optional algorithm preference
  import      Install an authenticated bundle into a configured CA destination (offline; enclave/air-gap deployments)
  audit       Work with the audit file written under `[audit] path`
  help        Print this message or the help of the given subcommand(s)

Options:
  -h, --help     Print help
  -V, --version  Print version
```

## hoike serve

```text
Start the OCSP responder

Usage: hoike serve [OPTIONS]

Options:
      --config <CONFIG>  Config file path [default: hoike.toml]
  -h, --help             Print help
```

## hoike init-state

```text
Explicitly initialize a fresh state directory (refuses existing state)

Usage: hoike init-state [OPTIONS]

Options:
      --config <CONFIG>  Config file path [default: hoike.toml]
  -h, --help             Print help
```

## hoike check

```text
Check configuration and bundle trust without installing or changing state

Usage: hoike check [OPTIONS]

Options:
      --config <CONFIG>  Config file path [default: hoike.toml]
      --online           Also contact outside services: fetch each CRL configured by URL and verify it (nothing is written)
  -h, --help             Print help
```

## hoike sign

```text
Produce a signed ahu bundle from a revocation source

Usage: hoike sign [OPTIONS]

Options:
      --config <PATH>
          Run one signing pass from a signer's configuration and exit: the pass a running signer runs, with its sources, keys, epoch numbering and `incremental_signing`, installed in the node's state as an import is. For a signer that is not left running (an offline signing host). Every other option but --ca and --delta-out belongs to the form without a configuration
      --delta-out <PATH>
          With --config: also write the delta from the generation held before the pass to the one it produced, for carrying to a node that holds the earlier one. The pass replaces the file: one already there must be a delta, and after a pass that wrote no delta it is not there
      --ca <CA>
          CA label (with --config: sign this CA only; default every CA that has a source)
      --crl <CRL>
          CRL file to ingest (DER or PEM)
      --crl-url <CRL_URL>
          Fetch the CRL from this URL instead of a file: http://, https://, or (built with dogtag-sync) an ldap:// or ldaps:// URL read anonymously over TLS (one fetch, 30 second limit, no cache)
  -o, --output <OUTPUT>
          Output bundle path [default: output.ahu]
      --issuer <ISSUER>
          Issuer certificate (DER) for CertID computation
      --epoch <EPOCH>
          Epoch number for this generation [default: 1]
      --certid-compat <CERTID_COMPAT>
          CertID compatibility mode [default: dual]
      --good-serials <GOOD_SERIALS>
          Include known-good serials from a file (one hex serial per line)
      --sig-alg <SIG_ALG>
          Signing algorithm: ecdsa-p256 (default), ecdsa-p384, ecdsa-p521, rsa-pkcs1-sha{256,384,512}, rsa-pss-sha{256,384,512}, ml-dsa-44, ml-dsa-65, ml-dsa-87. RSA and the larger curves need --signing-key [default: ecdsa-p256]
      --issuer-name-b64 <ISSUER_NAME_B64>
          Base64-encoded DER issuer name (for correct CertID hashes)
      --issuer-key-b64 <ISSUER_KEY_B64>
          Base64-encoded issuer public key bytes (for correct CertID hashes)
      --signing-key <SIGNING_KEY>
          Path to PKCS#8 PEM or DER signing key file
      --seal-key <SEAL_KEY>
          Path to PKCS#8 PEM or DER seal key file: ECDSA P-256, ML-DSA-44/65/87 or RSA, detected from the file (required with --seal-cert for file/HSM production signing; must be distinct from the signing key)
      --seal-cert <SEAL_CERT>
          Path to PEM or DER seal certificate (required with --seal-key for file/HSM production signing)
      --seal-alg <SEAL_ALG>
          Seal algorithm for an RSA --seal-key: rsa-pss-sha{256,384,512} or rsa-pkcs1-sha{256,384,512} (default rsa-pss-sha256). ECDSA P-256 and ML-DSA seal keys need no setting
      --dual-alg <DUAL_ALG>
          Produce a dual-algorithm bundle: --sig-alg is the classical algorithm, --dual-alg is the post-quantum algorithm (e.g. ml-dsa-87)
      --pq-signing-key <PQ_SIGNING_KEY>
          Path to PKCS#8 PEM or DER PQ signing key file (for --dual-alg)
      --demo-key
          Use an ephemeral demo key (NOT FOR PRODUCTION)
  -h, --help
          Print help
```

## hoike query

```text
Query a running OCSP responder with optional algorithm preference

Usage: hoike query [OPTIONS] --url <URL>

Options:
      --url <URL>
          Responder URL (e.g. http://localhost:2560)
      --cert <CERT>
          Subject certificate to ask about (PEM or DER). Supplies the serial number, and cross-checks its issuer against --issuer
      --issuer <ISSUER>
          Issuing CA certificate (PEM or DER). Supplies both issuer hashes
      --serial <SERIAL>
          Hex-encoded serial number (not needed with --cert)
      --issuer-name-b64 <ISSUER_NAME_B64>
          Base64-encoded DER issuer name (pre-extracted; prefer --issuer)
      --issuer-key-b64 <ISSUER_KEY_B64>
          Base64-encoded issuer public key bytes (pre-extracted; prefer --issuer)
      --prefer <PREFER>
          Preferred signature algorithms (comma-separated, e.g. "ml-dsa-87,ecdsa-p256")
  -h, --help
          Print help
```

## hoike import

```text
Install an authenticated bundle into a configured CA destination (offline; enclave/air-gap deployments)

Usage: hoike import [OPTIONS] --bundle <BUNDLE> --ca <CA>

Options:
      --bundle <BUNDLE>  Path to the .ahu bundle to install
      --ca <CA>          Configured CA label whose destination to install into
      --config <CONFIG>  Config file (to determine the CA destination and state directory) [default: hoike.toml]
  -h, --help             Print help
```

## hoike audit

```text
Work with the audit file written under `[audit] path`

Usage: hoike audit <COMMAND>

Commands:
  verify  Check the chain through one or more audit files. Exits 1 if a record was changed or removed
  help    Print this message or the help of the given subcommand(s)

Options:
  -h, --help  Print help
```

## hoike audit verify

```text
Check the chain through one or more audit files. Exits 1 if a record was changed or removed

Usage: hoike audit verify [OPTIONS] <FILES>...

Arguments:
  <FILES>...  The files, oldest first (a rotated log: `audit.jsonl.1 audit.jsonl`)

Options:
      --expect-head <SEQ:DIGEST>  The sequence number and digest of the last record, as an earlier run printed them (`SEQ:DIGEST`), held somewhere the file's writers cannot reach. The files must contain that record
      --checkpoint-key <FILE>     The public half of the node's `[audit] checkpoint_key` (PEM or DER, as `openssl pkey -pubout` writes it). Every checkpoint must be signed by it and there must be at least one. May be repeated, for a key that was replaced
  -h, --help                      Print help
```

## ahu

```text
ahu bundle tools — inspect, verify, extract

Usage: ahu <COMMAND>

Commands:
  inspect  Display manifest, scopes, epochs, and counts
  verify   Authenticate a bundle against explicit trust, or check structure only
  extract  Extract a single response by CertID hex
  diff     Show differences between two generations
  delta    Build the delta that carries one generation to a holder of the one before it. Needs no key: what the delta produces is the target bundle itself, under the seal it already has
  apply    Apply delta bundles to a base, producing a materialized full bundle
  help     Print this message or the help of the given subcommand(s)

Options:
  -h, --help     Print help
  -V, --version  Print version
```

## ahu inspect

```text
Display manifest, scopes, epochs, and counts

Usage: ahu inspect <FILE>

Arguments:
  <FILE>  Path to the .ahu bundle file

Options:
  -h, --help  Print help
```

## ahu verify

```text
Authenticate a bundle against explicit trust, or check structure only

Usage: ahu verify [OPTIONS] <--config <PATH>|--structure-only> <FILE>

Arguments:
  <FILE>  Path to the .ahu bundle file

Options:
      --config <PATH>   Config containing seal trust and scope authorizations (no implicit discovery)
      --structure-only  Check structure and digests only; authenticity is not checked
      --entries         Also check OCSP signatures with embedded keys, not responder-chain trust
  -h, --help            Print help
```

## ahu extract

```text
Extract a single response by CertID hex

Usage: ahu extract [OPTIONS] --certid <CERTID> <FILE>

Arguments:
  <FILE>  Path to the .ahu bundle file

Options:
      --certid <CERTID>  Hex-encoded entry key (SHA-256 of DER CertID)
  -o, --output <OUTPUT>  Output file (default: stdout as hex)
  -h, --help             Print help
```

## ahu diff

```text
Show differences between two generations

Usage: ahu diff <A> <B>

Arguments:
  <A>  First bundle
  <B>  Second bundle

Options:
  -h, --help  Print help
```

## ahu delta

```text
Build the delta that carries one generation to a holder of the one before it. Needs no key: what the delta produces is the target bundle itself, under the seal it already has

Usage: ahu delta --output <OUTPUT> <BASE> <TARGET>

Arguments:
  <BASE>    The generation the destination holds (a full bundle)
  <TARGET>  The generation to carry there (a full bundle, later epoch)

Options:
  -o, --output <OUTPUT>  Output path for the delta
  -h, --help             Print help
```

## ahu apply

```text
Apply delta bundles to a base, producing a materialized full bundle

Usage: ahu apply [OPTIONS] --output <OUTPUT> <BASE> <DELTAS>...

Arguments:
  <BASE>       Base full bundle
  <DELTAS>...  Delta bundles to apply in order

Options:
  -o, --output <OUTPUT>
          Output path for the materialized bundle
      --seal-key <SEAL_KEY>
          PKCS#8 seal key (ECDSA P-256, ML-DSA-44/65/87 or RSA, detected from the file); omit to produce an unsigned intermediate
      --seal-cert <SEAL_CERT>
          PEM or DER certificate matching --seal-key
      --seal-alg <SEAL_ALG>
          Seal algorithm for an RSA --seal-key: rsa-pss-sha{256,384,512} or rsa-pkcs1-sha{256,384,512} (default rsa-pss-sha256). ECDSA P-256 and ML-DSA keys need no setting
      --input-signer-pin <INPUT_SIGNER_PIN>
          Trusted input signer certificate (repeat for multiple signers)
  -h, --help
          Print help
```
