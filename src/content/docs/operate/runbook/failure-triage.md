---
title: "Failure triage and rollback"
description: "An older epoch, or an epoch jumping more than 10 000 generations ahead, was offered for a scope this host has already admitted."
---

## Failure triage by load-failure reason

`hoike_bundle_load_failures_total{ca,reason}` buckets every admission failure
into one of six reasons. Each means something different and three of them must
never be "fixed" by clearing state.

### `reason="rollback"`

An older epoch, or an epoch jumping more than 10 000 generations ahead, was
offered for a scope this host has already admitted.

```
epoch rollback: scope <producer>:<key-hash-prefix> epoch 4 <= high-water 7
epoch jump too large: scope … epoch 100 jumps 99 from high-water 1 (max allowed: 10000)
```

This is the anti-rollback mechanism working. Causes, in order of likelihood:

1. An old bundle was republished — a stale `rsync` source, a restored backup of
   `bundle_dir` without the matching state, a replayed USB stick. **Publish the
   current generation.** Nothing is wrong with the responder.
2. The state directory was restored from a *newer* backup than the bundle
   directory. Restore both from the same point ([Backup and restore](/operate/runbook/backup-and-restore/)).
3. The signer's epoch counter went backwards — it lost its own state, or two
   signers are producing for one scope. That is a fork in disguise; go to
   `fork`.

Do not delete `state.json`. Resetting the high-water mark is exactly the attack
the mark exists to stop, and it discards the only record of what this host has
already served.

### `reason="fork"`

```
fork detected: prev_manifest_digest mismatch for scope <scope>
```

Two divergent chains of generations exist for one CA scope. In practice: a
second signer was brought up for a CA that already had one, or a signer was
restored from a backup and resumed producing from an earlier point while the
original kept going.

With chained generations ([Steady state](/operate/runbook/steady-state/#steady-state)) this is also what an edge reports when the next
epoch names a predecessor other than the generation the edge holds.

Stop one of the two producers before you touch anything else. Decide which
chain is authoritative (the one the fleet has actually been serving — compare
`hoike_bundle_epoch` and the `bundle_id` values in `GET /api/admin/bundles`
across hosts), retire the other signer's state and keys, and republish from
the surviving chain. Only then does the edge admit new generations again.

### `reason="bundle"`

The file is not an admissible bundle: structural failure, digest mismatch,
seal that does not authenticate against configured trust, a producer not
authorised for the scope it claims, a duplicate entry key, or a compressed
bundle (decompression is unimplemented and admission refuses those).

The error names the path and the specific fault. Reproduce with:

```bash
ahu verify /var/lib/hoike/bundles/demo-ca.ahu --config /etc/hoike/hoike.toml
hoike check --config /etc/hoike/hoike.toml
```

`ahu verify` without `--config` checks structure only and says so
(`Structure valid; authenticity not checked.`) — that is not an authentication
result, so do not use it as one.

### `reason="state"`

The state store or its lock failed. Most often: another writer holds
`.writer.lock` (stop it), the directory is not writable by the service user
(the shipped units run as `hoike` with `StateDirectory=hoike`, mode 0700), or
the state file is corrupt.

One state error deserves its own treatment. If you see:

```
durability uncertain after replacing <path>: <reason>. The replacement may or
may not survive a crash — stop writers, inspect the persisted descriptor, and
reopen state before continuing; do not assume the previous generation was
preserved
```

do exactly that: stop the writer, look at `state.json` and `generations/` on
disk, and restart. Do not assume either the old or the new generation survived.

### `reason="io"`

Disk, permissions, a missing bundle, a full filesystem. Check `df`, the mount,
and the unit's `ReadWritePaths`. An edge with a read-only `bundle_dir` is
normal; a read-only *state* directory is not.

### `reason="other"`

Anything unclassified. Read the log line; the error text is specific even when
the bucket is not.

## Rollback of a bad generation

This is the awkward one, and the honest answer is: **you cannot un-publish a
generation that edges have already admitted.** The anti-rollback store exists
to make that impossible, and it does not have an operator override. Plan
accordingly.

What you can do, in order of preference:

1. **Roll forward.** Produce a corrected generation with a higher epoch. This
   is almost always the right answer, and with `urgent_revocation` it is also
   the fast one. The bad generation is replaced on the next edge poll (15 s by
   default) or immediately via `POST /api/admin/bundles/reload`.

2. **Stop the edges** if the bad generation is actively harmful (wrong
   revocation status for a widely used certificate) and you cannot produce a
   corrected one quickly. An edge that is down fails relying parties in a way
   their own policy decides; an edge serving a wrong `good` does not. This is a
   judgement call and it is yours.

3. **Rebuild the state directory from backup** only when the generation was
   admitted by mistake and you control every consumer. This is a recovery, not
   a rollback: stop the writer, restore the paired state and snapshots from
   before the bad generation ([Backup and restore](/operate/runbook/backup-and-restore/)), and publish a corrected generation with an
   epoch *above* the bad one. The restored host will then accept it. Any edge
   you did not restore still holds the higher high-water mark and will reject
   anything at or below it.

Do not attempt rollback by editing `state.json`, deleting
`high_water_marks` entries, or republishing an older file. The first two
destroy the integrity property you deployed this software for; the third is
what `reason="rollback"` is for.
