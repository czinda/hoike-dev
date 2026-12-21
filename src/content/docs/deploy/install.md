---
title: "Installation"
description: "hoike produces two binaries:"
---

hoike produces two binaries:

| Binary | Purpose |
|--------|---------|
| `hoike` | OCSP responder, signer, config checker, diagnostic client |
| `ahu` | Bundle inspection, verification, diffing, patching |

There are three ways to get them: a release archive, the container image, or
a source build. The current release is **%%release.version%%**.

## Release archive

Each release attaches four archives, each with a `.sha256` beside it:

```sh
V=%%release.tag%%
T=x86_64-unknown-linux-gnu     # or aarch64-unknown-linux-gnu,
                               #    x86_64-unknown-linux-musl,
                               #    aarch64-apple-darwin
curl -LO https://github.com/czinda/hoike/releases/download/$V/hoike-$V-$T.tar.gz
curl -LO https://github.com/czinda/hoike/releases/download/$V/hoike-$V-$T.tar.gz.sha256
sha256sum --check hoike-$V-$T.tar.gz.sha256
tar -xzf hoike-$V-$T.tar.gz
sudo install -m 755 hoike ahu /usr/local/bin/
```

Verify the installation:

```sh
hoike --version     # hoike %%release.version%%
ahu --version       # ahu %%release.version%%
```

**Pick the archive deliberately.** The `-gnu` archives need glibc 2.38 or
later: they run on RHEL 10, Debian 13 and Ubuntu 24.04, and do not start on
RHEL 9, Debian 12 or Ubuntu 22.04. Red Hat Enterprise Linux is supported
from RHEL 10. The musl
archive runs on any x86_64 Linux but cannot sign through a PKCS#11 HSM.
[Release Artifacts](/project/release-artifacts/) has the full table.

Released binaries are built with the shipped feature set (below), so they
include admin TLS, Prometheus metrics, PKCS#11, the 389 DS source and the
embedded web UI.

## Container image

```sh
podman pull %%release.image.reference%%
```

The image is `linux/amd64` only, runs as **uid 65532** with no shell, and
exposes only port 2560. Its entrypoint is `hoike`, and the default command is
`serve --config /etc/hoike/hoike.toml`.

State is never created implicitly, so initialize the state volume once, then
serve. Every directory the responder writes must be writable by uid 65532:

```sh
mkdir -p state bundles && sudo chown -R 65532:65532 state

podman run --rm \
  -v ./hoike.toml:/etc/hoike/hoike.toml:ro \
  -v ./state:/var/lib/hoike/state \
  %%release.image.reference%% init-state --config /etc/hoike/hoike.toml

podman run -d --name hoike -p 2560:2560 \
  -v ./hoike.toml:/etc/hoike/hoike.toml:ro \
  -v ./bundles:/var/lib/hoike/bundles:ro \
  -v ./state:/var/lib/hoike/state \
  %%release.image.reference%%
```

The configuration must point `storage.bundle_dir` at
`/var/lib/hoike/bundles` and `storage.state_db` at `/var/lib/hoike/state`.

> **Do not use `ghcr.io/czinda/hoike:0.2.0`.** That image cannot start on any
> host. See [Release Artifacts](/project/release-artifacts/#the-020-image-never-started).

To build the image yourself: `podman build -t hoike .` in a checkout.
[Deployment Packaging](/deploy/packaging/) covers systemd units, the
RPM spec and a two-tier compose example.

## Build from source

### Prerequisites

- **Rust.** The repository pins the toolchain at 1.97 via
  `rust-toolchain.toml`, which [rustup](https://rustup.rs/) picks up
  automatically. The declared source floor is 1.85, but building
  `hoike-gossip` needs rustc 1.88 or later in practice.
- **A C compiler, CMake and pkg-config.** AWS-LC is used for RSA CRL
  verification even in builds without TLS.
  - Debian/Ubuntu: `build-essential cmake pkg-config`
  - Fedora/RHEL: `gcc cmake pkgconf-pkg-config`
  - macOS: Xcode CLT plus `brew install cmake pkg-config`
- **Node.js 24** — only for a build that embeds the web UI.

### Choose a feature set

Every crate defaults to **no optional features**. A plain
`cargo build --release` produces a minimal responder: it serves pre-signed
bundles over plain OCSP and nothing else. That is the right build for an
air-gapped edge, and the wrong one for almost everything else.

```sh
git clone https://github.com/czinda/hoike.git
cd hoike

# The web UI must be built first when embedding it: the build bakes
# webui/dist into the binary, and a missing dist ships an empty UI.
(cd webui && npm ci --no-audit --no-fund && npm run build)

# The shipped feature set: what the release archives and the container
# image are built with.
cargo build --release --locked --features tls,metrics,pkcs11,dogtag-sync,embed-webui

# Or the minimal responder:
cargo build --release --locked
```

| Feature | Without it |
|---------|------------|
| `tls` | `admin_tls` / `metrics_tls` are refused at startup — management traffic has no trusted path |
| `metrics` | `metrics_listen` is refused at startup; no `/metrics` endpoint |
| `dogtag-sync` | No 389 DS source, no issuance mirror, no `authoritative-complete` scopes |
| `pkcs11` | No HSM key custody; file or demo keys only |
| `embed-webui` | No built-in admin UI (`server.webui.static_dir` can still serve one) |

A build never silently ignores configuration it cannot honour: `hoike check`
and `hoike serve` refuse a configuration that needs a feature the binary
lacks.

PKCS#11 links against the vendor module at load time, not build time, so the
shipped feature set builds without an HSM present. Two more features on
`hoike-sign`, `mirror-postgres` and `mirror-mariadb`, add the optional SQL
mirror backends and are not part of the shipped set.

### Install

```sh
ls -lh target/release/hoike target/release/ahu
sudo install -m 755 target/release/hoike target/release/ahu /usr/local/bin/
hoike --version
```

Measured sizes (0.3.0, release profile, stripped, x86-64 Linux):

| | Default features | Shipped feature set |
|---|---|---|
| `hoike` | 12.9 MB | 19.4 MB |
| `ahu` | 3.1 MB | 3.1 MB |

The released %%release.version%% x86-64 binaries are %%release.archives.x86_64-unknown-linux-gnu.hoike_mb%% MB (`hoike`) and %%release.archives.x86_64-unknown-linux-gnu.ahu_mb%% MB (`ahu`).

The release profile uses thin LTO, a single codegen unit and
`panic = "abort"`, so a panicking signer crashes cleanly rather than unwinding
while it holds the state writer lock.

### Just the bundle library

To integrate the ahu format into another tool, build only that crate. It is
Apache-2.0 OR MIT and has no server dependencies:

```sh
cargo build --release -p ahu
```

## Next steps

With hoike and ahu installed, proceed to
[Your First Bundle](/deploy/first-bundle/) to create a signed ahu bundle from
a test CA.
