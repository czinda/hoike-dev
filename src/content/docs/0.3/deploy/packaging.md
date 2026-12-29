---
title: Deployment Packaging
description: Since 0.3.0 the repository ships reference packaging for the three
  deployment profiles under deploy/. Everything here is reviewed and, where it
  can be,…
slug: 0.3/deploy/packaging
---

Since 0.3.0 the repository ships reference packaging for the three deployment
profiles under
[`deploy/`](https://github.com/czinda/hoike/tree/main/deploy). Everything here
is reviewed and, where it can be, tested in CI; what has *not* been exercised
on a real target is said so plainly rather than implied to work.

```text
deploy/
├── systemd/      hardened units for edge, signer and combined, plus
│                 sysusers/tmpfiles fragments
├── rpm/          reference spec and the /etc/hoike/hoike.toml template
├── compose/      two-tier example: one signer, two keyless edges
├── prometheus/   alerting rules + promtool unit tests for them
└── grafana/      reference dashboard
```

This page is about the files. Procedure — first start, key rotation, bundle
publication, backup and restore, incident response — is in the
[Operations Runbook](/0.3/operate/runbook/). The Prometheus and Grafana assets are
covered in [Monitoring and Alerting](/0.3/operate/monitoring/). To choose a binary
archive or image, see [Release Artifacts](/0.3/project/release-artifacts/).

## Choosing a profile

| Profile | Unit | Holds keys | Serves OCSP | Use when |
|---|---|---|---|---|
| Edge | `hoike-edge.service` | no | yes | Anything facing untrusted clients. The point of the design: a compromised edge cannot forge a `good` response for a revoked certificate, because it has nothing to sign with. |
| Signer | `hoike-signer.service` | yes | optionally | The tier that reads the revocation source and produces generations. Keep it off the public path. |
| Combined | `hoike-combined.service` | yes | yes | A single-site PKI, a lab, a pilot. Convenient and weaker: a compromise of the responder is a compromise of the signing key. |

Enable exactly one per host. All three use `/var/lib/hoike/state` as the state
directory — its own subdirectory, because `hoike init-state` refuses a state
directory that already contains anything, and `/var/lib/hoike` also holds
`bundles/`. `hoike serve` holds an exclusive lock on the state directory for
its whole life, so two units on one host would fight over it.

## Filesystem layout

| Path | Mode | Owner | Purpose |
|---|---|---|---|
| `/usr/bin/hoike`, `/usr/bin/ahu` | | root | Binaries |
| `/etc/hoike/` | 0750 | `root:hoike` | Configuration, trust material, seal pins |
| `/var/lib/hoike/` | 0700 | `hoike:hoike` | Service home |
| `/var/lib/hoike/state/` | 0700 | `hoike:hoike` | Anti-rollback marks, writer lock, committed snapshots, the issuance mirror |
| `/var/lib/hoike/bundles/` | 0750 | `hoike:hoike` | `<label>.ahu` — written by the signer, read by the edge |

The edge and combined units read `/etc/hoike/hoike.toml`; the signer unit
reads `/etc/hoike/signer.toml`. The signer and combined units also load an
optional environment file (`/etc/hoike/signer.env`, `/etc/hoike/hoike.env`)
for a PKCS#11 PIN or a mirror DSN, which never go in the configuration file.

## systemd

```bash
sudo install -Dm0644 deploy/systemd/hoike-edge.service /etc/systemd/system/hoike-edge.service
sudo install -Dm0644 deploy/systemd/hoike.sysusers.conf /usr/lib/sysusers.d/hoike.conf
sudo install -Dm0644 deploy/systemd/hoike.tmpfiles.conf /usr/lib/tmpfiles.d/hoike.conf
sudo systemd-sysusers
sudo systemd-tmpfiles --create
sudo systemctl daemon-reload
```

Then initialize state once, check, and start:

```bash
sudo -u hoike hoike init-state --config /etc/hoike/hoike.toml
sudo -u hoike hoike check --config /etc/hoike/hoike.toml
sudo systemctl enable --now hoike-edge
```

### Hardening

The units are confined with the usual `Protect*` / `Restrict*` set, an empty
capability bounding set, `NoNewPrivileges`, `MemoryDenyWriteExecute`, a
`@system-service` syscall filter with `@privileged` and `@resources` removed,
address families restricted to IPv4, IPv6 and Unix sockets, and a read-only
view of everything outside the state directory. Verify with:

```bash
systemd-analyze verify deploy/systemd/hoike-edge.service
systemd-analyze security --offline=true deploy/systemd/hoike-edge.service
```

| Unit | `systemd-analyze security` exposure |
|---|---|
| `hoike-edge.service` | **1.1** |
| `hoike-signer.service` | **1.5** |
| `hoike-combined.service` | **1.5** |

Lower is tighter; systemd calls all three "OK". The signer is looser in
exactly three places, each because its job requires it: it writes bundles, it
may open an HSM device (so no `PrivateDevices=` and no `PrivateUsers=`), and a
configured `rotation_command` runs inside its sandbox. CI runs
`systemd-analyze verify` and enforces an exposure threshold, so loosening a
directive has to be argued for in review.

Three things worth knowing before you edit the units:

* **No `Type=notify`.** hoike does not implement `sd_notify`, so systemd
  considers the unit started as soon as the binary execs. Readiness is
  `hoike check` passing, not the unit being active.
* **No automatic restart on upgrade.** A restart drops and retakes the writer
  lock, and `hoike check` should pass against the new binary before it serves.
  The RPM scriptlets deliberately do not restart.
* **Binding below port 1024** needs `CAP_NET_BIND_SERVICE` back in the
  bounding *and* ambient sets. Prefer a high port with a redirect: OCSP
  clients follow the port in the certificate's AIA URL, so 2560 is fine.

## RPM

`deploy/rpm/hoike.spec` builds both binaries with
`tls,metrics,pkcs11,dogtag-sync`, installs the units, the sysusers and
tmpfiles fragments, the Prometheus rules, the Grafana dashboard and a
configuration template, and splits `ahu` into its own subpackage under
Apache-2.0 OR MIT.

> **Not qualified.** Red Hat Enterprise Linux is supported from RHEL 10. This
> spec has not been built with `rpmbuild` or installed on a RHEL 10 host —
> there is no RPM toolchain in the project's CI. Treat it
> as a reviewed starting point: expect to adjust `BuildRequires`, the
> vendored-dependency policy (Fedora and RHEL packaging normally wants
> `cargo vendor` or `%cargo_prep`, not a network build) and the `%license`
> paths. The `embed-webui` feature is omitted on purpose: it needs a Node
> toolchain in the build root, so an RPM-installed `hoike` has no built-in web
> UI unless you serve one with `server.webui.static_dir`.

On RHEL 10 the `-gnu` release archive starts (measured on AlmaLinux 10) and
is the intended route to an HSM-backed signer; PKCS#11 signing from it is
measured against SoftHSM2, not yet on a RHEL 10 host. This spec is the
packaged alternative once it has been built there.
RHEL 9 is not a supported platform: the `-gnu` archive does not start on it
(it needs glibc 2.38) and the musl archive cannot load a PKCS#11 module. See
[Release Artifacts](/0.3/project/release-artifacts/).

### The template does not start, on purpose

The installed `/etc/hoike/hoike.toml` is:

```toml
[server]
mode = "edge"
listen = "127.0.0.1:2560"
max_request = 8192

[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db = "/var/lib/hoike/state"
```

It declares no CA scope, so `hoike check` refuses it until an operator fills
one in. A default configuration that happens to serve something is worse than
one that will not start, because a responder answering for the wrong scope
tells clients nothing while looking healthy.

## Compose

A two-tier example — one signer, two keyless edges, one shared bundle volume
mounted read-only on the edges:

```bash
cd deploy/compose
./make-material.sh                       # CA, CRL, OCSP key, seal pair
podman-compose up --build                # or: docker compose up --build
hoike query --url http://localhost:2560 --cert material/cert-0A.pem --issuer material/ca-cert.pem
```

The edges publish on ports 2560 and 2570. They wait for a signer healthcheck
(`hoike check`, `start_period: 30s`, six retries) because `hoike check` fails
until the first generation exists.

What it shows: the signer writes generations the edges admit only against the
pinned seal certificate; no signing key material is mounted into an edge; each
node keeps its own state directory.

What it does not show: a real revocation source (the signer reads a CRL from a
file — hoike does not fetch URLs), HSM-held keys, or TLS on the management
plane.

**The good serial answers `unauthorized`, and that is correct.** A CRL-backed
signer learns only which certificates are *revoked*. With
`completeness = "partial"`, a serial the bundle does not hold is out of scope,
not provably never-issued, so RFC 9919 asks for `unauthorized` rather than a
signed `unknown`. To answer `good` for a specific population, either pass
`hoike sign --good-serials FILE` (a CLI-only input — there is no configuration
key for it) or use a directory source that sees the whole population and can
prove `authoritative-complete`.

## Container image

`ghcr.io/czinda/hoike`, built from `Containerfile` with the shipped feature set
(`tls,metrics,pkcs11,dogtag-sync,embed-webui`) and published by CI on a push
to `main` (`:main`) or a `v*` tag (`:0.3.2`, `:0.3`, `:latest`).
`linux/amd64` only.

```bash
podman run -p 2560:2560 \
  -v ./hoike.toml:/etc/hoike/hoike.toml:ro \
  -v ./bundles:/var/lib/hoike/bundles:ro \
  -v ./state:/var/lib/hoike/state \
  ghcr.io/czinda/hoike:0.3.2
```

Two things to know before mounting anything:

* **It runs as `nonroot:nonroot`, uid 65532.** Every directory the responder
  writes — the state directory above all — must be writable by that uid.
  `chown -R 65532:65532` the volume, or the first write fails with
  `publish …: I/O error: Permission denied (os error 13)`. The bundle
  directory can stay read-only on an edge.
* **Only 2560 is exposed.** The admin and metrics listeners are
  operator-chosen and deliberately not published by the image; expose them
  explicitly, on a private interface.

State is never created implicitly, in a container either. Initialize the state
volume once with the same image before the first `serve`:

```bash
podman run --rm \
  -v ./hoike.toml:/etc/hoike/hoike.toml:ro \
  -v ./state:/var/lib/hoike/state \
  ghcr.io/czinda/hoike:0.3.2 init-state --config /etc/hoike/hoike.toml
```

The image has no shell. To run a diagnostic, invoke the binary directly:
`podman exec <container> /usr/local/bin/hoike check --config /etc/hoike/hoike.toml`.
`ahu` is at `/usr/local/bin/ahu`.

### How the image is built and tested

The build and runtime base images are pinned to an explicit Debian release on
**both** sides — `rust:1.97-slim-trixie` and
`gcr.io/distroless/cc-debian13:nonroot` — and they must stay equal: the binary
is dynamically linked against the build stage's glibc and the distroless
runtime provides only its own. (The 0.2.0 image broke exactly this rule and
could not start.) The web UI is built in its own Node 24 stage first, so the
embedded UI is always a real build.

`scripts/container-smoke.sh IMAGE` runs the image before CI pushes it:
entrypoint, a bundle signed by the image itself, a served `REVOKED` and `GOOD`
answer, `/metrics`, and the nonroot posture. CI also scans the image's OS
packages and fails on any high or critical vulnerability. Both run on every
pull request, and the image that is pushed is the image that was tested.
