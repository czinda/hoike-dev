# Development Setup

This page covers everything needed to build, run, and develop hoike from
source.

## Prerequisites

| Requirement | Version | Notes |
|-------------|---------|-------|
| Rust | 1.85+ (source floor) | Edition 2024. Install via [rustup](https://rustup.rs/). Building `hoike-gossip` needs rustc ≥ 1.88 in practice (foca 2.0.0 enforces its declared requirement); the repository pins the dev/CI toolchain at 1.97 via `rust-toolchain.toml`, which rustup picks up automatically. |
| C compiler, CMake, pkg-config | Any | AWS-LC is used for RSA CRL verification even in builds without TLS. Debian/Ubuntu: `build-essential cmake pkg-config`; Fedora/RHEL: `gcc cmake pkgconf-pkg-config`; macOS: Xcode CLT plus Homebrew `cmake pkg-config`. |
| OpenSSL | 3.x | For test certificate generation only |
| Git | 2.x | For cloning |
| Node.js + npm | 24 (what CI uses) | Only for the web UI, and therefore for any build with the `embed-webui` feature |

Verify your Rust toolchain:

```sh
rustc --version   # 1.85.0 or later
cargo --version
```

## Clone and build

```sh
git clone https://github.com/czinda/hoike.git
cd hoike
cargo build --release
```

The workspace produces two binaries. Sizes are measured on x86-64 Linux
at 0.3.0:

| Binary | Location | Default features | Shipped feature set |
|--------|----------|------------------|---------------------|
| `hoike` | `target/release/hoike` | 12.9 MB | 19.4 MB |
| `ahu` | `target/release/ahu` | 3.1 MB | 3.1 MB |

Every crate defaults to **no** optional features, so a plain
`cargo build --release` gives you a responder without TLS listeners,
Prometheus metrics, PKCS#11 or the Dogtag adapter. The published
artifacts are built with the *shipped feature set*:

```sh
# The web UI must exist before embed-webui can compile it in
(cd webui && npm ci && npm run build)

cargo build --release --locked \
  --features tls,metrics,pkcs11,dogtag-sync,embed-webui
```

Run that command from the workspace root: `embed-webui` is a
`hoike-server` feature and resolves through the workspace, not through
`-p hoike-cli`. See [Installation](../quickstart/install.md#build-from-source)
for what each feature adds.

The release profile (0.3.0) is thin LTO, one codegen unit, stripped
symbols and `panic = "abort"`; tests and benches still unwind.

Both binaries report their version:

```sh
target/release/hoike --version   # hoike 0.3.0
target/release/ahu --version     # ahu 0.3.0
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
        main.rs            # the hoike binary
        ahu_main.rs        # the ahu binary
        ahu_commands.rs
      tests/
  webui/                   # React + PatternFly admin UI (Vite)
  deploy/                  # systemd units, RPM spec, compose, Prometheus rules, Grafana dashboard
  scripts/                 # container, enclave and release-artifact checks used by CI
  docs/                    # operations runbook, audit ledgers, gap analysis, specs
  testdata/
    hoike-test.toml        # Test configuration
    wire-profile-0.1/      # Golden vectors for the frozen ahu 0.1 wire profile
  Containerfile            # The published image
  deny.toml                # cargo-deny policy (licences, bans, sources)
  CHANGELOG.md
```

## Crate dependency graph

Dependencies flow downward. The `ahu` crate is at the bottom and has no
server-side dependencies:

```mermaid
graph TD
    CLI[hoike-cli] --> Server[hoike-server]
    CLI --> Sign[hoike-sign]
    CLI --> Gossip[hoike-gossip]
    Server --> Sign
    Server --> Core[hoike-core]
    Sign --> Core
    Server --> Gossip
    Core --> Ahu[ahu]
    Sign --> Ahu
    style Ahu fill:#e8f5e9,stroke:#2e7d32
```

`hoike-server` depends on `hoike-sign` because live-nonce signing and
the on-demand signing endpoint run inside the server process on signer
and combined nodes. `hoike-gossip` depends on no other workspace crate.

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

The `ahu` crate supports `--no-default-features` for minimal builds:

```sh
cargo build --release -p ahu --no-default-features
```

Check one optional feature in isolation -- CI does this for `pkcs11`,
because a feature that only compiles when another crate happens to
enable a shared dependency's feature is a real bug that workspace-wide
builds hide:

```sh
cargo check -p hoike-sign --features pkcs11 --locked
```

There is no build without gossip: `hoike-gossip` is an unconditional
dependency, and gossip is switched off at run time by leaving
`gossip.enabled` unset.

## Building the Web UI

The admin web UI is a React + PatternFly 6 application in the `webui/` directory.

**Development mode** (with hot reload):

```sh
cd webui
npm ci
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
(cd webui && npm ci && npm run build)
cargo build --release --features embed-webui
```

The `embed-webui` feature uses `include_dir` to bake `webui/dist/` into the binary. The embedded UI is served at `/ui/` automatically when `[server.webui]` is present in the config (without `static_dir`). Every 0.3.0 release archive and the container image are built this way; the RPM spec and the GitLab mirror pipeline are not.

The web UI has no automated tests of its own; CI type-checks it (`tsc --noEmit`) and builds it.

## Generating API documentation

```sh
cargo doc --workspace --no-deps --open
```

This builds rustdoc for all six crates and opens the result in a browser.

## Running tests

Run the full test suite:

```sh
cargo test --workspace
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

## Running what you built

```sh
cargo run --bin hoike -- check --config testdata/hoike-test.toml
cargo run --bin hoike -- serve --config testdata/hoike-test.toml
cargo run --bin ahu -- inspect some-bundle.ahu
```

The repository's own scripts exercise a built tree end to end and are
what CI runs:

| Script | What it proves |
|--------|----------------|
| `scripts/enclave-smoke.sh` | The air-gapped workflow: sign with no network, carry the bundle across, `hoike import`, serve from an `edge` node with no management plane, query it |
| `scripts/container-smoke.sh <image>` | The image starts as its non-root user, initialises state, serves, and answers a query |

## Environment variables

There is no `HOIKE_LOG` or `HOIKE_CONFIG`. Configuration comes from the
file named by `--config` (default `hoike.toml` in the working
directory); see [Configuration Reference](../operator/configuration.md).

| Variable | Default | Description |
|----------|---------|-------------|
| `RUST_LOG` | `info,tower_http=debug` | Log filter (`tracing` `EnvFilter` syntax). Keep `audit=info` in any custom filter or the [audit log](../security/audit-logging.md) goes quiet. |
| `HOIKE_RELOAD_INTERVAL_SECS` | `15` | Bundle-directory poll interval on serving-only nodes |
| `RUST_BACKTRACE` | `0` | Set to `1` for backtraces on panic (test and debug builds; release builds abort) |
| `HOIKE_TEST_PG_DSN`, `HOIKE_TEST_MY_DSN` | unset | Opt-in DSNs for the PostgreSQL / MariaDB mirror backend tests; those tests skip when unset |

## IDE setup

hoike uses standard Rust tooling. Any editor with `rust-analyzer` support
works well:

- **VS Code**: Install the `rust-analyzer` extension
- **Neovim**: Use `nvim-lspconfig` with `rust_analyzer`
- **IntelliJ**: Use the Rust plugin

The workspace root `Cargo.toml` is the correct entry point for
`rust-analyzer`. No additional configuration is needed.
