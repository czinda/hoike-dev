# Edge Mode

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
```

| Key | Purpose |
|-----|---------|
| `bundle_dir` | Directory where ahu bundle files are stored. The edge polls it for new or updated bundles. Each `[[ca]]` is read from exactly `bundle_dir/<label>.ahu` (see [Bundle file naming](#bundle-file-naming)). |
| `state_db` | Persists epoch high-water marks for anti-rollback protection. **Must survive restarts** — do not place on ephemeral storage. |

> **Note:** The `[[ca]]` sections are still needed on an edge to define routing and
> nonce policy, but signing-related fields (`signing_key`, `sig_alg`, `seal_key`,
> `seal_cert`) are not used in edge mode.

## Bundle File Naming

The filename is a convention the server depends on, not a hint. Each configured `[[ca]]` makes the server look for exactly `bundle_dir/<label>.ahu`, unless that CA's `bundle_file` overrides the path. Publishing `demo-ca-2026-12-16.ahu` into the bundle directory does nothing; the signer writes, and the edge reads, `demo-ca.ahu`. Keep dated archives somewhere else and publish by atomic rename onto the conventional name. Since 0.3.0 a missing bundle is reported by `hoike check` with the path it expected, rather than a bare `No such file or directory`.

## Response Lookup

When an OCSP request arrives, the edge resolves it in two steps:

1. **issuerKeyHash multimap** — The CertID's `issuerKeyHash` field identifies which
   CA the request is for. The edge maintains a multimap from issuerKeyHash to loaded
   bundles, supporting multiple CAs and re-keyed CAs.

2. **Binary search by serial number** — Within the matched bundle, the sorted index
   is searched for the certificate's serial number. The index is designed for
   cache-friendly, branchless binary search over the in-memory index.

If no bundle matches the issuerKeyHash, or the serial number is not in the index,
the edge returns `unauthorized`. It does not proxy to the signer, attempt to sign,
or return `tryLater` — the response is deterministic and immediate.

## Bundle Acquisition

Edge nodes need to receive ahu bundles from the signer. There are three methods,
from most automated to most manual:

### Gossip Announcements (no automatic pull)

When [gossip](gossip.md) is enabled, the edge joins the SWIM membership mesh and the
signer broadcasts **generation announcements** when a new bundle is produced.
Automatic pull-on-announce is in the design but is **not implemented**: receiving an
announcement records it in the fleet table and nothing more. The bundle itself must
still arrive by one of the methods below. Gossip carries no serving dependency.

```toml
[gossip]
enabled      = true
bind         = "0.0.0.0:7946"
seeds        = ["edge-a.pki.example:7946", "edge-b.pki.example:7946"]
identity_key = "/etc/hoike/gossip.key"
node_name    = "edge-01"
```

Use it for fleet membership visibility and announcement signalling, alongside a
real distribution path.

### Scheduled Fetch

Use a cron job or systemd timer to pull bundles from a central distribution point
(an HTTP server, S3 bucket, or the signer's bundle endpoint):

```bash
# Example: fetch every 30 minutes, publish by atomic rename onto <label>.ahu
*/30 * * * * curl -sf https://dist.pki.example/bundles/enterprise-issuing-01.ahu \
    -o /var/lib/hoike/bundles/.enterprise-issuing-01.ahu.tmp && \
    mv /var/lib/hoike/bundles/.enterprise-issuing-01.ahu.tmp \
       /var/lib/hoike/bundles/enterprise-issuing-01.ahu
```

The edge detects new or modified files in `bundle_dir` and loads them automatically.
This method works when gossip is disabled or when bundles are distributed through
existing infrastructure (artifact repos, CI/CD pipelines).

### Manual Copy

For [air-gap deployments](air-gap.md) or initial bootstrapping, copy bundles to the
edge with `scp`, `rsync`, or removable media:

```bash
scp signer:/var/lib/hoike/bundles/enterprise-issuing-01.ahu \
    edge-01:/var/lib/hoike/bundles/
```

Verify bundles before import with `ahu verify` — see the
[air-gap guide](air-gap.md) for the full procedure.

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
  fails, the previous generation keeps serving, the failure is logged, and
  `hoike_bundle_load_failures_total` is incremented. A bad bundle never takes the
  edge down.
- **Reload cost** — each poll re-reads and re-verifies the **whole** bundle, seal
  included. Measured upstream at about 100 ms of CPU for a 24.75 MB, 100 000-entry
  bundle, every 15 seconds by default. Raise `HOIKE_RELOAD_INTERVAL_SECS` for very
  large bundles.
- **Immediate pickup** — `POST /api/admin/bundles/reload` (minimum role Operator)
  reloads at once instead of waiting out the poll.

This enables a signer → shared volume → edge publishing model: the signer writes
each new bundle into a directory visible to the edges, and the edges pick it up
on the next poll. Scheduled fetch and manual copy work the same way for
deployments without a shared volume.

## Cache-Control Headers

The edge sets `Cache-Control: max-age=<seconds>` on every OCSP response to allow
downstream HTTP caches (CDNs, reverse proxies, browsers) to store responses:

```
max-age = validity × max_age_fraction
```

With the defaults (`validity = 24h`, `max_age_fraction = 0.5`), this produces:

```
Cache-Control: max-age=43200
```

This 12-hour max-age ensures that cached responses are refreshed well before
`nextUpdate`, even if a bundle refresh is slightly delayed.

## Horizontal Scaling

Edge nodes are effectively stateless — the only persistent state is the epoch
high-water mark in `state_db`, and even that is append-only. This makes horizontal
scaling straightforward:

- **Add more edges.** Every edge serves the same bundles and returns byte-identical
  responses for the same CertID.
- **No coordination required.** Edges do not need to talk to each other (gossip is
  optional and used only for bundle distribution, not request routing).
- **No sticky sessions.** Any edge can serve any request. Load balancers need no
  session affinity.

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
    Signer["Signer (HQ)"] -.->|bundles via fetch / rsync| Edge1
    Signer -.->|bundles via fetch / rsync| Edge2
    Signer -.->|bundles via fetch / rsync| Edge3
```

Each PoP runs one or more edge instances. Bundles reach every PoP by scheduled
fetch, `rsync`, an artifact store, or a combination. Clients are routed to the nearest PoP
by the network layer.

## Storage Requirements

| Path | Contents | Persistence |
|------|----------|-------------|
| `bundle_dir` | ahu bundle files | Replaceable — bundles can be re-fetched from the signer. Use fast local storage to keep reload and startup times short. |
| `state_db` | Epoch high-water marks, manifest digests, committed bundle snapshots | **Must persist** across restarts and redeployments. Missing or corrupt state is a recovery error — `serve` refuses to start; restore the directory from backup as one unit rather than re-initializing. |

### Sizing

- **bundle_dir**: Each bundle is roughly proportional to the number of certificates
  the CA has issued. A CA with 1 million certificates produces bundles in the tens of
  megabytes. Plan for 2× headroom to hold both current and in-flight bundles during
  rotation.
- **state_db**: Roughly the size of the served bundles — `generations/` holds one
  committed snapshot per active CA, so expect about 2× bundle size per host across
  `bundle_dir` and `state_db`. The critical requirement is durability.

## Admin API and Web UI

When `[server.admin]` is configured, edge nodes expose a REST API at `/api/admin/` and an optional web dashboard at `/ui/`. This provides real-time visibility into:

- Bundle inventory (per-CA epoch, entry count, freshness)
- Responder certificate status and expiry
- Key rotation status
- Anti-rollback state (epoch high-water marks)
- Running configuration (sanitized)

See [Configuration Reference](configuration.md#serveradmin) for setup.

## In-Memory Serving and MmapBundle

The serving path loads bundles fully into memory and binary-searches the index
there — no cryptographic operations and no allocation on the hot path.

`MmapBundle` — a zero-copy bundle reader backed by `MAP_PRIVATE` memory mapping,
which serves binary search directly off the mapped file — is a library feature
in the ahu crate and is **not yet used in the serving hot path**. Do not size
edge memory assuming mmap semantics: the full bundle payload is resident.

## Operational Monitoring

Key metrics to watch on edge nodes:

| Metric | Alert Condition | Meaning |
|--------|----------------|---------|
| `hoike_bundle_next_update_seconds` | Below a fraction of the outage budget | Bundle is about to expire — signer may be down or distribution is broken |
| `hoike_bundle_load_failures_total{ca,reason}` | Any increment | Edge refused a bundle — `reason` is one of `rollback`, `fork`, `bundle`, `state`, `io`, `other`; never "fix" `rollback` or `fork` by clearing state |
| `hoike_requests_total{status="unauthorized"}` | Sustained rise in share | Clients asking for certificates the edge holds no entry for — often the good-serials trap of a CRL-only signer, or a missing CA bundle |
| `hoike_request_duration_seconds` | p99 above threshold | Lookup should be sub-millisecond; check bundle size and reload interval first |
| `hoike_routing_collisions_total` | Any increment | Two loaded scopes answer for one serial — see [Multi-CA Routing](multi-ca.md#routing-collisions) |

Metrics require a build with the `metrics` feature (the published release
artifacts and image include it) and `server.metrics_listen`. The shipped Prometheus
rules and Grafana dashboard are described in [Deployment and Packaging](deployment.md);
alert-by-alert responses are in the [Operations Runbook](operations.md).

## Running in a Container

The published image (`ghcr.io/czinda/hoike`) runs as `nonroot:nonroot`, **uid 65532**.
An edge's bundle directory can stay mounted read-only, but its **state directory must
be writable by uid 65532** (`chown -R 65532:65532`), or the first write fails with
`Permission denied (os error 13)`. Only port 2560 is exposed by the image; publish the
admin and metrics listeners yourself, on a private interface. Give every edge its own
state directory — never share one between hosts.

## Example: Full Edge Configuration

```toml
[server]
mode        = "edge"
listen      = "0.0.0.0:2560"
max_request = 8192

[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db   = "/var/lib/hoike/state"

[gossip]
enabled      = true
bind         = "0.0.0.0:7946"
seeds        = ["edge-a.pki.example:7946", "edge-b.pki.example:7946"]
identity_key = "/etc/hoike/gossip.key"
node_name    = "edge-01"

[[ca]]
label         = "enterprise-issuing-01"
nonce_policy  = "ignore"
certid_compat = "dual"
```
