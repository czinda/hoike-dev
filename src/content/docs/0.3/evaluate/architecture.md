---
title: Architecture Overview
description: "hoike is built around a single architectural bet: separate signing
  from serving. The OCSP signing key never touches a machine that handles
  client…"
slug: 0.3/evaluate/architecture
---

hoike is built around a single architectural bet: **separate signing from
serving**. The OCSP signing key never touches a machine that handles client
traffic. An edge node compromise cannot produce a false "good" response
because edge nodes have no signing material -- they serve only pre-signed
bytes delivered through a verified bundle chain.

## The signer/edge split

Traditional OCSP responders combine signing and serving in one process.
Every node that handles client requests holds the signing key, which makes
each node a high-value target. hoike eliminates this by splitting the work
into two roles:

```mermaid
graph LR
    subgraph Signer["Signer (HSM / enclave)"]
        CRL[CRL / 389 DS syncrepl] --> Sign[Batch sign]
        Sign --> Bundle[ahu bundle]
    end
    subgraph Distribution
        Bundle -->|shared volume / copy / sneakernet| Edge1[Edge 1]
        Bundle -->|shared volume / copy / sneakernet| Edge2[Edge 2]
        Bundle -->|shared volume / copy / sneakernet| EdgeN[Edge N]
    end
    subgraph Clients
        C1[OCSP client] -->|HTTP| Edge1
        C2[OCSP client] -->|HTTP| Edge2
    end
```

| Concern | Signer | Edge |
|---------|--------|------|
| Signing key access | Yes (HSM or file) | Never |
| Client traffic | Never | Yes |
| Network exposure | Minimal or air-gapped | Internet-facing |
| Cryptographic work at request time | N/A | Zero |
| Scaling model | Exactly one active signer per CA | Horizontal |

Getting a bundle from the signer to the edges is the operator's job:
a shared read-only volume, a scheduled copy with an atomic rename, or
removable media plus `hoike import`. Gossip announces that a new
generation exists and shows which nodes are behind; it does **not**
carry bundles, and automatic pull-on-announce is not built. There is no
signer election either -- running two signers for one CA forks the
epoch chain. See [Edge Mode](/0.3/deploy/edge/#bundle-acquisition) and
[Delivery Status](/0.3/project/delivery-status/).

## Trust boundary

The fundamental invariant:

> **An edge node compromise must not produce a false "good" response.**

Edge nodes are keyless replay engines. They load a verified ahu bundle
into memory and return pre-signed bytes verbatim. Without the signing key, a
compromised edge can only:

* Serve stale responses (mitigated by anti-rollback epoch checks)
* Refuse to serve (denial of service, not a trust violation)
* Serve the wrong response for a serial (mitigated by the sealed index)

It **cannot** forge a "good" response for a revoked certificate.

## Three operating modes

hoike runs as a single binary (`hoike`); `server.mode` in the
configuration file selects one of three modes. The same binary also
signs one-shot from the command line.

### Signer mode

The signer reads CA material (issuer certificate, signing key, a CRL or
a 389 DS directory), batch-produces pre-signed OCSP responses on a timer,
and packages them into sealed ahu bundles in its `bundle_dir`. It is the
only component that touches private keys.

```sh
hoike serve --config /etc/hoike/signer.toml    # mode = "signer"
```

The same production step is available one-shot, with no server and no
network, which is how air-gapped deployments sign:

```sh
hoike sign \
  --ca my-issuing-ca \
  --crl ca.crl \
  --issuer ca.crt \
  --good-serials serials.txt \
  --signing-key ocsp.key \
  --seal-key seal.key \
  --seal-cert seal.crt \
  --sig-alg ecdsa-p256 \
  --epoch 42 \
  -o my-issuing-ca.ahu
```

### Edge mode

The edge serves HTTP OCSP responses from one or more loaded ahu bundles.
It performs no cryptographic signing at request time -- responses are
returned as stored bytes from the loaded bundle. It polls its
`bundle_dir` and hot-reloads a newer generation after verifying the seal
and the anti-rollback chain.

```sh
hoike serve --config /etc/hoike/hoike.toml     # mode = "edge"
```

An air-gapped ("enclave") node is an edge with no management listeners
configured -- not a separate mode or binary.

### Combined mode

For smaller deployments, hoike can run signing and serving in a single
process. The trust boundary still exists logically: signing happens on a
timer (batch interval) and the edge path reads from the resulting bundle.

This mode is convenient for development and single-machine deployments but
sacrifices the physical isolation that makes the signer/edge split
valuable.

## Tier responsibilities

Each tier manages distinct state:

| Tier | Stateful components | Persistence |
|------|---------------------|-------------|
| **Source** (CA) | Certificate database, CRLs, revocation records | Authoritative -- hoike reads but does not modify |
| **Signer** | Issuance mirror (directory-backed CAs), batch position, current epoch, HSM session, signing key | Durable -- epoch must advance monotonically |
| **Edge** | Loaded working set (bundles in memory), anti-rollback state: epoch high-water marks and committed bundle snapshots per CA | The working set is reconstructible from the latest bundle. The anti-rollback state is **durable**: lose it and the node has no rollback protection, so it is initialized once with `hoike init-state` and backed up with its snapshots |

### State flow

```mermaid
graph TD
    Source["Source (CA)"] -->|CRL + serial list| Signer
    Signer -->|ahu bundle| Edge
    Edge -->|pre-signed bytes| Client
```

State flows strictly downward. The edge never writes back to the signer,
and the signer never writes back to the source CA.

## Workspace crate map

hoike is a Cargo workspace with six crates. The dependency graph enforces
architectural boundaries:

```mermaid
graph TD
    CLI[hoike-cli] --> Server[hoike-server]
    CLI --> Sign[hoike-sign]
    CLI --> Gossip[hoike-gossip]
    Server --> Sign
    Server --> Core[hoike-core]
    Sign --> Core
    Server --> Gossip
    Core --> Ahu[ahu]
    Sign --> Ahu
```

| Crate | Purpose | License | Key deps |
|-------|---------|---------|----------|
| `ahu` | Bundle format read/write/verify | Apache-2.0 OR MIT | der, ciborium, memmap2, cms |
| `hoike-core` | CertID routing, request parsing, config, state | GPL-3.0+ | ahu, x509-ocsp, der |
| `hoike-sign` | Response production, CRL and 389 DS sources, SQL issuance mirror, batch signing, CMS sealing | GPL-3.0+ | ahu, hoike-core, ml-dsa |
| `hoike-server` | axum HTTP handlers, RFC 9919 headers, live-nonce and on-demand signing, admin API with RBAC, metrics, React webui | GPL-3.0+ | hoike-core, hoike-sign, hoike-gossip, axum, tokio |
| `hoike-gossip` | SWIM membership + generation announcements | GPL-3.0+ | foca |
| `hoike-cli` | Binary entry points for `hoike` and `ahu` | GPL-3.0+ | all above |

The `ahu` crate is dual-licensed so that other projects can consume the
bundle format without GPL obligations. It must never depend on tokio, hyper,
axum, or PKCS#11 -- it is a pure data-format library. Compression is
metadata-only in the format today: nothing links a compression library,
and admission rejects compressed bundles.

All six crates are at **0.3.0**. `cargo deny` enforces the licence split
and bans a second TLS stack on every pull request.
