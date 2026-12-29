---
title: Backup and restore
description: "The rule: the state file and its committed snapshots are one
  backup unit. state.json references snapshots in generations/ by path and
  digest. A backup…"
slug: 0.3/operate/runbook/backup-and-restore
---

**The rule: the state file and its committed snapshots are one backup unit.**
`state.json` references snapshots in `generations/` by path and digest. A
backup of one without the other is not restorable — restore a newer
`state.json` against older snapshots and the referenced file is missing;
restore an older `state.json` and you have rolled back your own high-water
mark.

## What to back up

| Path | Why |
|---|---|
| `/var/lib/hoike/state/` (whole directory, `generations/` **and** `mirror/` included) | Anti-rollback marks plus the exact bytes being served. The unit of recovery. On a signer using a 389 DS feed this also holds the SQL issuance mirror (`mirror/<label>.sqlite3` on the default SQLite backend) — the signer's single copy of truth about which serials were issued. Losing it costs a full reconciliation pass, not correctness. |
| `/etc/hoike/` | Configuration, trust material, seal pins. |
| Signing and seal keys (signer only) | Unless they live in an HSM, in which case back up the HSM per its own procedure. Never back these up to the same medium as the bundles. |
| `/var/lib/hoike/bundles/` | Optional. Re-derivable on a signer; on an enclave edge it is your only copy. |

## How to take it

Stop the writer, or snapshot the filesystem atomically. The state directory is
updated by atomic rename, so a volume snapshot is consistent, but a `tar` of a
live directory can catch `state.json` and `generations/` mid-transition.

```bash
systemctl stop hoike-edge
tar -C /var/lib/hoike -czf hoike-state-$(date -u +%Y%m%dT%H%M%SZ).tar.gz state
systemctl start hoike-edge
```

The `.writer.lock` file in the archive is harmless — it is an empty file and
the lock is kernel-held, not stored.

## How to restore

```bash
systemctl stop hoike-edge
rm -rf /var/lib/hoike/state
tar -C /var/lib/hoike -xzf hoike-state-20261216T120000Z.tar.gz
chown -R hoike:hoike /var/lib/hoike/state
systemctl start hoike-edge
```

Restore to the **same absolute path** the backup was taken from:
`active_bundles` holds resolved paths. Then publish a generation at least as
new as the restored high-water mark — an edge restored from a week-old backup
will reject nothing, but it is serving week-old responses until you do.

Do **not** run `hoike init-state` as part of a recovery. It refuses a
non-empty state directory precisely so that it cannot be used this way, and
its own output says so: *"Existing state is never reset; to recover, restore
marks and snapshots together."*

***
