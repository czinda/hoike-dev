---
title: Upgrading a deployment
description: "hoike has no online schema migration to perform: the state file
  and the bundle format are read by the new binary directly. The procedure is
  therefore…"
slug: 0.3/operate/runbook/upgrade
---

hoike has no online schema migration to perform: the state file and the bundle
format are read by the new binary directly. The procedure is therefore
ordinary, with one ordering rule.

**Upgrade edges before signers.** A new signer may produce a bundle an older
edge cannot admit; the reverse is not true within a format version.

Per host:

```bash
hoike check --config /etc/hoike/hoike.toml     # with the OLD binary: baseline
dnf upgrade hoike                              # or your deployment mechanism
hoike check --config /etc/hoike/hoike.toml     # with the NEW binary, before restart
systemctl restart hoike-edge
```

The shipped RPM deliberately does **not** restart the service on upgrade. You
choose the moment. Roll one edge at a time and confirm it is answering before
moving on:

```bash
hoike query --url http://127.0.0.1:2560 --cert /etc/pki/leaf.pem --issuer /etc/pki/demo-ca.pem
```

An upgrade does not invalidate anything already published. If you have to back
out, reinstall the previous package and restart — the state directory is
compatible in both directions between 0.3.x builds, and no generation is
rewritten by the upgrade itself. The exception is the 0.2.0 release: its
binaries are not qualified to read state written by 0.3.0, so backing out that
far means restoring the pre-upgrade backup of the state directory ([Backup and restore](/0.3/operate/runbook/backup-and-restore/)) along
with the old binary.

Check the [Release Notes](/0.3/project/release-notes/) for the release you
are moving to before upgrading a signer; a feature-set or configuration change
is called out there. [Upgrading](/0.3/operate/upgrading/) lists the per-version
breaking changes.

**0.3.0 → 0.3.1 and back.** 0.3.1 adds the `[crypto]` section, the
non-P-256 `sig_alg` values, and the PKCS#11 `key_id` and `session_pool_size`
settings ([Key and certificate rotation](/0.3/operate/runbook/rotation/)). None is required: a 0.3.0 configuration runs unchanged, under
the `compatibility` policy. The settings are one-way, though. A 0.3.0 binary
rejects a configuration file that contains a `[crypto]` section, so remove it
(and any 0.3.1-only setting) before backing out. Bundles are not affected in
either direction: a 0.3.0 edge serves a bundle a 0.3.1 signer produced, since
an edge does not verify the OCSP signatures it serves.

**0.3.1 → 0.3.2 and back.** 0.3.2 adds ML-DSA and RSA seal keys and the
`seal_alg` setting ([Key and certificate rotation](/0.3/operate/runbook/rotation/)). A 0.3.1 configuration with a P-256 seal runs
unchanged under the `compatibility` and `enterprise` policies. Under
`high-assurance`, `cnsa-1.0`, `pqc-only` or `cnsa-2.0` it does not: the policy
now covers the seal key and refuses P-256, so provision a conforming seal key
first ([Key and certificate rotation](/0.3/operate/runbook/rotation/), "Changing the seal key or algorithm"). Backing out has two
one-way parts. A 0.3.1 binary rejects a configuration that contains
`seal_alg`, and it cannot load an ML-DSA or RSA seal key. And a 0.3.1 edge
does not admit a bundle sealed with ML-DSA or RSA: once a signer has moved
its seal off P-256, every edge that receives its bundles stays on 0.3.2 or
later, or the signer goes back to its P-256 seal key first (the old pin must
still be configured on the edges).

## The two migrations that are not automatic

**Dogtag mirror checkpoints.** A signer using a 389 DS feed keeps its issuance
state in the SQL mirror (`state_db/mirror/<label>.sqlite3` for the default
SQLite backend). A legacy JSON checkpoint is imported on the first open of a
binding, and an interrupted import simply re-runs on the next open — nothing
to do. A legacy *cookie-only* checkpoint file cannot be imported and requires
reconstruction: the feed establishes its cursor with one full-poll
reconciliation on first start after the upgrade. Expect one slow first pass and
do not interpret it as a bootstrap.

**Gossip message authentication.** `gossip.auth_mode` defaults to `"required"`.
Turning a previously unauthenticated fleet on is a staged rollout, in this
order: provision an `identity_key` and the `peer_identities` map on every node →
set `auth_mode = "permissive"` fleet-wide (unsigned legacy broadcasts still
accepted, forged signed frames already rejected) → let every node start signing
→ switch to `"required"`. Skipping to `"required"` before every peer is
provisioned partitions the fleet's broadcast plane. `hoike check` reports the
effective mode and whether unsigned frames are accepted.

***
