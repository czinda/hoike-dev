---
title: "Gossip Configuration"
description: "hoike uses the SWIM protocol (implemented via the foca crate) for lightweight, decentralized coordination across a fleet. Gossip is a notification…"
---

hoike uses the [SWIM protocol](https://www.cs.cornell.edu/projects/Quicksilver/public_pdfs/SWIM.pdf) (implemented via the `foca` crate) for lightweight, decentralized coordination across a fleet. Gossip is a **notification channel** — it never carries OCSP response data and is never authoritative.

> **By default gossip does not distribute bundles.** Receiving a generation announcement records it in the fleet view and does nothing else: no fetch, no verify, no swap. Bundles reach edges by whatever transport you set up — see [Edge Mode](/deploy/edge/#bundle-acquisition). Since 0.4.0 a node can be told to fetch the generations its peers announce ([pull-on-announce](#pulling-bundles-over-gossip)); it is off until configured, and 0.3.2 and earlier have no such path. Nothing in the serving path depends on gossip.

## What Gossip Provides

Gossip provides three things in a hoike deployment, and a fourth when it is switched on:

| Function | Description |
|----------|-------------|
| **Membership** | Automatic discovery and failure detection of the nodes in the fleet |
| **Generation announcements** | A signer broadcasts each new generation (scope, epoch, manifest digest, originating node), and every node with gossip on announces the generations it holds every `reannounce_secs`. Receivers fold them into a per-node generation table, so you can see which nodes are behind. |
| **Urgent revocation notices** | A broadcast when the signer produces an off-cycle bundle for a newly seen revocation. It carries no bundle of its own; a node that pulls fetches what has been announced at once. |
| **Pull-on-announce** (optional, off by default) | A node fetches an announced generation that is newer than the one it holds, over HTTP from the announcing node, and admits it as it would a file. See [Pulling Bundles over Gossip](#pulling-bundles-over-gossip). |

```mermaid
sequenceDiagram
    participant S as Signer
    participant E1 as Edge-01
    participant E2 as Edge-02
    participant E3 as Edge-03

    S->>E1: Generation announcement (epoch 42)
    E1-->>E2: Gossip: new generation 42
    E1-->>E3: Gossip: new generation 42
    Note over E1,E3: each node records "signer is at epoch 42"
    Note over S,E3: the bundle travels by your own transport, or by pull-on-announce if configured
```

## Fleet view

The generation table is what gossip is for today. `GET /api/admin/gossip`
returns the SWIM members and, per node and scope, the epoch it last announced,
how many epochs behind the newest known generation it is (`epochs_behind`) and
how long ago it was last heard from. The web UI's Gossip page renders the same
data with colour-coding. `hoike_gossip_members{state}` exports the membership
census to Prometheus.

Since 0.4.0 **every gossip node announces what it holds**, every
`gossip.reannounce_secs` (default 300), with a URL only when it publishes its
bundles. A node that hears them reduces what it has heard to one line for each
other node: `hoike_fleet_node_epochs_behind{node}`,
`hoike_fleet_node_last_heard_seconds{node}`, and `nodes` on
`/api/admin/gossip`. Scraping one node that hears the whole fleet — a signer,
usually — covers every edge; the shipped alerts are `HoikeFleetNodeBehind`
(two epochs for 15 minutes) and `HoikeFleetNodeSilent` (no announcement for 30
minutes).

What this is and is not:

- It is what each node *says* it holds, signed by that node's gossip key. It
  is not a probe of what the node answers.
- A node with gossip off, or one that never reached the node scraped, has no
  series at all, and the node scraped does not appear in its own view.
- Each announcement carries the time its node made it (`announced_at`). A
  receiver takes each node's statement once and drops an echo, an earlier one,
  and one dated more than an hour back or five minutes ahead — so node clocks
  have to agree to within the hour.
- Nodes from 0.3.2 interoperate: their undated messages are handled as before.

The [runbook](/operate/runbook/steady-state/#which-nodes-are-behind-from-one-place)
has the detail.

## Configuration

```toml
[gossip]
enabled      = true
bind         = "0.0.0.0:7946"
seeds        = ["edge-a.pki.example:7946", "edge-b.pki.example:7946"]
identity_key = "/etc/hoike/gossip.key"
node_name    = "edge-01"
```

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `enabled` | bool | `false` | Enable or disable gossip. Set to `false` for air-gap deployments. |
| `bind` | string | `"0.0.0.0:7946"` | Address and port to bind the gossip listener. |
| `seeds` | array of strings | `[]` | Initial contact points for joining the gossip mesh. |
| `auth_mode` | string | `"required"` | Broadcast authentication policy: `"required"` (default) or `"permissive"` (rollout). Any other value is a startup error. |
| `identity_key` | path | — | Path to this node's Ed25519 PKCS#8 private key, used to sign outbound broadcasts. Required when gossip is enabled with `auth_mode = "required"`. |
| `peer_identities` | table | `{}` | Map of node names to Ed25519 public key paths (named-origin authorization). |
| `node_name` | string | hostname | Human-readable, unique identifier for this node in the mesh. |
| `advertise_bundle_url` | string | — | 0.4.0. The base URL other nodes fetch this node's bundles from, as `scheme://host[:port]` with no path. Set, every generation this node announces carries the by-digest URL. Needs `server.publish_bundles = true`. |
| `reannounce_secs` | integer | `300` | 0.4.0. How often this node announces the generations it holds. |

`[gossip.pull]` (0.4.0) — see [Pulling Bundles over Gossip](#pulling-bundles-over-gossip):

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `enabled` | bool | `false` | Fetch and install the generations other nodes announce. |
| `allowed_hosts` | array of strings | — | **Required.** The hosts a bundle may be fetched from, as `host` or `host:port`, exactly as they appear in the announced URL. |
| `max_bundle_bytes` | integer | — | **Required**, no default. The largest bundle this node will download, in bytes. |
| `insecure` | bool | `false` | Allow `http://` URLs. |
| `ca_cert` | path | — | PEM roots for `https://` peers, replacing the public web roots. |
| `timeout_secs` | integer | `120` | Whole-transfer timeout. |
| `anti_entropy_secs` | integer | `300` | How often the node compares what peers have announced with what it holds and fetches anything it is behind on. |
| `jitter_secs` | integer | `5` | Upper bound of the random delay before an announced generation is fetched. Not applied to an urgent revocation. |

## Pulling Bundles over Gossip

New in 0.4.0, off by default, and in two halves. It needs authenticated gossip.

On every node that should hand out bundles — the signer, and normally every edge, so the signer's link does not serve the whole fleet:

```toml
[server]
publish_bundles = true

[gossip]
advertise_bundle_url = "https://ocsp-1.example"   # this node, as peers reach it
```

`server.publish_bundles = true` serves the bundles a node holds at `GET /.well-known/ahu/<label>.ahu` and `/.well-known/ahu/by-digest/<manifest digest>` on the OCSP listener. The route is unauthenticated — a bundle is public, sealed data — with `ETag`, single byte ranges, and at most 8 transfers at once.

On every node that should fetch:

```toml
[gossip.pull]
enabled          = true
allowed_hosts    = ["signer-1.example", "ocsp-1.example", "ocsp-2.example"]
max_bundle_bytes = 268435456
```

A node that pulls fetches an announced generation that is newer than the one it holds for that CA, checks that the bytes are the announced manifest, and installs them with the admission `hoike import` performs: seal trust, scope authorization, rollback and continuity. It then announces the generation too. A node that was down catches up from repeated announcements.

- **`allowed_hosts` is the security boundary of the fetch.** A URL on another host, off the bundle route, or `http://` without `insecure` is not requested at all. Redirects are not followed, and a failing host is backed off.
- **The seal is the authentication; TLS protects the transfer.** A pulled bundle passes the same checks as a file.
- **A node's first bundle still arrives by file or `hoike import`.** A node with nothing to serve does not start; pull only replaces a generation it already holds.
- **An active signer never pulls. A standby signer does**, so it stays level for failover without a delivery job.
- **Full bundles, and deltas for urgent revocation.** A node that holds a delta's base fetches the delta (`GET /.well-known/ahu/delta/<digest>`) in place of the full bundle and falls back to the full bundle if that fails; see [Signer Mode](/deploy/signer/#delta-generations).
- **Memory.** The download is held in memory, one at a time: budget `max_bundle_bytes` on top of the serving footprint.
- **A node on 0.3.2 pulls no bundle.** It needs each full bundle delivered as a file, as before.

`hoike check` prints `Publish:` and `Pull:` lines for the effective posture. Watch `hoike_bundle_pull_total{ca,result}`; the audit events are `bundle_pull_started`, `bundle_pull_installed`, `bundle_pull_rejected` and `bundle_pull_fork`, and the shipped alerts `HoikeBundlePullFailing` and `HoikeBundlePullFork`.

Upstream tested pull-on-announce between processes on one host over `http://`. The TLS fetch and a real network are not tested. The [runbook](/operate/runbook/steady-state/#pulling-bundles-over-gossip) lists what to know before turning it on.

## Seed Configuration

Seeds are the initial contact points a node uses to join the gossip mesh. They are not special — any existing mesh member can serve as a seed.

**Recommendations:**

- Configure **at least two seeds** for redundancy. If the single seed is down when a new node starts, it cannot join the mesh.
- Seeds do not need to be dedicated infrastructure. Point new nodes at two or three stable, long-lived edge nodes.
- A node does not need to list every member — once it contacts one seed, SWIM propagates the full membership.

```toml
[gossip]
seeds = [
    "edge-a.pki.example:7946",
    "edge-b.pki.example:7946",
    "edge-c.pki.example:7946",
]
```

## Authentication

Gossip broadcasts are authenticated with Ed25519 signatures under an explicit policy, `auth_mode`:

- **`auth_mode = "required"` (default)** — unsigned, unknown, or forged broadcasts are dropped before re-propagation. Every enabled node must configure an `identity_key`, and each authorized origin must appear in `peer_identities`.
- **`auth_mode = "permissive"`** — the rollout mode. Unsigned legacy broadcasts are still accepted, while signed ones are verified and unknown or forged signatures are rejected.

Any other `auth_mode` value fails configuration. The legacy `peer_keys` array (an unbound key list) is **rejected**: a non-empty value fails startup with an error directing you to migrate to `peer_identities`.

### Identity key

Each node signs its generation and urgent-revocation broadcasts with an Ed25519 PKCS#8 private key configured as `identity_key`. Generate one per node:

```bash
openssl genpkey -algorithm ed25519 -out /etc/hoike/gossip/edge-01.key
chmod 600 /etc/hoike/gossip/edge-01.key
openssl pkey -in /etc/hoike/gossip/edge-01.key -pubout -out /etc/hoike/gossip/edge-01.pub
```

hoike has no key-generation command of its own. The first file is the PKCS#8
private key for `identity_key`; the second is the public key other nodes list
under `peer_identities`. Both PEM and DER are accepted. Protect the private
key with file permissions; the public key is not secret.

### Peer identities

The `peer_identities` table maps each peer's `node_name` to the path of its Ed25519 public key file, authorizing that origin by name:

```toml
[gossip.peer_identities]
"edge-02"  = "/etc/hoike/gossip/edge-02.pub"
"signer-1" = "/etc/hoike/gossip/signer-1.pub"
```

The corresponding public keys must be distributed to all nodes that will verify broadcasts from that peer.

### Rolling out authentication

Move a mixed fleet to `auth_mode = "required"` in four steps:

1. **Provision identities** — generate a key pair per node and complete the `peer_identities` map fleet-wide (every node lists every other participant).
2. **Switch to permissive** — set `auth_mode = "permissive"` fleet-wide. Unsigned legacy broadcasts are accepted, signed ones verified, unknown or forged signatures rejected.
3. **Configure `identity_key` everywhere** — once every node signs its broadcasts, permissive mode verifies them all.
4. **Switch to required** — set `auth_mode = "required"` fleet-wide. Unsigned and unknown broadcasts are now dropped.

Mixed fleets stay interoperable at the frame level during the rollout (a one-byte signed-frame wire tag distinguishes the formats).

`hoike check` reports the effective gossip auth mode for the configured file.

### What authentication does not cover

- **SWIM liveness is not authenticated.** Pings, indirect probes, and membership updates travel unsigned; only generation and urgent-revocation broadcasts are signed.
- **Gossip carries broadcasts only** — no bundle bytes and no confidentiality. Nothing on the gossip channel is encrypted. With pull-on-announce the bundle travels over HTTP to the announcing node's OCSP listener, not over gossip.
- **Membership does not authorize a fetch.** SWIM membership is unauthenticated, which is why `[gossip.pull] allowed_hosts` is mandatory and never derived from membership.
- **Announcements are hints, not data.** They carry the bundle **manifest digest** (not just the index digest), so metadata-only generation changes are distinguishable. Every bundle an edge loads is still verified independently via its CMS seal and anti-rollback checks, however it arrived.

## Node Name

`node_name` is a human-readable identifier for the node, used in logs and diagnostics. It must be **unique** across the mesh.

If omitted, hoike defaults to the system hostname. In containerized environments where hostnames may collide, set `node_name` explicitly.

## Failure Detection

SWIM detects failed nodes through a three-phase protocol:

1. **Ping**: A random member is pinged each protocol period.
2. **Ping-req**: If the ping times out, `k` other members are asked to ping the suspect on behalf of the requester (indirect probe).
3. **Suspect → Confirm**: If indirect probes also fail, the node is marked suspect. After a timeout, it is declared failed and removed from the membership list.

Failed nodes stop receiving generation announcements and urgent revocation notices. When they recover, they rejoin via their configured seeds. A node's serving is unaffected either way: it keeps answering from the bundle it has, and picks up new generations from its bundle directory. A node that relies on pull-on-announce for delivery stops receiving generations while it is outside the mesh: check `hoike_bundle_epoch` on it.

## Security Model

> **Gossip is never authoritative.** It is a hint channel for fleet visibility. All trust decisions are made by verifying the bundle itself.

The security boundaries are:

- **Generation announcements and urgent-revocation broadcasts are signed** with the sender's `identity_key`. With `auth_mode = "required"` (the default), unsigned or incorrectly signed broadcasts are dropped before re-propagation. SWIM liveness traffic (pings/acks) is not authenticated.
- **Bundle validity is verified independently** via CMS seal and epoch chain — not via gossip trust. A gossip announcement only says "a new generation exists"; the edge independently verifies every bundle it loads.
- **A compromised gossip node cannot inject bad responses.** Gossip carries no bundle bytes. Without `[gossip.pull]` an announcement triggers no load, and the worst a compromised member can do is misreport the fleet view. With pull on, an announcement can make a node fetch — only from a host in `allowed_hosts`, only under the bundle route — and what it fetches is admitted or refused exactly as a file is.
- **Gossip cannot suppress file delivery.** Edges poll their bundle directory on a schedule regardless of gossip. Where pull-on-announce is the only delivery, disrupting gossip delays new generations; the node keeps serving the one it holds.

## Network Requirements

Gossip uses **UDP** on the configured `bind` port (default 7946).

Firewall rules must allow:

- **Inbound UDP** on the gossip port from all mesh members
- **Outbound UDP** to all mesh members on their gossip port

In environments with strict firewall policies, you may need to allowlist the gossip port between all edge nodes and the signer. If UDP is blocked entirely, disable gossip — you lose the fleet view and pull-on-announce, and nothing else.

Pull-on-announce additionally needs each pulling node to reach the `advertise_bundle_url` of its peers — TCP to their OCSP listener, or whatever fronts it.

## Disabling Gossip

For air-gap deployments or environments where gossip is not feasible:

```toml
[gossip]
enabled = false
```

See [Air-Gap Deployments](/deploy/air-gap/) for the full air-gap configuration guide.
