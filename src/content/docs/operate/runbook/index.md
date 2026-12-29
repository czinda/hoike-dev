---
title: "Operations runbook"
description: "A runbook for the people who install, watch and recover a hoike deployment. It assumes no Rust. Everything here is a command you run, a file you look…"
---

A runbook for the people who install, watch and recover a hoike deployment.
It assumes no Rust. Everything here is a command you run, a file you look at,
a metric you alert on, or a number you plan capacity with.

Companion pages:

- [Deployment Packaging](/deploy/packaging/) — the shipped systemd units, RPM
  spec, compose example and container image, with install commands.
- [Monitoring and Alerting](/operate/monitoring/) — every metric, the 30 shipped
  alerts and the Grafana dashboard.
- [Configuration Reference](/reference/configuration/) — every configuration key.
- [Release Artifacts](/project/release-artifacts/) — which archive or image to
  install on which host.

This runbook is `docs/operations.md` from the hoike repository at 0.4.0,
split into pages. Where a number is measured, the measurement conditions are
stated; where something is untested, it says so.

## In this runbook

| When you need to | Read |
|---|---|
| Know how long the edges survive without the signer | [The signer outage budget](/operate/runbook/outage-budget/) |
| Plan hosts, directories and what to back up | [Topologies and what lives where](/operate/runbook/topologies/) |
| Add a CA | [Bringing a CA online](/operate/runbook/bringing-a-ca-online/) |
| Know what healthy looks like and which alerts matter | [Steady state and alerts](/operate/runbook/steady-state/) |
| Recover from a refused bundle or a bad generation | [Failure triage and rollback](/operate/runbook/failure-triage/) |
| Back up or restore state | [Backup and restore](/operate/runbook/backup-and-restore/) |
| Move to a new release, or back | [Upgrading a deployment](/operate/runbook/upgrade/) |
| Rotate a signing or seal key, or change algorithm | [Key and certificate rotation](/operate/runbook/rotation/) |
| Size a deployment | [Capacity](/operate/runbook/capacity/) |
| Run an enclave | [Air-gapped operation](/operate/runbook/air-gap/) |
| Avoid the known traps | [Operational sharp edges](/operate/runbook/sharp-edges/) |

## Not covered here

- **HSM qualification.** Feature-enabled tests exercise the code paths; they
  do not establish qualification against real HSMs.
- **Power loss on real storage.** Installation is tested against process
  death at every step and against every state a power cut could leave under
  a strict durability model ([`docs/qualification/durability.md`](https://github.com/czinda/hoike/blob/v0.4.0/docs/qualification/durability.md)). No test
  uses a real block layer, and none can detect a drive or controller that
  acknowledges a flush it did not perform — put the state directory on
  storage with power-loss protection. The SQL mirror and the signer's own
  write path are not covered.
- **A Dogtag CA's own directory.** The change feeds run against 389 DS 2.5
  and 3.1 on records the tests write in Dogtag's form
  ([`docs/qualification/389ds.md`](https://github.com/czinda/hoike/blob/v0.4.0/docs/qualification/389ds.md)). No run has used a directory populated by a
  Dogtag CA, or more than 2,500 records.
- **SQL mirror TLS beyond the tested servers.** The PostgreSQL and MariaDB
  mirror connections verify the server against `mirror_tls_ca` (README, "SQL
  backend TLS posture"; [`docs/qualification/sql-mirrors.md`](https://github.com/czinda/hoike/blob/v0.4.0/docs/qualification/sql-mirrors.md) for what was run).
  Managed and clustered databases, servers limited to TLS 1.1 or older, and
  certificate revocation checking are not covered, and the MariaDB client
  also trusts the public web roots.
- **RHEL package qualification.** Red Hat Enterprise Linux is supported from
  RHEL 10; RHEL 9 is not a supported platform. `deploy/rpm/hoike.spec` is a
  reference spec; `deploy/README.md` records that it has not yet been built or
  installed on a RHEL 10 host.
- **General PKIX path building.** Seal admission supports exact certificate
  pins or a bounded direct-issued CA profile, not arbitrary intermediate
  chains or policy processing.
- **Delta bundle installation.** A delta written by a hoike signer names
  the bundle it produces and installs as that bundle. For any other delta the
  default `ahu apply` output is an unsigned intermediate: authenticate the
  inputs and re-seal with a real authorised seal before installing one.
- **Delta generations.** A running signer writes one for an urgent
  revocation only; `hoike sign --config --delta-out` and `ahu delta` build
  one by hand between any two generations. One generation back, and an
  urgent one lives no longer than the generation it was built on. Run
  between processes on one host with small bundles; no measurement at scale.
