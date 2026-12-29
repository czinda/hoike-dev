---
title: "Architecture Overview"
description: "hoike is built around a single architectural bet: separate signing from serving. The OCSP signing key never touches a machine that handles client…"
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
| Scaling model | Exactly one active signer per CA; since 0.4.0 other signer hosts can stand by or share a lease | Horizontal |

By default, getting a bundle from the signer to the edges is the operator's
job: a shared read-only volume, a scheduled copy with an atomic rename, or
removable media plus `hoike import`. Gossip announces that a new generation
exists and shows which nodes are behind. Since 0.4.0 it can also carry
bundles: with pull-on-announce switched on (`server.publish_bundles` on the
node that serves them, `[gossip.pull]` on the node that fetches), a node
fetches an announced generation newer than its own and installs it with the
admission `hoike import` performs. It is off by default, a node's first
bundle still arrives by file or `hoike import`, and it is tested between
processes on one host, not across a real network. See
[Edge Mode](/deploy/edge/#bundle-acquisition) and
[Gossip](/deploy/gossip/).

### More than one signer host

Only one signer may be producing for a CA at a time: two signers produce
two timelines, and running them together forks the epoch chain. 0.3.2 and
earlier leave that entirely to the operator. 0.4.0 adds two ways to run a
second signer host, both off until configured:

- **A standby signer** (`[signer] standby = true`) loads and checks all its
  signing material, follows the bundles delivered to it, and signs nothing
  until an Administrator activates it. There is no election: proving the
  old signer is stopped is the operator's step. A signer that hears another
  node's generation for a CA it signs records it and can be set to stop
  signing.
- **A signer lease** (`[signer.lease]`) lets several signer hosts all run as
  active signers. One row per CA in a shared PostgreSQL or MariaDB database
  decides which one signs. The database hands out every epoch and clears
  every sealed bundle for publication, to the current holder only, so a
  signer that was paused or partitioned past its lease discards the bundle
  it signed instead of publishing it. Nothing changes on an edge, in the
  bundle format or in gossip. An unplanned takeover takes up to `ttl_secs`
  plus a renewal interval (80 s by default). **The lease database becomes a
  signing dependency**: while it is unreachable no signer signs, and it must
  not lose acknowledged writes.

The lease is tested with two signer processes against PostgreSQL and
MariaDB on one host; no clustered or managed database and no real partition
has been run. See [Signer Mode](/deploy/signer/) and the runbook sections
[Signer failover](/operate/runbook/steady-state/#signer-failover) and
[Signer lease](/operate/runbook/steady-state/#signer-lease).

## Trust boundary

The fundamental invariant:

> **An edge node compromise must not produce a false "good" response.**

Edge nodes are keyless replay engines. They load a verified ahu bundle
into memory and return pre-signed bytes verbatim. Without the signing key, a
compromised edge can only:

- Serve stale responses (mitigated by anti-rollback epoch checks)
- Refuse to serve (denial of service, not a trust violation)
- Serve the wrong response for a serial (mitigated by the sealed index)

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

Since 0.4.0 a pass need not sign every response. With
`incremental_signing` a scheduled pass keeps the responses that are still
good and signs the rest; with `urgent_revocation = "delta"` an off-cycle
pass signs only the newly revoked certificates and also writes a delta; and
`sign_threads` signs a pass on several threads. Each still publishes a whole
bundle, and all three are off or at one thread by default. See
[Response Production](/evaluate/response-production/).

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

Since 0.4.0 `hoike sign --config PATH` runs one signing pass from a
signer's configuration and exits: the pass a running signer runs, with its
sources and epoch numbering, installed as `hoike import` would install it.

### Edge mode

The edge serves HTTP OCSP responses from one or more loaded ahu bundles.
It performs no cryptographic signing at request time -- responses are
returned as stored bytes from the loaded bundle. It polls its
`bundle_dir` and hot-reloads a newer generation after verifying the seal
and the anti-rollback chain. A node never serves a delta: given one, it
rebuilds the signer's full bundle from the delta and the generation it
holds, byte for byte or not at all, and admits that bundle as it would any
other.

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

Since 0.4.0 a combined node keeps serving when its first signing pass
fails: it serves the generation it has and retries at the next
`batch_interval`. In 0.3.2 and earlier it exited there. A supervisor that
relied on the exit must watch `hoike_signer_generation_failures_total` or
the `signer_generation_failed` audit event instead.

## Tier responsibilities

Each tier manages distinct state:

| Tier | Stateful components | Persistence |
|------|---------------------|-------------|
| **Source** (CA) | Certificate database, CRLs, revocation records | Authoritative -- hoike reads but does not modify |
| **Signer** | Issuance mirror (directory-backed CAs), batch position, current epoch, HSM session, signing key; with a CRL source by `url`, the last accepted CRL; with `[signer.lease]`, one row per CA in the shared lease database | Durable -- epoch must advance monotonically |
| **Edge** | Loaded working set (bundles in memory), anti-rollback state: epoch high-water marks and committed bundle snapshots per CA | The working set is reconstructible from the latest bundle. The anti-rollback state is **durable**: lose it and the node has no rollback protection, so it is initialized once with `hoike init-state` and backed up with its snapshots |

### State flow

```mermaid
graph TD
    Source["Source (CA)"] -->|CRL + serial list| Signer
    Signer -->|ahu bundle| Edge
    Edge -->|pre-signed bytes| Client
```

State flows strictly downward. The edge never writes back to the signer,
and the signer never writes back to the source CA. With pull-on-announce an
edge fetches a bundle from a peer that publishes it; nothing flows upward.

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

Since 0.4.0 the workspace has a seventh member, `hoike-perf`
(GPL-3.0-or-later), a performance harness that is in the source tree and in
no release artifact. `cargo deny` enforces the licence split
and bans a second TLS stack on every pull request.
