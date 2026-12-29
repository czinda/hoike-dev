---
title: "Upgrading a deployment"
description: "hoike has no online schema migration to perform: the state file and the bundle format are read by the new binary directly. The procedure is therefore…"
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

**Removed settings.** `issuer_name_hash` and `issuer_key_hash` on a `[[ca]]`
block are refused from this release on: `hoike check` and `hoike serve` stop
with a line that names them. They were parsed and never used — a CA has always
been routed by the scopes in its admitted bundle's manifest. Delete both lines;
nothing about routing changes. To restrict which producer and seal signer may
supply a CA's scope, use `[[storage.seal_authorizations]]` ([Bringing a CA online](/operate/runbook/bringing-a-ca-online/)), which is
enforced at admission. Run the new binary's `hoike check` before the restart,
as above, and this shows up there rather than at startup.

An upgrade does not invalidate anything already published. If you have to back
out, reinstall the previous package and restart — the state directory is
compatible in both directions within a format version, and no generation is
rewritten by the upgrade itself. The exception is the 0.2.0 release: its
binaries predate the committed-snapshot state layout and are not qualified to
read state that 0.3.0 has written, so take a backup of the state directory
([Backup and restore](/operate/runbook/backup-and-restore/)) before a 0.2.0 → 0.3.0 upgrade and back out by restoring it.

Check `CHANGELOG.md` for the release you are moving to before upgrading a
signer; a feature-set or configuration change is called out there.

**0.3.0 → 0.3.1 and back.** 0.3.1 adds the `[crypto]` section, the
non-P-256 `sig_alg` values, and the PKCS#11 `key_id` and `session_pool_size`
settings ([Key and certificate rotation](/operate/runbook/rotation/)). None is required: a 0.3.0 configuration runs unchanged, under
the `compatibility` policy. The settings are one-way, though. A 0.3.0 binary
rejects a configuration file that contains a `[crypto]` section, so remove it
(and any 0.3.1-only setting) before backing out. Bundles are not affected in
either direction: a 0.3.0 edge serves a bundle a 0.3.1 signer produced, since
an edge does not verify the OCSP signatures it serves.

**0.3.1 → 0.3.2 and back.** 0.3.2 adds ML-DSA and RSA seal keys and the
`seal_alg` setting ([Key and certificate rotation](/operate/runbook/rotation/)). A 0.3.1 configuration with a P-256 seal runs
unchanged under the `compatibility` and `enterprise` policies. Under
`high-assurance`, `cnsa-1.0`, `pqc-only` or `cnsa-2.0` it does not: the policy
now covers the seal key and refuses P-256, so provision a conforming seal key
first ([Key and certificate rotation](/operate/runbook/rotation/), "Changing the seal key or algorithm"). Backing out has two
one-way parts. A 0.3.1 binary rejects a configuration that contains
`seal_alg`, and it cannot load an ML-DSA or RSA seal key. And a 0.3.1 edge
does not admit a bundle sealed with ML-DSA or RSA: once a signer has moved
its seal off P-256, every edge that receives its bundles stays on 0.3.2 or
later, or the signer goes back to its P-256 seal key first (the old pin must
still be configured on the edges).

**0.3.2 → 0.4.0 and back.** Four things a 0.3.2 node accepted stop a 0.4.0
node, each with an error that names the fix, and the new binary's `hoike
check` reports all of them before the restart: a `server.mode` that is not
exactly `edge`, `signer` or `combined`; `issuer_name_hash` or
`issuer_key_hash` under `[[ca]]` (delete the lines — they were never read);
`key_rotation.check_interval_hours = 0`; and, for `hoike sign`, a line in
`--good-serials` that is not a serial. A combined node whose first signing
pass fails now keeps serving the generation on disk, so a supervisor that
relied on the exit must watch `hoike_signer_generation_failures_total`
instead. A signer with a `dogtag-sync` source re-reads the whole directory
once on its first sync, which replaces the revocation times and reasons
earlier releases stored wrongly. Everything else that is new — `[signer]`,
`[signer.lease]`, `[audit]`, `[gossip.pull]`, `server.publish_bundles`,
`server.health_listen`, `server.multi_certid`, a CRL `url`,
`incremental_signing`, `urgent_revocation = "delta"` — is off until it is
configured, and a 0.3.2 binary rejects a configuration that contains any of
it, so remove those settings before backing out. Bundles written with them
off are read by 0.3.2 edges as before. Three are one-way for the fleet:
with `chain_generations = true` an edge on 0.3.2 refuses every chained
generation after one it missed, so upgrade every edge first ([Steady state](/operate/runbook/steady-state/#steady-state), "Chained
generations"); an edge on 0.3.2 applies no delta and pulls no bundle, so it
needs each full bundle delivered as a file; and an audit file's chain is
only extended by 0.4.0, so records written after a back-out are not in it.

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
