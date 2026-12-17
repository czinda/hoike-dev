# Development Setup

This page covers everything needed to build, run, and develop hoike from
source.

## Prerequisites

| Requirement | Version | Notes |
|-------------|---------|-------|
| Rust | 1.85+ (source floor) | Edition 2024. Install via [rustup](https://rustup.rs/). Building `hoike-gossip` needs rustc ≥ 1.88 in practice (foca 2.0.0 enforces its declared requirement); the repository pins the dev/CI toolchain at 1.97 via `rust-toolchain.toml`, which rustup picks up automatically. |
| C compiler, CMake, pkg-config | Any | AWS-LC is used for RSA CRL verification even in builds without TLS. Debian/Ubuntu: `build-essential cmake pkg-config`; Fedora/RHEL: `gcc cmake pkgconf-pkg-config`; macOS: Xcode CLT plus Homebrew `cmake pkg-config`. |
| Node.js and npm | 24 LTS (24.12 or later) | Only to build the embedded web UI (`embed-webui`); CI and the container image use Node 24 |
| OpenSSL | 3.x | Test certificate generation, and the OpenSSL interop tests (`crypto_agility.rs`), which skip without it |
| SoftHSM2, OpenSC (`pkcs11-tool`) | Any | Optional: the PKCS#11 provider test (`pkcs11_softhsm.rs`) skips without them. Debian/Ubuntu: `softhsm2 opensc` |
| Git | 2.x | For cloning |

Verify your Rust toolchain:

```sh
rustc --version   # 1.97.x inside the repository (rust-toolchain.toml)
cargo --version
```

## Clone and build

```sh
git clone https://github.com/czinda/hoike.git
cd hoike
cargo build --release
```

**Every crate defaults to `features = []`**, so that command builds a
responder with no management plane: no admin or metrics TLS, no
`/metrics`, no directory source, no HSM support and no web UI. To build
what ships (the `RELEASE_FEATURES` set used for the release archives and
the container image):

```sh
(cd webui && npm ci --no-audit --no-fund && npm run build)
cargo build --release --features tls,metrics,pkcs11,dogtag-sync,embed-webui
```

| Feature | Without it |
|---------|------------|
| `tls` | `admin_tls` / `metrics_tls` are refused at startup |
| `metrics` | `metrics_listen` is refused at startup; no `/metrics` endpoint |
| `dogtag-sync` | No 389 DS source, no issuance mirror, no `authoritative-complete` scopes |
| `pkcs11` | No HSM key custody; file or demo keys only |
| `embed-webui` | No built-in admin UI (`server.webui.static_dir` can still serve one) |

The workspace produces two binaries (release profile, stripped, x86-64
Linux):

| Binary | Location | Default features | Shipped feature set |
|--------|----------|------|------|
| `hoike` | `target/release/hoike` | ~13 MB | ~19 MB |
| `ahu` | `target/release/ahu` | ~3 MB | ~3 MB |

The release profile uses thin LTO, one codegen unit, symbol stripping and
`panic = "abort"`, so a release build takes noticeably longer than a debug
build.

Confirm what you built:

```sh
target/release/hoike --version
target/release/ahu --version
```

For development builds (faster compilation, slower runtime):

```sh
cargo build
```

## Workspace structure

The Cargo workspace contains six crates:

```
hoike/
  Cargo.toml              # Workspace root
  crates/
    ahu/                   # Bundle format (Apache-2.0 OR MIT)
      Cargo.toml
      src/
      tests/
    hoike-core/            # Shared types, config, routing (GPL-3.0+)
      Cargo.toml
      src/
      tests/
    hoike-sign/            # Response production, signing (GPL-3.0+)
      Cargo.toml
      src/
      tests/
    hoike-server/          # HTTP handlers (GPL-3.0+)
      Cargo.toml
      src/
      tests/
        conformance.rs
    hoike-gossip/          # SWIM protocol (GPL-3.0+)
      Cargo.toml
      src/
    hoike-cli/             # CLI entry points (GPL-3.0+)
      Cargo.toml
      src/
        main.rs            # the `hoike` binary
        ahu_main.rs        # the `ahu` binary
        ahu_commands.rs
      tests/
  deploy/                  # Reference systemd units, RPM spec, compose,
                           # Prometheus rules and Grafana dashboard
  scripts/                 # enclave/container smoke tests, glibc floor
                           # check, third-party licence notices
  webui/                   # React admin UI (embed-webui)
  testdata/
    generate.rs            # Test certificate/CRL generation
```

`hoike-sign/src/crypto/` holds the cryptographic provider layer (0.3.1):
the algorithm registry, the `CryptoProvider` trait, the `[crypto]` policy,
and the software and PKCS#11 providers. New signature algorithms are added
there, not in the signing or verification call sites.

## Crate dependency graph

Dependencies flow downward. The `ahu` crate is at the bottom and has no
server-side dependencies:

```mermaid
graph TD
    CLI[hoike-cli] --> Server[hoike-server]
    CLI --> Sign[hoike-sign]
    Server --> Core[hoike-core]
    Sign --> Core
    Server --> Gossip[hoike-gossip]
    Core --> Ahu[ahu]
    Sign --> Ahu
    style Ahu fill:#e8f5e9,stroke:#2e7d32
```

The green-highlighted `ahu` crate is the trust boundary for the
dual-license split. It must never depend on tokio, hyper, axum, or
PKCS#11.

## The dual-DER-version note

The workspace uses two versions of the RustCrypto `der` crate:

| Crate | `der` version | Reason |
|-------|--------------|--------|
| `x509-ocsp` 0.2.x | `der` 0.7 | OCSP request/response parsing (tracks `x509-cert` 0.2) |
| `ahu` | `der` 0.8 | Bundle manifest and seal operations |

This is intentional. The `x509-ocsp` crate has not yet released a
version that uses `der` 0.8. Cargo handles the two versions transparently,
but be aware of this when working on code that bridges the two:

- Types from `der` 0.7 are **not** interchangeable with types from `der` 0.8
- Conversion between the two versions requires re-encoding as DER bytes
  and re-parsing
- The bridge code lives in `hoike-core` where the two versions meet

If `x509-ocsp` releases a `der` 0.8 compatible version, the workspace
should be updated to unify on a single version.

## Building individual crates

Build only the bundle library:

```sh
cargo build --release -p ahu
```

The `ahu` crate supports `--no-default-features` for a runtime-independent
build (CI checks and tests this profile):

```sh
cargo build --release -p ahu --no-default-features
```

Check `hoike-sign` with `pkcs11` on its own as well as in the workspace: a
multi-package build unifies features and can hide a dependency feature the
crate fails to declare (CI runs both):

```sh
cargo check -p hoike-sign --features pkcs11 --locked
```

## Building the Web UI

The admin web UI is a React + PatternFly 6 application in the `webui/` directory.

**Development mode** (with hot reload):

```sh
cd webui
npm install
npm run dev       # Starts on http://localhost:9000
```

The Vite dev server proxies `/api/admin` requests to `http://localhost:2560` (the hoike server).

**Production build** (for embedding or disk serving):

```sh
cd webui
npm run build     # Produces webui/dist/
```

**Embedding in the binary:**

```sh
cd webui && npm run build
cd .. && cargo build --release --features embed-webui
```

The `embed-webui` feature uses `include_dir` to bake `webui/dist/` into the binary, so build the UI first -- a missing or stale `dist` silently ships an empty UI. The embedded UI is served at `/ui/` automatically when `[server.webui]` is present in the config (without `static_dir`).

## Generating API documentation

```sh
cargo doc --workspace --no-deps --open
```

This builds rustdoc for all six crates and opens the result in a browser.

## Running tests

Run the test suite on default features and on the feature set CI tests:

```sh
cargo test --workspace
cargo test --workspace --features tls,metrics,pkcs11,dogtag-sync
```

See the [Testing](./testing.md) page for detailed test categories and
options.

## Development tools

Recommended but not required:

| Tool | Purpose | Install |
|------|---------|---------|
| `cargo-watch` | Auto-rebuild on save | `cargo install cargo-watch` |
| `cargo-nextest` | Faster test runner with better output | `cargo install cargo-nextest` |
| `mdbook` | Build the documentation book | `cargo install mdbook` |
| `mdbook-mermaid` | Mermaid diagram support for mdbook | `cargo install mdbook-mermaid` |

Development workflow with `cargo-watch`:

```sh
# Rebuild on change
cargo watch -x build

# Run tests on change
cargo watch -x 'test --workspace'
```

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `RUST_LOG` | `info,tower_http=debug` | Log filter (`tracing_subscriber` `EnvFilter` syntax, e.g. `debug` or `info,hoike_sign=trace`) |
| `HOIKE_RELOAD_INTERVAL_SECS` | `15` | Edge bundle-directory reload poll interval, in seconds |
| `HOIKE_REQUIRE_SOFTHSM` | unset | Tests only: when set, the SoftHSM2 PKCS#11 test fails instead of skipping if SoftHSM2 is missing (CI sets it) |
| `RUST_BACKTRACE` | `0` | Set to `1` for backtraces on panic (release builds abort on panic) |

The configuration path is always given with `--config` (default
`hoike.toml` in the current directory).

## IDE setup

hoike uses standard Rust tooling. Any editor with `rust-analyzer` support
works well:

- **VS Code**: Install the `rust-analyzer` extension
- **Neovim**: Use `nvim-lspconfig` with `rust_analyzer`
- **IntelliJ**: Use the Rust plugin

The workspace root `Cargo.toml` is the correct entry point for
`rust-analyzer`. No additional configuration is needed.
