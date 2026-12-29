---
title: Topologies and what lives where
description: "The signer/edge split is the reason this software exists: the edge
  tier is keyless, so an edge host compromise yields no signing capability. Keep
  it…"
slug: 0.3/operate/runbook/topologies
---

## Topologies

| Profile | `server.mode` | Holds keys | Revocation source | Management plane | Use when |
|---|---|---|---|---|---|
| Combined | `combined` | yes | yes | usually | One host, small CA, lab, or the simplest production start. |
| Signer | `signer` | yes | yes | yes | Separate signing tier: one (or a standby pair) per CA, firewalled away from relying parties. |
| Edge | `edge` | **no** | no | optional | Horizontally scaled serving. Add and remove instances freely; they hold no secrets. |
| Enclave | `edge` | no | no | **no** | Air-gapped serving. Bundles arrive by hand; no admin listener, no metrics listener, no gossip, no forwarding. |

The signer/edge split is the reason this software exists: the edge tier is
keyless, so an edge host compromise yields no signing capability. Keep it that
way — an edge needs `bundle_dir` (read-only is fine) and its own state
directory, nothing else.

`deploy/systemd/` ships a hardened unit per profile;
[Deployment Packaging](/0.3/deploy/packaging/) gives the install commands and the
measured `systemd-analyze security` exposure scores. The container image (`ghcr.io/czinda/hoike`) runs as
`nonroot:nonroot`, **uid 65532**: every volume the responder writes, the state
directory above all, must be writable by that uid or the first write fails with
`Permission denied (os error 13)`. Only port 2560 is exposed; publish the admin
and metrics listeners yourself, on a private interface.

How a bundle gets from signer to edge is your choice and hoike does not do it
for you: a shared read-only volume, `rsync`, an artifact store, or a USB stick.
Automatic pull-on-announce over gossip is in the design document and is **not
implemented** — receiving a generation announcement records it in the fleet
table and nothing more.

***

## What lives where

### Bundle directory

```
<storage.bundle_dir>/<ca.label>.ahu
```

That filename is a convention the server depends on, not a hint. Each
configured `[[ca]]` block makes the server look for exactly
`bundle_dir/<label>.ahu` unless that CA block overrides the path. Publishing
`demo-ca-2026-12-16.ahu` into the bundle directory does nothing; the signer
writes, and the edge reads, `demo-ca.ahu`. Keep your dated archive somewhere
else and publish by atomic rename onto the conventional name.

### State directory

`storage.state_db` names a *directory*:

```
<storage.state_db>/
├── state.json              anti-rollback descriptor
├── .writer.lock            OS advisory exclusive lock (never delete)
├── generations/
│   └── <64-hex>.ahu        immutable committed snapshot; name = SHA-256 of the bundle bytes
└── mirror/                 signer only, 389 DS feeds only
    └── <label>.sqlite3     SQL issuance mirror (default SQLite backend)
```

`state.json` holds three maps:

* `high_water_marks` — the highest epoch admitted per `producer:issuer_key_hash`
  scope. This is the anti-rollback memory.
* `manifest_digests` — the last manifest digest per scope, which is what makes
  a fork detectable.
* `active_bundles` — label → path of the committed snapshot currently being
  served.

The snapshot paths in `active_bundles` are resolved from `storage.state_db`, so
a relative `state_db` yields paths relative to the working directory. Keep
`state_db` absolute in production — `/var/lib/hoike/state` is both the built-in
default and what the shipped units and RPM template use — and restore backups
to the same path.

Give the state directory a path of its own. `hoike init-state` refuses a
directory that contains anything other than `.writer.lock`, because every other
entry is potential recovery material:

```
refusing to initialize state in /var/lib/hoike: directory already contains
'bundles' — restore state and recovery material together instead of
re-initializing
```

So `state_db = "/var/lib/hoike"` with `bundle_dir = "/var/lib/hoike/bundles"`
cannot be initialised at all. Nest neither inside the other.

Obsolete snapshots are deleted when a new generation commits, so
`generations/` normally holds one file per active CA. Expect the state
directory to be roughly the size of your bundles.

**One writer per state directory.** `serve`, `init-state` and `import` each
hold an exclusive `flock` on `.writer.lock` for their whole lifetime. A second
writer fails immediately and says so:

```
Writer lock:  FAIL — state directory lock error: another writer process holds
the state directory lock /var/lib/hoike/state/.writer.lock — one writer per
state directory; stop the other process before restarting
```

Two caveats. The lock is advisory and kernel-held, so the file's *presence* is
not the lock — never "clean up" `.writer.lock`, because removing a live inode
lets a second writer create a fresh unlocked one and bypass exclusion. And
`flock` bounds writers **on one host only**: it gives you nothing against two
hosts mounting the same state directory over NFS. Do not share a state
directory between hosts. Each edge gets its own.

### Configuration

`/etc/hoike/hoike.toml` in the shipped layout, `--config` elsewhere. The
shipped RPM template deliberately does not start: it has no CA scope, so
`hoike check` fails until you add one.

***
