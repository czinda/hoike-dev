# Release Artifacts

Every tagged release publishes four binary archives and one container image.
This page says what each one is, how to verify it, and — because the answer is
not "any of them" — which one runs on which host.

The current release is **0.3.0** (tag `v0.3.0`, 2026-12-16):
[github.com/czinda/hoike/releases/tag/v0.3.0](https://github.com/czinda/hoike/releases/tag/v0.3.0).

## What is published

| Artifact | Download | Contents |
|---|---|---|
| `hoike-v0.3.0-x86_64-unknown-linux-gnu.tar.gz` | 9.2 MB | `hoike` (19.4 MB) and `ahu` (3.1 MB), dynamically linked against glibc |
| `hoike-v0.3.0-aarch64-unknown-linux-gnu.tar.gz` | 8.7 MB | `hoike` (16.5 MB) and `ahu` (2.7 MB), dynamically linked against glibc |
| `hoike-v0.3.0-x86_64-unknown-linux-musl.tar.gz` | 9.3 MB | `hoike` (19.5 MB) and `ahu` (3.2 MB), statically linked |
| `hoike-v0.3.0-aarch64-apple-darwin.tar.gz` | 8.1 MB | `hoike` (15.3 MB) and `ahu` (2.5 MB) for macOS on Apple silicon |
| `ghcr.io/czinda/hoike:0.3.0` | — | Container image, `linux/amd64` only |

Each archive has a `.sha256` file beside it. All four binaries are built with
the **shipped feature set** — `tls,metrics,pkcs11,dogtag-sync,embed-webui` —
so a released `hoike` has admin and metrics TLS, the Prometheus listener, the
389 DS source, PKCS#11 support and the embedded web UI. (0.2.0 was built with
cargo's defaults and had none of them; see the
[Release Notes](./release-notes.md).)

## Verifying a download

```bash
curl -LO https://github.com/czinda/hoike/releases/download/v0.3.0/hoike-v0.3.0-x86_64-unknown-linux-gnu.tar.gz
curl -LO https://github.com/czinda/hoike/releases/download/v0.3.0/hoike-v0.3.0-x86_64-unknown-linux-gnu.tar.gz.sha256
sha256sum --check hoike-v0.3.0-x86_64-unknown-linux-gnu.tar.gz.sha256
tar -xzf hoike-v0.3.0-x86_64-unknown-linux-gnu.tar.gz
./hoike --version      # hoike 0.3.0
./ahu --version        # ahu 0.3.0
```

The release job verifies all four checksums itself before it publishes, and
refuses to publish a `hoike` that cannot serve a `metrics_listen`
configuration — the check that would have caught a feature-less build.

The archives are not signed and carry no SBOM or provenance attestation. The
checksum protects against a corrupted download, not against a compromised
release page.

## Which archive runs where

The table records what was actually run against the 0.3.0 artifacts. Where a
cell was not run, it says so.

| Artifact | Runs on | PKCS#11 (HSM) signing |
|---|---|---|
| `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` | glibc **2.38 or later**: RHEL 10 / AlmaLinux 10, Debian 13, Ubuntu 24.04 and newer. **Not** RHEL 9 (glibc 2.34), Debian 12 (2.36) or Ubuntu 22.04 (2.35), where it exits with `version 'GLIBC_2.38' not found`. Run on x86_64; the aarch64 floor is read from the binary. | Yes: the x86_64 archive signed a bundle through SoftHSM2. aarch64 is the same build, not run. |
| `x86_64-unknown-linux-musl` | Any x86_64 Linux; statically linked. | **No.** A static musl binary cannot load a shared library, so a PKCS#11 signer stops at its first pass with `Dynamic loading not supported`. Use it for edge nodes, which hold no key, or for file-key signers. |
| `aarch64-apple-darwin` | macOS on Apple silicon. | Built and feature-checked in CI; not exercised against an HSM. |
| Container image | Any `linux/amd64` container host (glibc 2.41 inside the image). | The vendor module must be present inside the container; not exercised in CI. |

Put together:

- **Edge node, any distribution** — the musl archive or the container image.
  An edge holds no key, so the PKCS#11 limit does not apply.
- **Signer with a file key** — any archive that starts on the host.
- **Signer with an HSM on RHEL 10, Debian 13, Ubuntu 24.04** — the `-gnu`
  archive.
- **Signer with an HSM on RHEL 9, Debian 12, Ubuntu 22.04** — there is no
  0.3.0 archive for this. Use the container image with the vendor module
  mounted in, or [build from source](../quickstart/install.md#build-from-source)
  on that host.

### Why the glibc floor is 2.38

The floor comes from the build host's headers, not from hoike's code. AWS-LC's
C sources, compiled against the CI runner's glibc 2.39 headers, bind `sscanf`
and `strtol` to their C23 variants (`__isoc23_sscanf`, `__isoc23_strtol`),
which first appear in glibc 2.38. The `ahu` binary alone needs only 2.34.

The floor is **deliberately kept at 2.38**: the `-gnu` archives target current
distributions, and older ones are served by the container image and source
builds. From the next release CI holds it there with
`scripts/check-glibc-floor.sh`, which fails a release build whose binaries
need anything newer — so the floor cannot drift upward with the runner image
without someone choosing to move it.

## Container image

```bash
podman pull ghcr.io/czinda/hoike:0.3.0
```

| Tag | Points at |
|---|---|
| `:0.3.0`, `:0.3`, `:latest`, `:sha-97d6b50` | The 0.3.0 release, `sha256:62cd6f4f6c514cad0dd969c3a6e2332ee2a399fcc9d7479f0a610c43843abd79` |
| `:main` | The most recent build of the `main` branch. Not a release. |
| `:0.2.0` | **Do not use.** That image cannot start — see below. |

Pin by digest in production; tags other than the full version move.

The image is `rust:1.97-slim-trixie` for the build and
`gcr.io/distroless/cc-debian13:nonroot` at run time: no shell, no package
manager, glibc 2.41, 14 OS packages. It runs as **uid 65532** and exposes only
port 2560. Before the 0.3.0 image was pushed, CI ran it end to end
(`scripts/container-smoke.sh` — entrypoint, a bundle signed by the image
itself, a served `REVOKED` and `GOOD` answer, `/metrics`, the nonroot posture)
and scanned its OS packages for high and critical vulnerabilities: none. The
exact image that was tested is the one that was pushed.

[Deployment Packaging](../operator/deployment.md#container-image) covers
volumes, ownership and ports.

### The 0.2.0 image never started

The `0.2.0` image built on a floating `rust:1.97-slim` (Debian 13, glibc 2.41)
and ran on `distroless/cc-debian12` (glibc 2.36), so the binary could not find
its C library and exited before printing anything. Nothing tested the image
before it was pushed. Both base images are now pinned to the same Debian
release, and the smoke test above gates every push.

## Known issues in the 0.3.0 artifacts

Found by running the published artifacts after the release. The tag is
immutable; the fixes are in the next release.

| Issue | Status |
|---|---|
| The `-gnu` archives need glibc 2.38 and do not start on RHEL 9, Debian 12 or Ubuntu 22.04. | **By decision.** The floor stays at 2.38; it is now documented here and gated in CI. |
| The musl archive cannot sign through PKCS#11. | **Inherent** to a static binary. Documented; use it for edges and file-key signers. |
| The archives hold `hoike` and `ahu` and nothing else — no licence texts; the image holds none either. | **Fixed for the next release.** Archives add `LICENSE`, `LICENSE-APACHE`, `LICENSE-MIT`, `THIRD-PARTY-LICENSES.md`, `README.md` and `CHANGELOG.md`; the image carries the licence files and notices in `/usr/share/doc/hoike/`. Until then the texts are in the [source repository](https://github.com/czinda/hoike). |

## Licensing of what you download

The `hoike` binary is GPL-3.0-or-later. The `ahu` binary and library are
Apache-2.0 OR MIT, so other responders can implement against the reference
reader. `cargo deny` enforces that split in CI, along with a ban on a second
TLS stack.

From the next release each archive and the image also carry
`THIRD-PARTY-LICENSES.md`: the licence texts of the 307 Rust crates the
binaries statically link and of the 24 npm packages the embedded web UI is
built from. It is generated from the lockfiles, and CI fails a dependency
change that does not regenerate it.
