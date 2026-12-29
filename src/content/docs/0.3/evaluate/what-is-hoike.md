---
title: What hoike is
description: hoike is a high-performance OCSP responder built in Rust, designed
  for pre-signed, replayable, multi-CA certificate status serving. The name
  comes from…
slug: 0.3/evaluate/what-is-hoike
---

**hoike** is a high-performance OCSP responder built in Rust, designed for
pre-signed, replayable, multi-CA certificate status serving. The name comes
from Hawaiian: *hoike* means "to show, to exhibit, to testify."

## Why hoike exists

OCSP (Online Certificate Status Protocol) is alive and well in enterprise,
federal, DoD, and IoT PKI deployments, even as web browsers have largely
moved to CRLs and short-lived certificates. Organizations running their own
certificate authorities still need fast, reliable certificate status
infrastructure that can:

* Serve thousands of OCSP responses per second with minimal latency
* Support multiple CAs from a single deployment
* Operate in air-gapped and enclave environments
* Meet post-quantum cryptography requirements (ML-DSA)
* Scale horizontally without sharing private keys across nodes

hoike addresses all of these by splitting the problem into two distinct
roles: **signer** and **edge**.

## The signer/edge split

This is hoike's core architectural bet. Traditional OCSP responders combine
signing and serving into a single process, which means every node that
handles client requests must hold the OCSP signing key. hoike separates
these concerns:

**Signer** -- holds the OCSP signing keys (PKCS#11 HSM or PKCS#8 file),
reads revocation data from CRLs or Dogtag's 389 DS via RFC 4533 syncrepl,
and batch-produces pre-signed OCSP responses packaged into CMS-sealed
**ahu bundles**. Signers also handle nonce-bearing requests by signing
fresh responses on demand (`nonce_policy = "live"`), including freshly
signed `unknown` responses for never-issued serials when the CA's scope
is authoritative-complete. The signer can run in a hardened enclave, an
HSM-attached host, or an air-gapped machine.

**Edge** -- receives ahu bundles (by a shared volume, a file transfer, or
manual import -- distribution is the operator's choice; gossip announces
new generations but does not carry or fetch bundles) and serves the
pre-signed responses to OCSP clients. Edge nodes are keyless and share no
state with each other; each keeps only its own anti-rollback record. They
load the bundle into memory and return the appropriate pre-signed bytes
with zero cryptographic work at request time. Serving
nodes hot-reload the bundle directory on a poll loop (anti-rollback
checks, atomic swap); a failed reload keeps the previous generation
serving.

This split means you can run dozens of edge nodes without ever exposing
signing keys to the network, and each edge node serves responses at
memory-read speed.

## The ahu bundle format

An **ahu** bundle is a self-describing container that packages pre-signed
OCSP responses for efficient serving. Each bundle contains:

* A **CBOR manifest** with metadata (CA label, epoch, signature algorithm,
  timestamps)
* A **sorted index** of certificate identifiers mapped to their pre-signed
  responses
* A cryptographic **seal** binding the manifest and all entries together

Bundles support zero-copy access via `mmap` (the `ahu` crate's
`MmapBundle`), so response bytes can be served directly from a mapped
file without deserialization. The `ahu` CLI tool lets you inspect,
verify, diff, and apply delta updates to bundles.

## Workspace overview

hoike is organized as a Rust workspace with six crates:

| Crate | Description | License |
|-------|-------------|---------|
| `ahu` | Bundle format: read, write, verify, CMS seal verification | Apache-2.0 / MIT |
| `hoike-core` | CertID routing, config, anti-rollback state store, seal verification on load | GPL-3.0-or-later |
| `hoike-sign` | CRL + syncrepl adapters, OCSP response + CMS seal creation, PKCS#11, ML-DSA bridge, live nonce signing, key rotation | GPL-3.0-or-later |
| `hoike-server` | axum HTTP handlers, nonce policy dispatch, live signing, forward proxy, admin API with RBAC, React webui | GPL-3.0-or-later |
| `hoike-gossip` | SWIM protocol (via foca) for edge fleet coordination | GPL-3.0-or-later |
| `hoike-cli` | CLI entry points for `hoike` and `ahu` binaries | GPL-3.0-or-later |

The `ahu` crate is dual-licensed under Apache-2.0/MIT so that other
projects can use the bundle format without GPL obligations. All other
crates are GPL-3.0-or-later.

## Key standards

hoike implements or targets these RFCs:

* **RFC 6960** -- Online Certificate Status Protocol (OCSP)
* **RFC 9919** -- Lightweight OCSP Profile for High-Volume Environments
* **RFC 9654** -- OCSP Nonce Extension
* **RFC 5280** -- Authority Information Access (AIA) for OCSP responder
  discovery
* **RFC 5652** -- Cryptographic Message Syntax (CMS) for bundle seals
* **RFC 4533** -- LDAP Content Synchronization (syncrepl) for Dogtag
  certificate repository integration

## Technology stack

* **Language**: Rust 1.85+ (building hoike-gossip practically needs
  rustc 1.88 for foca; CI and development pin 1.97)
* **HTTP server**: axum 0.8 on tokio
* **Cryptography**: RustCrypto (`der`, `x509-cert`, `x509-ocsp`, `cms`)
* **HSM**: PKCS#11 via `cryptoki` (Luna, Entrust, Utimaco, FutureX, Kryoptic)
* **Post-quantum**: ML-DSA-44/65/87 via `ml-dsa`
* **Serialization**: ciborium (CBOR)
* **Memory mapping**: memmap2
* **Gossip**: foca (SWIM protocol)

## Current release

The current release is **0.3.2** (2026-12-17). It publishes four binary
archives and a container image (`ghcr.io/czinda/hoike:0.3.2`), all built with
the full management plane: admin TLS, Prometheus metrics, PKCS#11, the 389 DS
source and the embedded web UI. Alongside the software it ships what an
operator needs to run it:

* an [Operations Runbook](/0.3/operate/runbook/) -- outage budget,
  backup and restore, upgrade, failure triage, capacity figures;
* [Deployment Packaging](/0.3/deploy/packaging/) -- hardened systemd
  units, an RPM spec, a two-tier compose example and the container image;
* [Monitoring and Alerting](/0.3/operate/monitoring/) -- 17 Prometheus
  alerts with unit tests and a Grafana dashboard.

See the [Release Notes](/0.3/project/release-notes/) for what changed and
[Release Artifacts](/0.3/project/release-artifacts/) for which download runs on
which host.

**New in 0.3.2:** bundle seals in ML-DSA and RSA as well as ECDSA P-256,
with `[crypto]` policy applied to the seal key; ML-DSA signing keys in the
encoding OpenSSL writes; security headers on the web UI and admin API; and a
[client interoperability matrix](/0.3/evaluate/client-interop/) run in CI. Red Hat
Enterprise Linux is supported from RHEL 10. See [CMS Seals](/0.3/evaluate/cms-seals/).

**New in 0.3.1:** RSA, P-384 and P-521 OCSP signing on file keys and HSMs,
live nonce signing for every algorithm, a `[crypto]` policy, a PKCS#11 token
probe in `hoike check`, and licence texts in every archive and the image.
See [Signature Algorithms and Crypto Policy](/0.3/deploy/crypto-policy/).

Pages mark a feature with the release it arrived in where an older release
does not have it.

## What is and is not built

This documentation describes what runs today. The design also describes
things that are **not** implemented -- delta generation, gossip
pull-on-announce, signer election, CRL retrieval over HTTP -- and nothing
here has been qualified against production 389 DS, a hardware HSM, or
OCSP clients other than OpenSSL. [Delivery Status](/0.3/project/delivery-status/)
keeps the honest ledger.

## What's next

Head to the [Quick Start](/0.3/deploy/install/) to install hoike and
create your first OCSP responder, or jump to the
[Architecture Overview](/0.3/evaluate/architecture/) for a deeper look at
how the pieces fit together.
