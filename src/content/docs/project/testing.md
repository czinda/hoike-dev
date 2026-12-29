---
title: "Testing"
description: "How hoike is tested: unit, integration, end-to-end and fuzz targets, the tests that need outside software, and what CI runs on every pull request."
---

At %%release.version%% hoike has %%release.manual.tests_default%% Rust tests on the default build and %%release.manual.tests_all_features%% with `--features tls,metrics,pkcs11,dogtag-sync` (373 and 427 at 0.3.1; 345 and 394 at 0.3.0), across 6 crates: unit, integration, end-to-end, conformance, seal verification, bundle admission, routing collisions, state locking and installation, the SQL issuance mirror and serials API, ML-DSA, key rotation, and live nonce signing.

At 0.4.0 that is 628 and 709, with none failed and none ignored. The workspace has a seventh member since 0.4.0, the `hoike-perf` performance harness, which is in no release artifact.

Outside the Rust suites, 0.3.2 adds 55 web UI tests with a browser smoke test, and a [client interoperability matrix](/evaluate/client-interop/) in which OpenSSL, NSS, Go, Java and Python query a running hoike.

0.4.0 adds tests that run against outside software and against failure itself: ML-DSA against Bouncy Castle 1.87, Go 1.27 and Python `cryptography` 51; the four directory feeds against a live 389 DS 2.5 and 3.1; the PostgreSQL and MariaDB mirrors over TLS; `hoike import` killed at every step of an installation; and every state a power cut could leave under a strict POSIX model. Each is described below with what it does not show.

Passing tests establish that the code does what the tests say. They do **not** establish qualification against a directory populated by a Dogtag CA, a hardware HSM, power loss on a real block layer, a clustered or managed database, or more than one host: the signer lease, pull-on-announce and delta generations are tested between processes on one host, and none has run across hosts or at scale. See [Delivery Status](/project/delivery-status/).

## Running all tests

```sh
cargo test --workspace
```

With verbose output:

```sh
cargo test --workspace -- --nocapture
```

With `cargo-nextest` (recommended for faster parallel execution):

```sh
cargo nextest run --workspace
```

## Test categories

### Unit tests

Each crate contains inline unit tests (`#[cfg(test)]` modules) covering
individual functions and types.

```sh
# Run unit tests for a specific crate
cargo test -p ahu
cargo test -p hoike-core
cargo test -p hoike-sign
cargo test -p hoike-server
cargo test -p hoike-gossip
```

### Integration tests

Integration tests are in `tests/` directories within each crate. They test
cross-module behavior using the public API.

#### ahu integration tests

Located in `crates/ahu/tests/`. These cover:

- Bundle creation: write manifest, index, data, and seal
- Bundle reading: parse and verify a bundle from bytes
- Round-trip: create a bundle and read it back
- Index binary search correctness at various sizes
- Delta bundle creation and application; since 0.4.0, the three delta wire
  vectors, held both ways: the reader must rebuild the target from the base
  and the delta, and the writer, given the base and the target, must produce
  the delta's manifest (bundle id apart), index and data
- Corrupt bundle detection (tampered seal, modified data)
- Format version handling

```sh
cargo test -p ahu --tests
```

#### Anti-rollback tests

Located in `crates/hoike-core/tests/anti_rollback.rs`. These verify the
epoch chain enforcement:

- Accept a bundle with an epoch above the current high-water mark
- Reject a bundle with a lower epoch (rollback)
- Accept an identical generation on restart (same epoch, identical manifest digest)
- Reject two bundles claiming the same epoch with different content (fork)
- Accept any epoch on a first run with no prior state
- Keep marks unchanged when persistence or a reload fails, and recover committed snapshots
- Since 0.4.0, chained generations: a next-epoch generation built on a
  different predecessor is refused as a fork, and a chained full bundle more
  than one epoch ahead is admitted

```sh
cargo test -p hoike-core --test anti_rollback
```

### Conformance suite

Located in `crates/hoike-server/tests/conformance.rs`. This suite
exercises the 27 protocol conformance checks (20 at 0.3.2) listed in the
[RFC Support Reference](/evaluate/rfc-support/#conformance-test-suite).

The conformance tests spin up an in-process axum server with a test bundle
and exercise the full HTTP request path:

```sh
cargo test -p hoike-server --test conformance
```

Each test function is named after the check it validates:

```
conformance::good_serial_returns_successful
conformance::revoked_has_reason
conformance::nextupdate_present
conformance::responder_id_by_key
conformance::unauthorized_on_unknown
conformance::nonce_0_malformed
conformance::nonce_1_accepted
conformance::nonce_15_accepted
conformance::nonce_16_must_accept
conformance::nonce_32_must_accept
conformance::nonce_33_accepted
conformance::nonce_128_accepted
conformance::nonce_129_malformed
conformance::http_content_type
conformance::http_content_type_on_error
conformance::http_cache_control
conformance::http_etag
conformance::http_etag_is_the_sha256_of_the_stored_response
conformance::http_dates_are_the_bundle_window
conformance::http_cache_control_is_exact
conformance::error_no_caching
conformance::get_method
conformance::sha256_certid_supported
conformance::multi_certid_default_answers_the_first
conformance::multi_certid_routes_by_the_first
conformance::multi_certid_reject_is_malformed_request
conformance::multi_certid_is_counted
```

The three `http_*` checks after `http_etag` and the four `multi_certid_*`
checks are new in 0.4.0. Three more server test files arrived with it:
`miss_resolution.rs` (what a node answers for a serial its bundle does not
hold, by generation), `forward_metrics.rs` (the forwarding paths count the
answer the client was sent) and `request_metrics.rs` (the digest metric
label cannot be set by a request).

### ML-DSA tests

Located in `crates/hoike-sign/tests/`. These cover post-quantum signing
and verification:

- ML-DSA-44 key generation and response signing
- ML-DSA-65 key generation and response signing
- ML-DSA-87 key generation and response signing
- Bundle creation with ML-DSA signatures
- Bundle verification of ML-DSA seals
- Round-trip: sign with ML-DSA, bundle, load, verify
- Since 0.3.2: interoperability with OpenSSL 3.5, ML-DSA keys on a
  Kryoptic PKCS#11 token, and every RFC 9881 private-key encoding
- Since 0.4.0: Bouncy Castle 1.87 issues an ML-DSA CA, a delegated
  responder certificate and a CRL; hoike authenticates the CRL and signs
  with the Bouncy Castle key file; and Bouncy Castle, the Go standard
  library (`crypto/mldsa`, Go 1.27) and Python `cryptography` 51 verify the
  batch and live nonce responses and refuse altered ones, at all three
  levels. No defect found. The verifiers read response files: no ML-DSA
  client has queried a running hoike. Not tested: NSS, GnuTLS, a Dogtag
  ML-DSA CA
- Since 0.3.2, ML-DSA and RSA seal keys: every seal
  algorithm made and verified, mismatched digests and RSASSA-PSS parameters
  refused, the policy refusals, an edge moving between seal algorithms in
  both directions (`hoike-core/tests/seal_migration.rs`), the one-shot
  commands and `hoike check`, and CMS interoperability with OpenSSL in both
  directions

```sh
cargo test -p hoike-sign -- ml_dsa
```

### Tests that need outside software

Some tests need software that is not always installed. They skip with a
`SKIPPED:` note on stderr when it is missing — they are never `#[ignore]`d —
and each has a variable that turns the skip into a failure, which CI sets so
that a missing dependency cannot pass silently. The first row predates
0.3.2; rows marked *0.4.0* are new in that release.

| Tests | Need | Must-run variable |
|---|---|---|
| PKCS#11 against SoftHSM2 (`pkcs11_softhsm`) | `softhsm2`, `opensc`, `openssl` | `HOIKE_REQUIRE_SOFTHSM` |
| PKCS#11 with ML-DSA against Kryoptic (`pkcs11_kryoptic`) | the Kryoptic module, found through `HOIKE_KRYOPTIC_MODULE` or a standard path | `HOIKE_REQUIRE_KRYOPTIC` |
| ML-DSA against OpenSSL, bundle seals included (in `crypto_agility`) | `openssl` 3.5 or later | `HOIKE_REQUIRE_OPENSSL_MLDSA` |
| ML-DSA against Bouncy Castle, Go and Python (in `crypto_agility`; peer programs in `tests/pqc/`) *0.4.0* | the Bouncy Castle jars (`tests/pqc/bc/fetch.sh`, named by `HOIKE_BC_CLASSPATH`), Go 1.27, a Python `cryptography` with ML-DSA | `HOIKE_REQUIRE_BC_MLDSA`, `HOIKE_REQUIRE_GO_MLDSA`, `HOIKE_REQUIRE_PYCA_MLDSA` |
| PostgreSQL and MariaDB mirrors (`mirror::`, with `--features mirror-postgres,mirror-mariadb`) | servers reachable at `HOIKE_TEST_PG_DSN` and `HOIKE_TEST_MY_DSN` | `HOIKE_REQUIRE_SQL_MIRRORS` |
| The same mirrors over TLS (`tls_live_*`) *0.4.0* | the lab `scripts/sql-mirror-tls-lab.sh` starts; Docker and OpenSSL | `HOIKE_REQUIRE_SQL_MIRROR_TLS` |
| The signer lease against both databases (`mirror::lease`, `hoike-cli/tests/signer_lease.rs`) *0.4.0* | the same servers | `HOIKE_REQUIRE_SQL_LEASE` |
| The four 389 DS change feeds (`dogtag_live`, thirteen tests) and a CRL read from the directory (`crl_ldap_live`, six tests), with `--features dogtag-sync` *0.4.0* | the lab `scripts/389ds-lab.sh` starts; Docker | `HOIKE_REQUIRE_389DS` |
| Power loss (`hoike-cli/tests/power_loss.rs`) *0.4.0* | `strace`, and a container that permits tracing | `HOIKE_REQUIRE_STRACE` |
| Client interoperability matrix (`tests/interop/run.sh`, a script, not a cargo test) | any of `openssl`, NSS `ocspclnt`, Go, Java, Python `cryptography`; a release build of `hoike` | `HOIKE_REQUIRE_INTEROP` |

```sh
# The SQL mirror tests against local servers
HOIKE_TEST_PG_DSN='postgres://hoike:secret@127.0.0.1:5432/hoike_mirror?sslmode=disable' \
HOIKE_TEST_MY_DSN='mysql://hoike:secret@127.0.0.1:3306/hoike_mirror?ssl-mode=DISABLED' \
  cargo test -p hoike-sign --features mirror-postgres,mirror-mariadb mirror::
```

```sh
# The client matrix: every installed client against seven configurations
cargo build --release --bin hoike
tests/interop/run.sh
```

In CI the `pqc` job (OpenSSL 3.5, Bouncy Castle, Go, Python, Kryoptic
1.5.5) runs the ML-DSA rows, the `sql-mirrors` job runs the live-database,
TLS and lease tests against PostgreSQL 14 and 17 and MariaDB 10.11 and
11.4, and the `interop` job runs the client matrix with all five client
families required. All three gate image publication. The `dogtag-live` and
`durability` jobs run the 389 DS and power-loss rows on every change; they
are not among the jobs image publication waits for.

### Crash and power-loss tests

New in 0.4.0, for the state directory, which is the node's anti-rollback
memory. The property that matters is that a crash can never make a node
accept an older generation. After a crash at any point the tests check: no
rollback, all or nothing, the node starts unaided, and nothing is left
behind.

- **Process death** (`crates/hoike-cli/tests/crash_points.rs`). A build with
  the `crash-points` feature numbers every step of the write, commit and
  install paths, up to 25 points in an import. `hoike import` is run once
  per step and aborted there, in three scenarios: a first installation, a
  replacement and a third generation. A release build contains none of
  this. This covers a crash, an OOM kill and `kill -9`, not power loss.
- **Power loss** (`crates/hoike-cli/tests/power_loss.rs`). There is no power
  switch in CI, so `hoike` runs under `strace`, the calls that change the
  node's files are replayed into a strict POSIX model of what is durable at
  each moment, and every directory state a cut could leave is written out
  and checked: between 12 and 45 distinct states a scenario.

```sh
cargo test -p hoike-cli --features crash-points --test crash_points
HOIKE_REQUIRE_STRACE=1 cargo test -p hoike-cli --test power_loss
```

The tests found three defects, fixed in 0.4.0: a retried import could leave
a node that does not start, a newly created state directory was not made
durable, and temporary files from an interrupted write were never removed.
The first two are found by the strict model only; whether either could
happen on ext4 or XFS with default options was not established.

Not shown:

- **Storage that lies.** A drive or controller that acknowledges a flush it
  has not performed defeats every `fsync`.
- **A real block layer.** No `dm-log-writes`, `dm-flakey` or LazyFS run, so
  nothing is shown about a particular filesystem, only that the system
  calls hoike makes are sufficient under the strict model.
- NFS, overlay and tmpfs.
- The signer's own write path end to end, the SQL issuance mirror, and the
  CRL cache.
- `ENOSPC` and `EIO` at each write, and a backup taken during an
  installation.

The method is in
[`docs/qualification/durability.md`](https://github.com/czinda/hoike/blob/main/docs/qualification/durability.md).

### Tests between processes

Several 0.4.0 features are tested by starting real `hoike` processes on one
host, in `crates/hoike-cli/tests/`:

| File | What it runs |
|---|---|
| `signer_failover.rs` | A standby takes over from a dead signer without forking the chain; a cold standby is brought level with `hoike import` |
| `signer_lease.rs` | Two `hoike serve` processes on each database: the holder stopped with `SIGSTOP`, the takeover, the refusal when it resumes, and a planned handover |
| `bundle_pull.rs` | Pull-on-announce: a fleet converges on a new generation with no file copied, over `http://` |
| `delta_generations.rs` | A revocation reaches the fleet as a delta |
| `sign_pass.rs` | One pass with `hoike sign --config`, with and without `--delta-out` |
| `audit_verify.rs` | `hoike audit verify` reports an edit, a removal and a file cut short, and wants a checkpoint from the given key |
| `combined_startup.rs` | A combined node that keeps serving when its first signing pass fails |

None of these has run across hosts or at scale. The TLS fetch of a pulled
bundle and a real network partition are not tested, and the lease has not
been run against a clustered or managed database.

## Test data and fixtures

Test certificates, keys, CRLs, and bundles are generated inline by each
suite's helpers — for example `build_conformance_bundle` in
`crates/hoike-server/tests/conformance.rs` and `make_bundle` in
`crates/hoike-core/tests/anti_rollback.rs` — so `cargo test` works from a
fresh clone with no separate generation step.

Shared committed fixtures live in `testdata/`:

| Path | Contents |
|------|----------|
| `testdata/hoike-test.toml` | Test configuration |
| `testdata/wire-profile-0.1/` | Independently generated golden vectors for the frozen ahu 0.1 wire profile: minimal-full and dual-algorithm bundles, bundles sealed with RSA and ML-DSA keys, and since 0.4.0 three delta vectors (`delta-base.ahu`, `delta-target.ahu`, `delta.ahu`) |

## Writing new tests

### Conventions

- Use `#[test]` for synchronous tests
- Use `#[tokio::test]` for async tests (server and gossip crates)
- Name tests descriptively: `fn rejects_overlong_nonce()` not `fn test_3()`
- Put integration tests in `crates/<crate>/tests/`
- Put unit tests inline in the module being tested

### Test helpers

Common test utilities are available in each crate's `tests/` or as
`#[cfg(test)]` modules:

- **`hoike-core`**: Test bundle builder, mock CaContext, sample CertIDs
- **`hoike-server`**: In-process server launcher, HTTP client helpers
- **`ahu`**: Bundle builder with configurable manifest fields

### Example: adding a conformance check

To add a new conformance check:

1. Add the test function to `crates/hoike-server/tests/conformance.rs`
2. Name it after the behavior being verified
3. Use the test server and HTTP client helpers
4. Document the RFC requirement in the test's doc comment

```rust
/// RFC 9919 Section X: <requirement description>
#[tokio::test]
async fn new_conformance_check() {
    let server = TestServer::start().await;
    let response = server.post_ocsp_request(&build_test_request()).await;
    assert_eq!(response.status(), 200);
    // ... verify the specific behavior
}
```

5. Update the conformance check table in
   `doc/src/compliance/rfc-support.md`

## Continuous integration

CI (`.github/workflows/ci.yml` in the repository) runs on every pull
request against `main`, on every push to `main`, on `v*` tags, and
monthly for the security audit. Since 0.3.0 **every job below gates a
pull request** -- before that the audit ran only on a schedule and
reported `skipped` on each PR.

- **Check and lint** — the web UI is built first (`npm ci`,
  `npm audit --audit-level=high`, `tsc --noEmit`, and since 0.3.2 `npm run lint` and the 55 `npm test` unit and component tests, then `vite build`) so the all-features clippy gate (which includes the
  `embed-webui` feature) always compiles against a real UI build; then
  `cargo check --workspace --locked`, `pkcs11` checks (workspace and
  `hoike-sign` on its own), a check of the exact shipped feature set,
  all-features clippy with `-D warnings`, `cargo fmt --check`, and since
  0.3.2 a check that the README status table matches `docs/status.toml`. On a
  release tag it first refuses to continue unless the tag matches the
  version in every crate's manifest.
- **Test matrix** — the default workspace suite runs on stable and nightly
  (nightly is allowed to fail); the stable leg additionally runs the feature
  suite (`--features tls,metrics,pkcs11,dogtag-sync`), the runtime-independent
  ahu profile (`cargo check`/`cargo test -p ahu --no-default-features`), and a
  release-mode parser regression
  (`overflowing_entry_offsets_never_panic_in_heap_or_mmap`).
- **Platform matrix** — the state-machine suites (`state_lock`,
  `anti_rollback`, and `installation` in hoike-core) run on both Linux and
  macOS, because flock-based writer exclusion, strict state reopen, and
  durable installation behave differently across kernels; both platforms are
  required before release.
- **Security audit** — `cargo audit --deny unsound --deny yanked` and
  `cargo deny check` (licence policy, a ban on a second TLS stack,
  crates.io-only sources) run on every pull request and monthly. Both are
  green at 0.3.0: zero vulnerabilities, one non-fatal unmaintained-crate
  warning (`rustls-pemfile`, transitive only).
- **Release builds** — four targets (`x86_64` and `aarch64` Linux glibc,
  `x86_64` Linux musl, `aarch64` macOS) built with the shipped feature
  set. The native builds then run the binary they produced and fail if
  `hoike check` reports that a config with `metrics_listen` cannot be
  served -- the symptom of 0.2.0's feature-less release binaries.
- **Enclave deployment** — `scripts/enclave-smoke.sh` runs the whole
  air-gapped workflow against a default-feature build: sign offline,
  transfer, `hoike import`, serve from a management-plane-free `edge` node, query.
  Since 0.4.0 it carries the later generation across as a delta
  (`hoike sign --config --delta-out`).
- **Deployment assets** — `promtool check rules` and `promtool test rules`
  over the shipped alert rules (30 at 0.4.0), a PromQL parse of every Grafana panel,
  `systemd-analyze verify` on the three units, and a ceiling on each
  unit's `systemd-analyze security` exposure score so the sandboxing
  cannot quietly regress.
- **Container smoke and scan** — the image is built once, exercised by
  `scripts/container-smoke.sh` as its real non-root user, and scanned for
  high and critical OS-package vulnerabilities.

**The image that is published is the image that was tested.** The
container job saves the exact image it exercised; the publish job loads
that artifact and pushes it, and it runs only after every other job has
passed. Releases are cut on `v*` tags after the image is published: four
archives plus SHA-256 checksums. See
[Release Artifacts](/project/release-artifacts/).

0.3.1 added a glibc-floor gate on the `-gnu` archives and a
third-party-licence inventory check
([czinda/hoike#6](https://github.com/czinda/hoike/pull/6)). 0.3.2 added
four jobs, each of which gates image publication:

- **SQL mirrors** — the mirror suite against live PostgreSQL (14 and 17)
  and MariaDB (10.11 and 11.4).
- **ML-DSA interop** — the OpenSSL 3.5 and Kryoptic tests in a Debian 13
  container. Since 0.4.0 also Bouncy Castle 1.87, Go 1.27 and Python
  `cryptography` 51, each required.
- **Client interop** — `tests/interop/run.sh` with OpenSSL, NSS, Go, Java
  and Python all required; it fails on any result that differs from the
  recorded [matrix](/evaluate/client-interop/).
- **Web UI smoke** — `scripts/webui-smoke.sh` drives the embedded console
  in Chromium against a real combined node.

0.4.0 added three jobs. They run on every change; image publication does
not wait for them:

- **389 DS change feeds** (`dogtag-live`) — the four feeds, and a CRL read
  from the directory, against live 389 DS 2.5 and 3.1. The records are
  written by the tests in Dogtag's form; no Dogtag CA is used.
- **Crash and power-loss recovery** (`durability`) — the
  [crash and power-loss tests](#crash-and-power-loss-tests).
- **Audit records off the host** (`audit-journal`) —
  `scripts/audit-journal-lab.sh` sends a node's audit records through
  journald and `systemd-journal-upload` to a collector, takes the collector
  away and brings it back, and checks the collector's copy against the
  node's file. Loopback and plain HTTP; the TLS configuration is documented,
  not tested.

In 0.4.0 the SQL mirrors job also runs the mirrors over TLS and the signer
lease.

Not covered by CI: a directory populated by a Dogtag CA, a hardware HSM,
power loss on a real block layer, a clustered or managed database, anything
across more than one host, the RPM spec (never built), Windows and macOS
OCSP clients, ML-DSA clients over HTTP, and the web UI's upload pages.
