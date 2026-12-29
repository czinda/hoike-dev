---
title: "Edge Mode"
description: "Edge nodes are the public-facing layer of a hoike deployment. They hold no private keys — they load pre-signed ahu bundles into memory and serve stored…"
---

Edge nodes are the public-facing layer of a hoike deployment. They hold **no private
keys** — they load pre-signed ahu bundles into memory and serve stored OCSP response
bytes verbatim. This makes edge nodes safe to deploy in untrusted network zones,
at the perimeter, or in third-party hosting environments.

## How It Works

```mermaid
flowchart LR
    Client -->|OCSP Request| Edge
    Edge -->|lookup by CertID| Bundle["ahu Bundle (in-memory)"]
    Bundle -->|pre-signed bytes| Edge
    Edge -->|OCSP Response| Client
```

1. An ahu bundle is loaded into memory at startup (and on hot reload).
2. The sorted index inside the bundle enables **O(log n) binary search** by CertID.
3. On a hit, the edge returns the pre-signed response bytes — no cryptographic
   operations, no key material involved.
4. On a miss, the edge returns an `unauthorized` response per
   [RFC 6960 §2.3](https://www.rfc-editor.org/rfc/rfc6960#section-2.3). It **never**
   fabricates or signs responses.

## Configuration

Edge mode requires minimal configuration — no signing keys, no revocation sources,
no `[[ca]]` sections for batch production. Set `mode = "edge"` and point at storage:

```toml
[server]
mode   = "edge"
listen = "0.0.0.0:2560"

[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db   = "/var/lib/hoike/state"
# Admission is fail-closed: with no configured seal trust the edge admits
# nothing. Pin the signer's seal certificate.
seal_signer_pins = ["/etc/hoike/seal-cert.pem"]

[[ca]]
label        = "enterprise-issuing-01"
nonce_policy = "ignore"
completeness = "partial"
```

| Key | Purpose |
|-----|---------|
| `bundle_dir` | Directory holding one `<label>.ahu` per configured CA. The edge polls it for new generations. The file name is a convention the server depends on: a bundle saved under any other name is ignored. |
| `state_db` | A directory holding the anti-rollback high-water marks, the writer lock and the committed bundle snapshots. **Must survive restarts** — do not place on ephemeral storage, never share it between hosts, and give it a path that is not nested with `bundle_dir`. |
| `seal_signer_pins` | The seal certificates this edge trusts. See [Seal Trust Policy](/deploy/seal-trust/). |

State is never created implicitly: run `hoike init-state --config …` once
before the first start. The shipped `hoike-edge.service` unit and the
container image are covered in [Deployment Packaging](/deploy/packaging/).

> **Note:** The `[[ca]]` sections are still needed on an edge to define routing and
> nonce policy, but signing-related fields (`signing_key`, `sig_alg`, `seal_key`,
> `seal_cert`) are not used in edge mode.

## Response Lookup

When an OCSP request arrives, the edge resolves it in two steps:

1. **issuerKeyHash multimap** — The CertID's `issuerKeyHash` field identifies which
   CA the request is for. The edge maintains a multimap from issuerKeyHash to loaded
   bundles, supporting multiple CAs and re-keyed CAs.

2. **Binary search by serial number** — Within the matched bundle, the sorted index
   is searched for the certificate's serial number. The index is designed for
   cache-friendly, branchless binary search over the in-memory index.

If no bundle matches the issuerKeyHash, or the serial number is not in the index,
the edge returns `unauthorized`. It does not attempt to sign or return
`tryLater` — the response is deterministic and immediate. (The exception is a
CA configured with `nonce_policy = "forward"`, where nonce-bearing requests
are relayed to the signer; see [Nonce Policies](/deploy/nonce-policies/).)

What a node answers for a serial its bundle does not hold follows the
generation it is serving, not the configuration alone: a scope is
`authoritative-complete` only when the CA's configured `completeness` and the
admitted bundle's manifest both say so. In 0.3.2 and earlier the configured
value alone decided.

A CertID is matched whether or not its digest algorithm carries a NULL
parameter: both forms find the same entry, for SHA-1 and the SHA-2 family.
In 0.3.2 and earlier a request in the other form missed the entry
([#60](https://github.com/czinda/hoike/issues/60)).

`server.multi_certid` (0.4.0) decides what happens to a request with more than
one `CertID`: `"first"` (the default, and the behaviour of earlier releases)
answers for the first and ignores the rest; `"reject"` answers
`malformedRequest`. Either way the request is counted in
`hoike_requests_multi_certid_total{ca,handling}` and logged at most once
every ten seconds. One `CertID` per request is the RFC 9919 profile and the
documented design.

If two loaded scopes both match one CertID — a re-keyed or cross-signed CA
configured twice — the edge answers from the first by configuration order,
logs a `routing_collision` audit event and increments
`hoike_routing_collisions_total`.

## Bundle Acquisition

**Getting a bundle from the signer to an edge is your job unless you switch
on pull-on-announce.** hoike produces `<label>.ahu` on the signer and admits
it on the edge; by default it does not move the file. Pick the transport that
suits the deployment.

> **By default gossip does not distribute bundles.** A generation announcement
> is recorded in the fleet view ([Gossip Configuration](/deploy/gossip/)) and
> nothing more. Since 0.4.0 an edge can fetch the generations its peers
> announce — see [Pull-on-announce](#pull-on-announce) below. It is off until
> configured, and an edge's first bundle still arrives by file or
> `hoike import`.

Whatever the transport, two rules apply:

- **Publish under the conventional name** — `bundle_dir/<label>.ahu`.
- **Publish by atomic rename.** Write to a temporary file on the same
  filesystem and `mv` it into place, so a poll never reads a half-written
  bundle. (A partial file is rejected and the previous generation keeps
  serving, but it costs you a load-failure alert.)

### Shared read-only volume

The signer writes into a directory the edges mount read-only. Each edge picks
up the new generation on its next poll. This is what the shipped
[compose example](/deploy/packaging/#compose) does, and it is the simplest
connected deployment.

### Scheduled copy

A cron job or systemd timer copies the bundle from wherever the signer
publishes it — an artifact store, an object bucket, the signer host itself:

```bash
# Every 5 minutes: fetch, then rename into place atomically
*/5 * * * * rsync -q signer.pki.example:/var/lib/hoike/bundles/enterprise-issuing-01.ahu \
    /var/lib/hoike/bundles/.enterprise-issuing-01.ahu.tmp && \
  mv /var/lib/hoike/bundles/.enterprise-issuing-01.ahu.tmp \
     /var/lib/hoike/bundles/enterprise-issuing-01.ahu
```

Set the copy interval well inside the
[signer outage budget](/operate/runbook/outage-budget/).
A signer serves its bundles over HTTP only with `server.publish_bundles = true`
(below); otherwise there is no such endpoint.

### Pull-on-announce

New in 0.4.0 and off by default. With `[gossip.pull] enabled = true` an edge
fetches an announced generation that is newer than the one it holds, from a
peer that publishes its bundles, and installs it with the admission
`hoike import` performs — seal trust, scope authorization, rollback and
continuity:

```toml
[gossip.pull]
enabled          = true
allowed_hosts    = ["signer-1.example", "ocsp-2.example"]   # required
max_bundle_bytes = 268435456                                # required, no default
```

An edge that should hand bundles on sets `server.publish_bundles = true` and
`gossip.advertise_bundle_url`. Things to know on the edge:

- **The first bundle is still yours to deliver.** An edge with no bundle does
  not start.
- **Give the pulling edge a writable `bundle_dir`.** The installation is
  committed to the state directory first and then written to
  `bundle_dir/<label>.ahu`; on a read-only bundle volume the edge still serves
  the new generation and, after a restart, recovers it from the state
  directory.
- **Stop the file delivery, or leave it — not half of it.** The directory
  poll keeps running, and a file job that delivers an *older* bundle after a
  newer one was pulled is refused as a rollback.
- **Memory.** One download at a time, held in memory: budget
  `max_bundle_bytes` on top of the serving footprint, and the same per
  concurrent transfer (at most 8) on an edge that publishes.
- **An edge on 0.3.2 pulls no bundle** and needs each full bundle delivered
  as a file.

Upstream tested this between processes on one host over `http://`; the TLS
fetch and a real network are not tested. Settings and limits are in
[Gossip Configuration](/deploy/gossip/#pulling-bundles-over-gossip); the
[runbook](/operate/runbook/steady-state/#pulling-bundles-over-gossip) has the
procedure.

### Delta files

A signer with `urgent_revocation = "delta"` (0.4.0, off by default) writes
`<label>.delta.ahu` beside each off-cycle bundle. An edge never serves a
delta: one that holds the delta's base generation rebuilds the signer's full
bundle from it — byte for byte, or the attempt fails — and admits that bundle
like any other. Nothing changes in the edge's configuration.

- Copied into `bundle_dir`, `<label>.delta.ahu` is picked up by the reload
  poll. With pull on, an edge that holds the base fetches the delta in place
  of the full bundle and falls back to the full bundle if that fails.
- If the edge does not hold the delta's base the file is ignored: copy the
  full bundle, which the signer always writes alongside.
- `hoike_bundle_delta_total{ca,result}` and the `bundle_delta_applied` /
  `bundle_delta_rejected` audit events say what was done with each delta.
  `rejected` is the only result that points at a fault.
- An edge on 0.3.2 applies no delta.

See [Signer Mode](/deploy/signer/#delta-generations) for what a delta
generation is and is not.

### Offline import

For [air-gap deployments](/deploy/air-gap/), carry the bundle on removable media and
install it with the server stopped:

```bash
hoike import --bundle /media/transfer/enterprise-issuing-01.ahu \
  --ca enterprise-issuing-01 --config /etc/hoike/hoike.toml
```

`hoike import` authenticates the seal, applies the anti-rollback checks and
commits the snapshot. See the [air-gap guide](/deploy/air-gap/) for the full
procedure.

## Hot Reload

Serving nodes re-read the bundle directory on a poll loop rather than requiring a
restart to pick up new bundles:

- **Poll interval** — controlled by the `HOIKE_RELOAD_INTERVAL_SECS` environment
  variable (default **15 seconds**). It is an environment variable, not a TOML key.
- **Same checks as startup** — admission on reload runs the exact authenticated
  checks used at startup (seal trust, anti-rollback, profile restrictions). It is
  fail-closed: a bundle that would be rejected at startup is rejected on reload.
- **Atomic swap** — a successful reload atomically swaps the new generation into
  the serving path; requests never observe a partially loaded bundle.
- **Failed reload keeps serving** — if admission of the new directory contents
  fails, the previous generation keeps serving. A bad bundle never takes the
  edge down.

The poll loads a bundle only when its file changed: it compares the file's
size, modification time, device and inode first. Bundles are published by
rename, so a new generation is always seen, and a failed load is still
retried every poll. In 0.3.2 and earlier each poll re-read and re-verified
the whole bundle, seal included — about 100 ms of CPU for a 25 MB bundle —
whether or not anything had been published.
For an immediate pickup instead of waiting out the poll, call
`POST /api/admin/bundles/reload` (minimum role Operator).

## Cache-Control Headers

The edge sets `Cache-Control: max-age=<seconds>` on every OCSP response to allow
downstream HTTP caches (CDNs, reverse proxies, browsers) to store responses:

```
max-age = validity × max_age_fraction
```

With the defaults (`validity_secs = 86400`, `max_age_fraction = 0.5`), this produces:

```
Cache-Control: max-age=43200
```

This 12-hour max-age ensures that cached responses are refreshed well before
`nextUpdate`, even if a bundle refresh is slightly delayed.

## Horizontal Scaling

Edge nodes share nothing. Each keeps its own anti-rollback state directory and
holds no secret. This makes horizontal scaling straightforward:

- **Add more edges.** Every edge serves the same bundles and returns byte-identical
  responses for the same CertID.
- **No coordination required.** Edges do not need to talk to each other (gossip is
  optional and gives fleet visibility — it routes no requests, and moves
  bundles only where pull-on-announce is configured).
- **One state directory per edge.** Never share `state_db` between hosts; the
  writer lock only excludes writers on a single host.
- **No sticky sessions.** Any edge can serve any request. Load balancers need no
  session affinity.

### Health Probes

New in 0.4.0. An edge past its bundle's `nextUpdate` keeps answering OCSP,
with responses clients reject as stale. `server.health_listen` opens a
plain-HTTP listener, in every build and with no authentication, that lets a
load balancer route around such a node:

```toml
[server]
health_listen = "0.0.0.0:2563"
```

| Route | 200 means | Otherwise |
|---|---|---|
| `GET /healthz` | The process is serving HTTP. | No answer. |
| `GET /readyz` | Every configured CA has a bundle loaded and the clock is inside its validity window. | 503, with the reason for each CA (`expired`, `not_yet_valid` or `no_bundle`). |

The same routes are on `metrics_listen`. They are never on the OCSP port,
where every path is an OCSP request. Readiness does not say the bundle is the
*newest* one: an edge serving a valid generation that the fleet has moved
past is ready. Do not point a liveness probe at `/readyz` — restarting an
edge does not give it a fresh bundle. The
[runbook](/operate/runbook/steady-state/#health-probes) has the Kubernetes
probes.

### Anycast Deployment

For geographic distribution, deploy edge nodes at multiple points of presence (PoPs)
behind anycast DNS or anycast IP:

```mermaid
flowchart TD
    Client1["Client (US-West)"] --> Anycast["Anycast IP 198.51.100.1"]
    Client2["Client (EU)"] --> Anycast
    Client3["Client (APAC)"] --> Anycast
    Anycast --> Edge1["Edge PoP US-West"]
    Anycast --> Edge2["Edge PoP EU"]
    Anycast --> Edge3["Edge PoP APAC"]
    Signer["Signer (HQ)"] -.->|bundle distribution| Edge1
    Signer -.->|bundle distribution| Edge2
    Signer -.->|bundle distribution| Edge3
```

Each PoP runs one or more edge instances. You distribute the signer's bundles to all
PoPs with whichever transport you chose above. Clients are routed to the nearest PoP
by the network layer.

## Storage Requirements

| Path | Contents | Persistence |
|------|----------|-------------|
| `bundle_dir` | `<label>.ahu` per CA | Replaceable on a connected edge — the signer can re-publish. On an enclave edge it is your only copy. May be mounted read-only. |
| `state_db` | `state.json` (high-water marks, manifest digests, active snapshots), `.writer.lock`, and `generations/` — an immutable committed copy of each bundle being served | **Must persist** across restarts and redeployments, and must be writable. Back it up and restore it as one unit: the marks and the snapshots refer to each other. Never delete it to "recover". |

### Sizing

Measured on 0.3.0 with a 100 000-entry bundle (50 000 certificates, dual
CertID, P-256) on 4 vCPUs. These are sizing anchors, not a benchmark:

| Quantity | Measurement |
|---|---|
| Bundle size | ≈ 495 bytes per certificate with `certid_compat = "dual"` (24.75 MB for 50 000 certificates) |
| Disk | Roughly 2× bundle size per host: one copy in `bundle_dir`, one committed snapshot in `state_db/generations/` |
| Memory | ≈ 62 MB RSS at rest, ≈ 193 MB observed under load. Size for about 3× bundle size plus headroom |
| Startup | ≈ 120 ms from loading the bundle to listening, seal verification included |
| Throughput | ≈ 7 100 requests/s over 8 keep-alive connections; p50 0.99 ms, p99 3.24 ms |

The [Operations Runbook](/operate/runbook/capacity/) gives the measurement
conditions.

## Admin API and Web UI

When `[server.admin]` is configured, edge nodes expose a REST API at `/api/admin/` and an optional web dashboard at `/ui/`. This provides real-time visibility into:

- Bundle inventory (per-CA epoch, entry count, freshness)
- Responder certificate status and expiry
- Key rotation status
- Anti-rollback state (epoch high-water marks)
- Running configuration (sanitized)

See [Configuration Reference](/reference/configuration/#serveradmin) for setup.

## In-Memory Serving and MmapBundle

The serving path loads bundles fully into memory and binary-searches the index
there — no cryptographic operations and no allocation on the hot path.

`MmapBundle` — a zero-copy bundle reader backed by `MAP_PRIVATE` memory mapping,
which serves binary search directly off the mapped file — is a library feature
in the ahu crate and is **not yet used in the serving hot path**. Do not size
edge memory assuming mmap semantics: the full bundle payload is resident.

## Operational Monitoring

Enable the metrics listener (`server.metrics_listen`) and watch these on every
edge. [Monitoring and Alerting](/operate/monitoring/) has the full catalog and the 30
shipped alert rules.

| Metric | Alert condition | Meaning |
|--------|----------------|---------|
| `hoike_bundle_next_update_seconds` | Below a fraction of your outage budget (the shipped rule uses 4 hours); `<= 0` is an outage | The bundle is about to expire — the signer is down or distribution is broken |
| `hoike_bundle_load_failures_total` | Any increase; `reason="rollback"` or `"fork"` is critical | The edge refused a bundle. `reason` is one of `rollback`, `fork`, `bundle`, `state`, `io`, `other`. The previous generation keeps serving. |
| `hoike_requests_total{status="unauthorized"}` | Over half of a CA's answers | Clients are asking about certificates the edge has no entry for — a missing bundle, a CRL-only scope with no good serials, or the wrong responder |
| `hoike_request_duration_seconds` | p99 above 100 ms | Lookup is normally about a millisecond; high latency suggests memory pressure or a reload of a very large bundle |
| `hoike_routing_collisions_total` | Any increase | Two configured scopes answer for the same CertID |
| `hoike_bundle_pull_total{result}` | Every pull failing (the shipped rule uses 30 minutes); `result="fork"` is critical | Only with pull-on-announce. The edge serves what it holds. |

On an edge that forwards nonce requests, `hoike_requests_total{status}` says
what the client was sent: `forwarded` only when the upstream's answer was
relayed, `tryLater` or `internalError` when the edge answered in the
upstream's place. In 0.3.2 and earlier all three were counted as `forwarded`.

## Example: Full Edge Configuration

```toml
[server]
mode        = "edge"
listen      = "0.0.0.0:2560"
max_request = 8192

metrics_listen = "127.0.0.1:2561"   # needs a build with the `metrics` feature
health_listen  = "0.0.0.0:2563"     # /healthz and /readyz for a load balancer; no feature needed

[storage]
bundle_dir       = "/var/lib/hoike/bundles"
state_db         = "/var/lib/hoike/state"
seal_signer_pins = ["/etc/hoike/seal-cert.pem"]

# Optional: fleet visibility. Distributes bundles only with [gossip.pull].
[gossip]
enabled      = true
bind         = "0.0.0.0:7946"
seeds        = ["edge-a.pki.example:7946", "edge-b.pki.example:7946"]
identity_key = "/etc/hoike/gossip.key"
node_name    = "edge-01"

[gossip.peer_identities]
"signer-1" = "/etc/hoike/gossip/signer-1.pub"
"edge-02"  = "/etc/hoike/gossip/edge-02.pub"

[[ca]]
label         = "enterprise-issuing-01"
nonce_policy  = "ignore"
completeness  = "partial"
```
