---
title: Operations runbook
description: A runbook for the people who install, watch and recover a hoike
  deployment. It assumes no Rust. Everything here is a command you run, a file
  you look…
slug: 0.3/operate/runbook
---

A runbook for the people who install, watch and recover a hoike deployment.
It assumes no Rust. Everything here is a command you run, a file you look at,
a metric you alert on, or a number you plan capacity with.

Companion pages:

* [Deployment Packaging](/0.3/deploy/packaging/) — the shipped systemd units, RPM
  spec, compose example and container image, with install commands.
* [Monitoring and Alerting](/0.3/operate/monitoring/) — every metric, the 17 shipped
  alerts and the Grafana dashboard.
* [Configuration Reference](/0.3/reference/configuration/) — every configuration key.
* [Release Artifacts](/0.3/project/release-artifacts/) — which archive or image to
  install on which host.

This runbook tracks `docs/operations.md` in the hoike repository. Every command
in it was exercised against the 0.3.0 binaries, and the 0.3.1 material in [Upgrading a deployment](/0.3/operate/runbook/upgrade/)
and [Key and certificate rotation](/0.3/operate/runbook/rotation/) against a build of `main`. Where a number
is measured, the measurement conditions are stated; where something is
untested, it says so.

## In this runbook

| When you need to | Read |
|---|---|
| Know how long the edges survive without the signer | [The signer outage budget](/0.3/operate/runbook/outage-budget/) |
| Plan hosts, directories and what to back up | [Topologies and what lives where](/0.3/operate/runbook/topologies/) |
| Add a CA | [Bringing a CA online](/0.3/operate/runbook/bringing-a-ca-online/) |
| Know what healthy looks like and which alerts matter | [Steady state and alerts](/0.3/operate/runbook/steady-state/) |
| Recover from a refused bundle or a bad generation | [Failure triage and rollback](/0.3/operate/runbook/failure-triage/) |
| Back up or restore state | [Backup and restore](/0.3/operate/runbook/backup-and-restore/) |
| Move to a new release, or back | [Upgrading a deployment](/0.3/operate/runbook/upgrade/) |
| Rotate a signing or seal key, or change algorithm | [Key and certificate rotation](/0.3/operate/runbook/rotation/) |
| Size a deployment | [Capacity](/0.3/operate/runbook/capacity/) |
| Run an enclave | [Air-gapped operation](/0.3/operate/runbook/air-gap/) |
| Avoid the known traps | [Operational sharp edges](/0.3/operate/runbook/sharp-edges/) |

## Not covered here

* **Live 389 DS, HSM and power-loss qualification.** Feature-enabled tests
  exercise the code paths; they do not establish qualification against real
  directory servers, real HSMs, or sudden power loss.
* **SQL mirror TLS.** The PostgreSQL and MariaDB mirror backends connect
  cleartext (with a loud warning and an explicit `sslmode=disable` /
  `ssl-mode=DISABLED` opt-out) or fail with a connector-not-implemented error.
  Use a TLS tunnel or a host-local socket until the rustls connector lands.
* **RHEL package qualification.** Red Hat Enterprise Linux is supported from
  RHEL 10; RHEL 9 is not a supported platform. `deploy/rpm/hoike.spec` is a
  reference spec that has not yet been built or installed on a RHEL 10 host.
  The `-gnu` release archives need glibc 2.38: they start on RHEL 10
  (measured on AlmaLinux 10) and not on RHEL 9 — see
  [Release Artifacts](/0.3/project/release-artifacts/).
* **General PKIX path building.** Seal admission supports exact certificate
  pins or a bounded direct-issued CA profile, not arbitrary intermediate
  chains or policy processing.
* **Delta bundle installation.** The default `ahu apply` output is an
  unsigned intermediate. Authenticate the inputs and re-seal with a real
  authorised seal before installing one.
