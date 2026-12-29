---
title: "Release Artifacts"
description: "Every tagged release publishes four binary archives and one container image. This page says what each one is, how to verify it, and — because the…"
---

Every tagged release publishes four binary archives and one container image.
This page says what each one is, how to verify it, and — because the answer is
not "any of them" — which one runs on which host.

The current release is **%%release.version%%** (tag `%%release.tag%%`, %%release.manual.released%%):
[github.com/czinda/hoike/releases/tag/%%release.tag%%](%%release.release_url%%).
The sizes, checksums, digest and glibc floor on this page were read from the
published %%release.version%% artifacts after the release. The
per-distribution, PKCS#11 and OpenSSL results were measured on the 0.3.2
artifacts and have not been run again; each place says which.

## What is published

| Artifact | Download | Contents |
|---|---|---|
| `hoike-%%release.tag%%-x86_64-unknown-linux-gnu.tar.gz` | %%release.archives.x86_64-unknown-linux-gnu.size_mb%% MB | `hoike` (%%release.archives.x86_64-unknown-linux-gnu.hoike_mb%% MB) and `ahu` (%%release.archives.x86_64-unknown-linux-gnu.ahu_mb%% MB), dynamically linked against glibc |
| `hoike-%%release.tag%%-aarch64-unknown-linux-gnu.tar.gz` | %%release.archives.aarch64-unknown-linux-gnu.size_mb%% MB | `hoike` (%%release.archives.aarch64-unknown-linux-gnu.hoike_mb%% MB) and `ahu` (%%release.archives.aarch64-unknown-linux-gnu.ahu_mb%% MB), dynamically linked against glibc |
| `hoike-%%release.tag%%-x86_64-unknown-linux-musl.tar.gz` | %%release.archives.x86_64-unknown-linux-musl.size_mb%% MB | `hoike` (%%release.archives.x86_64-unknown-linux-musl.hoike_mb%% MB) and `ahu` (%%release.archives.x86_64-unknown-linux-musl.ahu_mb%% MB), statically linked |
| `hoike-%%release.tag%%-aarch64-apple-darwin.tar.gz` | %%release.archives.aarch64-apple-darwin.size_mb%% MB | `hoike` (%%release.archives.aarch64-apple-darwin.hoike_mb%% MB) and `ahu` (%%release.archives.aarch64-apple-darwin.ahu_mb%% MB) for macOS on Apple silicon |
| `%%release.image.reference%%` | — | Container image, `linux/amd64` only |

Each archive has a `.sha256` file beside it, and from 0.3.1 also holds
`LICENSE`, `LICENSE-APACHE`, `LICENSE-MIT`, `THIRD-PARTY-LICENSES.md`,
`README.md` and `CHANGELOG.md` next to the two binaries. All four binaries
are built with the **shipped feature set** —
`tls,metrics,pkcs11,dogtag-sync,embed-webui` — so a released `hoike` has admin
and metrics TLS, the Prometheus listener, the 389 DS source, PKCS#11 support
and the embedded web UI. (0.2.0 was built with cargo's defaults and had none
of them; see the [Release Notes](/project/release-notes/).)

`ahu` has linked AWS-LC since 0.3.1, to verify RSA and the larger ECDSA
curves; that is why it is 6.0 MB on x86_64 against 3.1 MB in 0.3.0.

## Verifying a download

```bash
curl -LO https://github.com/czinda/hoike/releases/download/%%release.tag%%/hoike-%%release.tag%%-x86_64-unknown-linux-gnu.tar.gz
curl -LO https://github.com/czinda/hoike/releases/download/%%release.tag%%/hoike-%%release.tag%%-x86_64-unknown-linux-gnu.tar.gz.sha256
sha256sum --check hoike-%%release.tag%%-x86_64-unknown-linux-gnu.tar.gz.sha256
tar -xzf hoike-%%release.tag%%-x86_64-unknown-linux-gnu.tar.gz
./hoike --version      # hoike %%release.version%%
./ahu --version        # ahu %%release.version%%
```

The archive unpacks into the current directory: the two binaries and the six
text files, with no top-level folder.

The release job verifies all four checksums itself before it publishes, and
refuses to publish a `hoike` that cannot serve a `metrics_listen`
configuration — the check that would have caught a feature-less build.

The archives are not signed and carry no SBOM or provenance attestation. The
checksum protects against a corrupted download, not against a compromised
release page.

## Which archive runs where

The table records what was run against the 0.3.2 artifacts. Against 0.4.0,
the two x86_64 Linux archives were downloaded, their checksums verified, and
both binaries run on Ubuntu 24.04 (glibc 2.39): `--version`, `--help` for
every command, and a `hoike sign` whose bundle `ahu verify --structure-only`
accepted. The distribution matrix and the PKCS#11 runs below were not
repeated. Where a cell was not run, it says so.

| Artifact | Runs on | PKCS#11 (HSM) signing |
|---|---|---|
| `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` | glibc **2.38 or later**: RHEL 10 / AlmaLinux 10, Debian 13, Ubuntu 24.04 and newer. **Not** RHEL 9 (glibc 2.34), Debian 12 (2.36) or Ubuntu 22.04 (2.35), where it exits with `version 'GLIBC_2.38' not found`. The x86_64 archive was run on all six (AlmaLinux standing in for RHEL): it starts on the first three and is refused on the last three. The aarch64 floor is read from the binary; that archive was not run. | Yes: the x86_64 archive passed the `hoike check` token probe and signed bundles through SoftHSM2 with an RSA 3072 key (`rsa-pss-sha384`) and with a P-256 key under a delegated responder certificate; OpenSSL 3.5 verified the served answers from both. The RSA 4096 (`rsa-pkcs1-sha512`) and P-384 keys run against the 0.3.1 archive were not run again. aarch64 is the same build, not run. |
| `x86_64-unknown-linux-musl` | Any x86_64 Linux; statically linked. Started on all six distributions above, RHEL 9-level glibc included, and served an ML-DSA bundle as an edge. | **No.** A static musl binary cannot load a shared library, so `hoike check` and `hoike serve` fail the PKCS#11 probe with `Dynamic loading not supported` (0.3.0 only failed at the first signing pass). Use it for edge nodes, which hold no key, or for file-key signers. |
| `aarch64-apple-darwin` | macOS on Apple silicon. | Built and feature-checked in CI; not exercised against an HSM. |
| Container image | Any `linux/amd64` container host (glibc 2.41 inside the image). | The vendor module must be present inside the container; not exercised in CI. |

Put together:

- **Edge node, any distribution** — the musl archive or the container image.
  An edge holds no key, so the PKCS#11 limit does not apply.
- **Signer with a file key** — any archive that starts on the host.
- **Signer with an HSM on RHEL 10, Debian 13, Ubuntu 24.04** — the `-gnu`
  archive.
- **Signer with an HSM on Debian 12 or Ubuntu 22.04** — there is no archive
  for this. Use the container image with the vendor module mounted in, or
  [build from source](/deploy/install/#build-from-source) on that
  host.

**Red Hat Enterprise Linux is supported from RHEL 10.** RHEL 9 is not a
supported platform: the `-gnu` archives do not start on it, and that is by
decision, not an open defect. On RHEL 10 the `-gnu` archive is measured to
start (on AlmaLinux 10, glibc 2.39). PKCS#11 signing from that archive is
measured against SoftHSM2, not yet on a RHEL 10 host, and the
[RPM spec](/deploy/packaging/) has not been built there
([czinda/hoike#15](https://github.com/czinda/hoike/issues/15),
[#48](https://github.com/czinda/hoike/issues/48)).

### Signing and sealing with the released binary

Measured on 0.3.2, not repeated on 0.4.0. Two things 0.3.2 adds were run
against the published 0.3.2 x86_64 `-gnu` archive rather than a development
build:

- **An ML-DSA key as OpenSSL writes it.** `hoike sign` produced a bundle from
  an ML-DSA-65 CA key generated by a plain `openssl genpkey` (OpenSSL 3.5, the
  `both` encoding that 0.3.1 refused). An edge running the same release served
  it, and `openssl ocsp` verified the `good` and `revoked` answers.
- **ML-DSA and RSA seals.** The same bundle was sealed once with an ML-DSA-87
  key and once with an RSA 3072 key (`--seal-alg rsa-pss-sha384`).
  `ahu verify` authenticated both against a pinned seal certificate, reported
  the algorithm and manifest digest, and refused the bundle under a different
  pin. Releases up to 0.3.1 cannot load either seal key.

See [CMS Seals](/evaluate/cms-seals/) and
[Post-Quantum Signing](/evaluate/post-quantum/#ml-dsa-key-files).

### Why the glibc floor is 2.38

The floor comes from the build host's headers, not from hoike's code. AWS-LC's
C sources, compiled against the CI runner's glibc 2.39 headers, bind `sscanf`
and `strtol` to their C23 variants (`__isoc23_sscanf`, `__isoc23_strtol`),
which first appear in glibc 2.38. Since 0.3.1 `ahu` links AWS-LC too and has
the same 2.38 floor; the 0.3.0 `ahu` needed only 2.34.

The floor is **deliberately kept at 2.38**: the `-gnu` archives target current
distributions, and older ones are served by the container image and source
builds. From 0.3.1 CI holds it there with
`scripts/check-glibc-floor.sh`, which fails a release build whose binaries
need anything newer — so the floor cannot drift upward with the runner image
without someone choosing to move it. The four `-gnu` binaries of 0.4.0 need
nothing newer than %%release.glibc_floor%%, read from the published archives.

## Container image

```bash
podman pull %%release.image.reference%%
```

| Tag | Points at |
|---|---|
| `:%%release.version%%`, `:%%release.minor%%`, `:latest`, `:%%release.image.sha_tag%%` | The %%release.version%% release |
| `:0.3.1`, `:sha-70ce45b` | The 0.3.1 release |
| `:0.3.0`, `:sha-97d6b50` | The 0.3.0 release |
| `:main` | The most recent build of the `main` branch. Not a release. |
| `:0.2.0` | **Do not use.** That image cannot start — see below. |

Pin by digest in production; tags other than the full version move. The
release digests, as the registry reports them:

```text
%%release.version%%  %%release.image.digest%%
0.3.1  sha256:f837b697ca621e9bcb1940a5a02bb04a33a95502de4483fed8053cd98604507f
0.3.0  sha256:62cd6f4f6c514cad0dd969c3a6e2332ee2a399fcc9d7479f0a610c43843abd79
```

The image is `rust:1.97-slim-trixie` for the build and
`gcr.io/distroless/cc-debian13:nonroot` at run time: no shell, no package
manager, glibc 2.41, 14 OS packages. It runs as **uid 65532** and exposes only
port 2560. From 0.3.1 it carries the licence files and third-party notices in
`/usr/share/doc/hoike/`. Before an image is pushed, CI runs it end to end
(`scripts/container-smoke.sh` — entrypoint, a bundle signed by the image
itself, a served `REVOKED` and `GOOD` answer, `/metrics`, the nonroot posture)
and scans its OS packages for high and critical vulnerabilities. The exact
image that was tested is the one that is pushed. The digest above was
read from the registry after the release; the image was not pulled and run
again afterwards.

[Deployment Packaging](/deploy/packaging/#container-image) covers
volumes, ownership and ports.

### The 0.2.0 image never started

The `0.2.0` image built on a floating `rust:1.97-slim` (Debian 13, glibc 2.41)
and ran on `distroless/cc-debian12` (glibc 2.36), so the binary could not find
its C library and exited before printing anything. Nothing tested the image
before it was pushed. Both base images are now pinned to the same Debian
release, and the smoke test above gates every push.

## Known issues in the 0.3.0 artifacts

Found by running the published 0.3.0 artifacts after the release. That tag is
immutable; 0.3.1 is the release that carries the fixes.

| Issue | Status |
|---|---|
| The `-gnu` archives need glibc 2.38 and do not start on RHEL 9, Debian 12 or Ubuntu 22.04. | **By decision.** The floor stays at 2.38; it is now documented here and gated in CI. |
| The musl archive cannot sign through PKCS#11. | **Inherent** to a static binary. Documented; use it for edges and file-key signers. |
| The archives hold `hoike` and `ahu` and nothing else — no licence texts; the image holds none either. | **Fixed in 0.3.1.** Archives add `LICENSE`, `LICENSE-APACHE`, `LICENSE-MIT`, `THIRD-PARTY-LICENSES.md`, `README.md` and `CHANGELOG.md`; the image carries the licence files and notices in `/usr/share/doc/hoike/`. |

## Licensing of what you download

The `hoike` binary is GPL-3.0-or-later. The `ahu` binary and library are
Apache-2.0 OR MIT, so other responders can implement against the reference
reader. `cargo deny` enforces that split in CI, along with a ban on a second
TLS stack.

From 0.3.1 each archive and the image also carry
`THIRD-PARTY-LICENSES.md`: the licence texts of the Rust crates the binaries
statically link (311 in 0.4.0) and of the 24 npm packages the embedded web UI
is built from. It is generated from the lockfiles, and CI fails a dependency
change that does not regenerate it.
