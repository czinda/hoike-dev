# Installation

hoike produces two binaries:

| Binary | Size (default features) | Size (shipped feature set) | Purpose |
|--------|------|------|---------|
| `hoike` | ~13 MB | ~19 MB | OCSP responder, signer, config checker |
| `ahu` | ~3 MB | ~3 MB | Bundle inspection, verification, diffing, patching |

Sizes are for the release profile, stripped, on x86-64 Linux. The released
0.3.0 x86-64 `hoike` is 19.4 MB.

You can install from a release archive, run the container image, or build
from source. The current release is **v0.3.0**. The `main` branch is
version 0.3.1, which adds RSA, ECDSA P-384/P-521 and wider PKCS#11
signing, the `[crypto]` policy, and PKCS#11 probing in `hoike check`
(see [Signature Algorithms and Crypto Policy](../compliance/crypto-agility.html)
and the [Release Notes](../reference/changelog.html)). Until 0.3.1 is
released, those features need a [build from source](#build-from-source).

For systemd units, the RPM spec and the compose example, see
[Deployment and Packaging](../operator/deployment.html).

## Release archives

Each release on the
[GitHub releases page](https://github.com/czinda/hoike/releases) attaches
four archives, `hoike-<tag>-<target>.tar.gz`, each with a `.sha256`
beside it. All are built with the shipped feature set (see
[Feature flags](#feature-flags)). Pick the archive by where it will run:

| Artifact | Runs on | PKCS#11 (HSM) signing |
|---|---|---|
| `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` | glibc **2.38 or later**: RHEL 10, Debian 13, Ubuntu 24.04 and newer. **Not** RHEL 9 (glibc 2.34), Debian 12 (2.36) or Ubuntu 22.04 (2.35), where it exits with ``version `GLIBC_2.38' not found``. | Yes. x86_64 has signed through SoftHSM; aarch64 is the same build, not run. |
| `x86_64-unknown-linux-musl` | Any x86_64 Linux; statically linked. | **No.** A static binary cannot load the vendor module, so a PKCS#11 signer stops at its first pass with `Dynamic loading not supported`. Use it for edge nodes (which hold no key) or file-key signers. |
| `aarch64-apple-darwin` | macOS on Apple silicon. | Built and feature-checked in CI; not exercised against an HSM. |

The 2.38 floor is deliberate -- the `-gnu` archives target current
distributions -- and CI enforces it with `scripts/check-glibc-floor.sh`.
For an HSM-backed signer on RHEL 9, Debian 12 or Ubuntu 22.04, use the
container image with the vendor module mounted in, or build from source on
that host. There is no v0.3.0 archive that can sign through an HSM on
RHEL 9.

Download and check an archive, then install the binaries:

```sh
TAG=v0.3.0
TARGET=x86_64-unknown-linux-gnu
curl -LO "https://github.com/czinda/hoike/releases/download/${TAG}/hoike-${TAG}-${TARGET}.tar.gz"
curl -LO "https://github.com/czinda/hoike/releases/download/${TAG}/hoike-${TAG}-${TARGET}.tar.gz.sha256"
sha256sum -c "hoike-${TAG}-${TARGET}.tar.gz.sha256"

tar xzf "hoike-${TAG}-${TARGET}.tar.gz"
sudo install -m 755 hoike ahu /usr/local/bin/
```

> **Archive contents.** The v0.3.0 archives hold the two binaries only. From
> the next release (0.3.1) on, every archive also carries `LICENSE`,
> `LICENSE-APACHE`, `LICENSE-MIT`, `THIRD-PARTY-LICENSES.md` (the licence
> texts of every statically linked Rust crate and embedded npm package),
> `README.md` and `CHANGELOG.md`, and the packaging step fails if any is
> missing.

## Container image

The image is published to `ghcr.io/czinda/hoike`. The v0.3.0 release is
tagged `0.3.0`, `0.3` and `latest`; pushes to `main` publish further tags
for the branch and commit.

```sh
podman pull ghcr.io/czinda/hoike:0.3.0
```

- **`linux/amd64` only.** No arm64 image is published.
- Built from `Containerfile` with the shipped feature set, on a distroless
  Debian 13 runtime (glibc 2.41 inside), so the host's glibc does not
  matter.
- Runs as **`nonroot`, uid 65532.** Every directory the responder writes
  -- the state directory above all -- must be writable by that uid
  (`chown -R 65532:65532`), or the first write fails with
  `Permission denied (os error 13)`. The bundle directory can stay
  read-only on an edge.
- The entrypoint is `hoike` and the default command is
  `serve --config /etc/hoike/hoike.toml`. Only the OCSP port 2560 is
  exposed; publish admin or metrics listeners yourself, on a private
  interface.
- Images built after 0.3.0 carry the licence files and
  `THIRD-PARTY-LICENSES.md` in `/usr/share/doc/hoike/`; the 0.3.0 image
  has none.

Each image is run end to end by `scripts/container-smoke.sh` (sign, serve,
read back REVOKED and GOOD, scrape `/metrics`, check the nonroot posture)
and scanned for high and critical OS vulnerabilities before it is pushed.

```sh
podman run -d \
  --name hoike \
  -p 2560:2560 \
  -v ./hoike.toml:/etc/hoike/hoike.toml:ro \
  -v ./bundles:/var/lib/hoike/bundles:ro \
  -v ./state:/var/lib/hoike/state \
  ghcr.io/czinda/hoike:0.3.0
```

Initialize the state directory once before the first `serve` (see
[Starting the Responder](./first-responder.md)), for example:

```sh
podman run --rm \
  -v ./hoike.toml:/etc/hoike/hoike.toml:ro \
  -v ./state:/var/lib/hoike/state \
  ghcr.io/czinda/hoike:0.3.0 init-state --config /etc/hoike/hoike.toml
```

To build the image yourself:

```sh
podman build -f Containerfile -t hoike .
```

## Build from source

### Prerequisites

- **Rust.** The repository pins the toolchain (1.97) in
  `rust-toolchain.toml`, which rustup picks up automatically. The declared
  source floor is 1.85, but building `hoike-gossip` needs rustc 1.88 or
  later in practice (foca 2.0.0 enforces its declared requirement).
- **A C compiler, CMake and pkg-config.** AWS-LC is used for RSA CRL
  verification, including in builds without TLS.
  - Debian/Ubuntu: `build-essential cmake pkg-config`
  - Fedora/RHEL: `gcc cmake pkgconf-pkg-config`
  - macOS: Xcode CLT plus `brew install cmake pkg-config`
- **Node.js 24 LTS (24.12 or later) and npm**, only if you build the
  embedded web UI (`embed-webui`).

### Feature flags

**Every crate defaults to `features = []`.** A plain
`cargo build --release` produces a responder with no management plane at
all: no admin or metrics TLS, no `/metrics`, no directory source, no HSM
support and no web UI. That is the right default for a library build and
the wrong one for a deployment, so build with the feature set you intend
to run. The release archives and container image use
`tls,metrics,pkcs11,dogtag-sync,embed-webui`.

| Feature | Without it |
|---------|------------|
| `tls` | `admin_tls` / `metrics_tls` are refused at startup -- management traffic has no trusted path (FTP_TRP.1) |
| `metrics` | `metrics_listen` is refused at startup; no `/metrics` endpoint |
| `dogtag-sync` | No 389 DS source, no issuance mirror, no `authoritative-complete` scopes |
| `pkcs11` | No HSM key custody; file or demo keys only |
| `embed-webui` | No built-in admin UI (`server.webui.static_dir` can still serve one) |

`hoike check` and `hoike serve` refuse a configuration that needs a
feature the binary lacks, rather than starting without it.

### Build

```sh
git clone https://github.com/czinda/hoike.git
cd hoike

# Build the web UI first -- the embed-webui feature compiles webui/dist
# into the binary, and a missing or stale dist silently ships an empty UI.
(cd webui && npm ci --no-audit --no-fund && npm run build)

# The shipped feature set. PKCS#11 loads the vendor library at run time,
# so this builds without an HSM present.
cargo build --release --features tls,metrics,pkcs11,dogtag-sync,embed-webui

# Or a minimal responder: serves pre-signed bundles over plain OCSP and
# nothing else.
cargo build --release
```

The binaries are placed in `target/release/`. Copy them to a directory on
your `PATH`:

```sh
sudo install -m 755 target/release/hoike /usr/local/bin/
sudo install -m 755 target/release/ahu /usr/local/bin/
```

If you only need the bundle library (for example, to integrate ahu into
another tool):

```sh
cargo build --release -p ahu
```

### RPM

`deploy/rpm/hoike.spec` is a reference spec that builds both binaries with
`tls,metrics,pkcs11,dogtag-sync` (no web UI), installs the systemd units
and a configuration template, and splits `ahu` into its own Apache-2.0 OR
MIT subpackage. It has **not** been built with `rpmbuild` or installed on
RHEL 9; treat it as a reviewed starting point. See
[Deployment and Packaging](../operator/deployment.html).

## Verify the installation

```sh
hoike --version
ahu --version
```

Each prints its name and version, for example `hoike 0.3.1` for a build
from current `main` or `hoike 0.3.0` from the v0.3.0 artifacts. Releases
before 0.3.0 answer `error: unexpected argument '--version' found`.

## Next steps

With hoike and ahu installed, proceed to
[Your First Bundle](./first-bundle.md) to create a signed ahu bundle from
a test CA.
