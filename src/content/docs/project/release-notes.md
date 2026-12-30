---
title: "Release Notes"
description: "What changed in each release, written for the person deciding whether and how to upgrade. The authoritative, complete record is CHANGELOG.md in the…"
---

What changed in each release, written for the person deciding whether and how
to upgrade. The authoritative, complete record is
[`CHANGELOG.md`](https://github.com/czinda/hoike/blob/main/CHANGELOG.md) in the
repository; [Upgrading](/operate/upgrading/) lists the per-version
breaking changes and migrations.

Status words on this page describe *implementation*, never production
qualification or any certification. [Delivery Status](/project/delivery-status/)
separates what is built from what is qualified.

## On `main` since 0.4.0

Merged after the `v0.4.0` tag, in no release yet. 0.4.0 has none of it, so
the defects listed here are in 0.4.0 as released.

- **The seal key on a PKCS#11 token**
  ([czinda/hoike#91](https://github.com/czinda/hoike/pull/91)).
  `[ca.seal_signing_key]` with `type = "pkcs11"` replaces the `seal_key`
  file, so a signer needs no private key on disk. It requires `seal_cert`
  and cannot be combined with `seal_key`. ECDSA P-256, RSA and ML-DSA as far
  as the token offers them, with no fallback when the token is unavailable.
  Tested against SoftHSM2 and Kryoptic, not a vendor HSM. In 0.4.0 the seal
  key is a file.

### Fixes from a review of 0.4.0

A code review of 0.4.0 in five areas
([czinda/hoike#93](https://github.com/czinda/hoike/pull/93)). It found no
way to have a forged or older bundle served, no wrong status from a signer
whose source is right, and no way to have two generations cleared for one
epoch under the signer lease. What it found, and what is fixed on `main`:

- **Pulling bundles over gossip.** A peer holding a gossip identity could
  have a node install one CA's bundle under another CA's label, and could
  keep a node from pulling from the real signer. A pulled bundle must now be
  of the announced producer, issuer key and epoch, and a failed fetch counts
  against the node that announced it. The bundle route no longer holds
  memory for clients that stop reading.
- **Delta generations.** A delta carries no seal of its own, and a crafted
  one could make a node allocate far more than the file's size and fail at
  every start. A delta is now refused when its records claim more than it
  holds, and its target's seal and epoch are checked before it is rebuilt.
- **A generation committed but not served.** A node that could not write the
  bundle file after installing a generation kept serving the one before and
  did not try again. It now serves what it committed.
- **Urgent revocations.** A certificate revoked during a scheduled pass,
  during a failed pass, or while the signer was down lost its off-cycle
  pass. Releases before 0.4.0 have this too.
- **Dogtag feeds.** A failed probe of the directory made the syncrepl feed
  remove every unchanged certificate from the mirror. The timestamp feed
  never read a change that arrived stamped below its cursor; each sync now
  reads five minutes back. No directory operation had a timeout.
- **The audit file.** At start a node took up the file as it found it and
  signed a checkpoint over it, so a file written again while the node was
  stopped was signed for. The node now keeps its last record's number and
  digest in the state directory and reports a mismatch. A start on a rotated
  file no longer begins a new chain at record 1, and
  `hoike audit verify` no longer passes a file with no records.
- **The request listener.** Audit records for refused requests, POST bodies
  and nonce work were unbounded. Refusals are recorded at most once in ten
  seconds with a count, a body is cut at `max_request` and must arrive in
  ten seconds, and each CA answers `tryLater` beyond 64 nonce requests at
  once.
- **More than one signer.** The lease was not renewed during a pass at
  start, so a pass longer than the lease was discarded and a signer could
  fail to publish at all. A stall was forgotten at restart and did not stop
  the pass in hand, and a new lease holder could stall on the fleet's own
  re-announcements. When one CA failed, the CAs signed before it were
  written but not loaded or announced.

New with these fixes: `signer.other_signers` names the nodes that may stall
a signer set to `on_foreign_signer = "stall"`; `hoike audit verify
--from-start`; the audit events `bundle_chain_skipped`,
`bundle_served_from_snapshot`, `crl_cache_discarded` and
`signer_generation_discarded`; the metrics
`hoike_bundle_chain_skipped_total` and
`hoike_signer_lease_unpublished_epochs_total`.

Not changed, and still as in 0.4.0:

- The Dogtag feed reads the directory in cleartext unless `tls` is set, and
  `hoike check` only warns. Directory records are not signed.
- Two `[[ca]]` blocks that name one bundle are answered under the first
  block's settings.
- A chained generation two or more epochs ahead is admitted without a check
  of its ancestry. It is now counted and audited.
- A CRL fetched over LDAP is held in memory whole before its size is
  checked.

The complete list is under Unreleased in
[`CHANGELOG.md`](https://github.com/czinda/hoike/blob/main/CHANGELOG.md).

## 0.4.0 — 2026-12-28

Released as tag `v0.4.0`: four archives and `ghcr.io/czinda/hoike:0.4.0`.
See [Release Artifacts](/project/release-artifacts/).

Running more than one signer, moving only what changed, and seeing what a
fleet holds. A signer can stand by, or share a lease that fails over on its
own. A signing pass can keep the responses that are still good, and an
urgent revocation can travel as a delta. Bundles can be pulled over gossip.
A CRL source can be a URL or a directory entry. Nodes gain health probes, a
chained audit file that can be verified, and metrics for how far behind each
node is and how long a revocation took to arrive.

**Every new feature is off until it is configured.** With the new settings
off, a 0.4.0 signer writes bundles that 0.3.2 edges read as before.

The defects found since 0.3.2 are fixed. Two could produce a wrong answer on
0.3.2: a node could sign `unknown` for a serial from a generation that no longer
supported that claim, and a request whose CertID left out the digest
algorithm's NULL parameter missed the entry it named. One is a security fix
that affects every earlier release with metrics on; see
[Security](#security).

628 tests pass on default features and 709 with
`tls,metrics,pkcs11,dogtag-sync`, none failed and none ignored. The signer
lease, pull-on-announce and delta generations are tested between processes on
one host. None has run across hosts or at scale, and no vendor HSM is
exercised by these tests.

### Check before upgrading

Four changes can stop a node or a script that ran on 0.3.2. Each error names
the fix. Run `hoike check` on every node before upgrading it.

- **`issuer_name_hash` and `issuer_key_hash` under `[[ca]]` refuse to
  load**, whatever their value
  ([#62](https://github.com/czinda/hoike/issues/62)). Delete both lines.
  Nothing about routing changes: the two settings were parsed and never
  read, and a CA has always been routed by the scopes in its admitted
  bundle's manifest. To restrict which producer and seal signer may supply a
  CA's scope, use `[[storage.seal_authorizations]]`
  ([Seal Trust](/deploy/seal-trust/)).

- **A mistyped `server.mode` refuses to start.** The value is `edge`,
  `signer` or `combined`, exact lowercase. `Signer` and `signr` both fail
  with `invalid server.mode "signr" — expected one of: edge, signer, combined
  (exact lowercase)`. On 0.3.2 such a node started and never signed.
- **An unreadable line in `--good-serials` stops `hoike sign`.** The error
  names the file and line, and nothing is written. 0.3.2 skipped the line
  with a warning. Blank lines and `#` comments are still skipped.
- **`key_rotation.check_interval_hours = 0` is a configuration error.**

One change removes a signal a supervisor may rely on:

- **A combined node keeps serving when its first signing pass fails.** It
  prints `Initial signer pass failed: …` and `Continuing in combined mode`,
  serves the generation already on disk, and retries at the next
  `batch_interval`. On 0.3.2 it exited, so a revocation source that was down
  at restart took OCSP down with a valid bundle on disk. A `signer` still
  exits. A combined node with no loadable generation still exits. Signing
  material the node cannot use still stops both modes, before the first
  pass. **Watch `hoike_signer_generation_failures_total` or the `signer_generation_failed` audit event in place of the exit.**

Two more things to plan for:

- **A signer with a `dogtag-sync` source re-reads the whole directory on its
  first sync after the upgrade.** The set of attributes read changed. The
  re-read replaces the revocation times and reasons that earlier releases
  stored wrongly. Plan for one full read for each CA.
- **Upgrade every edge before switching on `chain_generations`.** An edge on
  0.3.2 or earlier refuses every chained generation after one it missed. An
  edge on 0.3.2 also applies no delta and pulls no bundle, so it needs each
  full bundle delivered as a file.

Backing out: a 0.3.2 binary rejects a configuration that contains any of the
new settings, so remove them first.
[Upgrading a deployment](/operate/runbook/upgrade/) has the whole
"0.3.2 → 0.4.0 and back" procedure.

### Security

- **A metric label no longer takes its value from requests.**
  `hoike_certid_hash_alg_total{alg}` was the CertID digest's OID exactly as
  a request carried it, including for requests answered `unauthorized`,
  which anyone who reaches the responder can send. Every distinct OID became
  a time series the node held until it restarted, so a client sending
  CertIDs under made-up OIDs could grow a node's memory without limit. The
  released binaries and image of 0.3.0, 0.3.1 and 0.3.2 are affected, since
  they are built with metrics. The label is now one of six values: the five
  SHA OIDs as before, and `other`. **This is the reason to upgrade an edge
  that is reachable by untrusted clients.**
- **The image scan accepts one unfixed finding until 2027-01-17**:
  CVE-2026-146838 in the base image's `libc6` (glibc, CP1255 character set),
  for which Debian 13 has no fixed package as of 2026-12-18. hoike does not
  convert text in CP1255. Every other HIGH or CRITICAL finding still fails
  the scan.

### More than one signer

- **A standby signer and a written failover**
  ([#20](https://github.com/czinda/hoike/issues/20)). `[signer] standby =
  true` starts a node that loads and checks all its signing material,
  follows the bundles delivered to it, and signs nothing until an
  Administrator calls `POST /api/admin/signer/activate`. A signer that hears
  another node announce a generation for a CA it signs records
  `foreign_signer_seen`, and with `on_foreign_signer = "stall"` stops
  signing. Proving the old signer is stopped is still the operator's step.
- **A signer lease: automatic failover**
  ([#20](https://github.com/czinda/hoike/issues/20)). `[signer.lease]` lets
  several signer hosts run as active signers, with one row for each CA in a
  shared PostgreSQL or MariaDB database deciding which one signs. A signer
  that was paused or partitioned past its lease discards the bundle it
  signed instead of publishing it. An unplanned takeover takes up to
  `ttl_secs` plus a renewal interval, 80 seconds by default. **The lease
  database becomes a signing dependency**: while it is unreachable no signer
  signs.
- **Chained generations** (`signer.chain_generations`). Each generation
  names the manifest it follows, so an edge refuses a next-epoch generation
  built on a different predecessor. A full bundle further ahead is still
  admitted, so an edge that missed a pass is not locked out.

[Signer Configuration](/deploy/signer/) and
[Steady state and alerts](/operate/runbook/steady-state/) have the settings
and the failover procedure.

### Moving only what changed

- **Incremental signing** (`incremental_signing = true` on a `[[ca]]`). A
  scheduled pass keeps a certificate's responses when they still state the
  source's status and have half their validity left, signs the rest, and
  publishes a whole bundle. Needs `batch_interval` under half of
  `validity_secs`.
- **Delta generations for urgent revocation** (`urgent_revocation =
  "delta"`, [#17](https://github.com/czinda/hoike/issues/17)). The off-cycle
  pass signs only the newly revoked certificates and writes the result as a
  full bundle and as `<label>.delta.ahu`. A node never serves a delta: it
  rebuilds the signer's full bundle from the delta and the generation it
  holds, byte for byte or not at all, and admits that bundle as any other.
- **A delta by hand, for the air gap.** `hoike sign --config PATH
  --delta-out FILE` runs one signing pass and writes the delta from the
  generation held before. `ahu delta BASE TARGET -o OUT` builds one between
  any two full bundles, with no key. A delta between two whole generations
  is larger than the bundle; the saving needs `incremental_signing`.
- **Bundles over gossip: pull-on-announce**
  ([#21](https://github.com/czinda/hoike/issues/21)).
  `server.publish_bundles` serves the bundles a node holds on the OCSP
  listener, and `[gossip.pull]` makes a node fetch an announced generation
  newer than its own and install it with the admission `hoike import`
  performs. A node's first bundle still arrives by file. Tested over
  `http://` between processes on one host; the TLS fetch and a real network
  are not.
- **`[signer] sign_threads`** signs a pass on several threads. The bundle
  does not depend on the count. One million ECDSA P-256 entries on one
  laptop took 47.2 s on one thread and 10.0 s on eight, in single runs.

### Revocation sources

- **A CRL source can be a URL.** `[ca.source] type = "crl"` takes `url` in
  place of `path`. The signer fetches the CRL with conditional requests,
  caches the last accepted one, and signs from the cache while the CRL host
  is down, until the CRL's `nextUpdate`. A fetched CRL that does not verify,
  or is older than the cached one, is refused. Tested against a test HTTP
  server only.
- **A CRL from a directory**
  ([#76](https://github.com/czinda/hoike/issues/76)). The `url` may be
  `ldap://` or `ldaps://` in builds with `dogtag-sync`. StartTLS is the
  default on `ldap://` and a bind never goes over cleartext. Run against
  389 DS in CI.
- **TLS for the PostgreSQL and MariaDB issuance mirrors.**
  `sslmode=verify-full` and `ssl-mode=VERIFY_IDENTITY` verify the server
  against the CA named by `mirror_tls_ca`. The MariaDB client also accepts a
  certificate from a public web CA; PostgreSQL trusts only `mirror_tls_ca`.
  `sslmode=require` and `ssl-mode=REQUIRED` are refused, because they
  encrypt without authenticating the server.

### Seeing what a fleet holds

- **Health probes** ([#53](https://github.com/czinda/hoike/issues/53)).
  `server.health_listen` opens a listener with `GET /healthz` and `GET
  /readyz`. `/readyz` answers 200 only when every configured CA has a bundle
  loaded and the clock is inside its validity window, so a load balancer can
  take a node with an expired bundle out of rotation. It does not say the
  bundle is the newest one.
- **Fleet freshness from one node.** `hoike_fleet_node_epochs_behind` and
  `hoike_fleet_node_last_heard_seconds` say how far behind each other node
  is and when it last said so. Every gossip node now announces what it
  holds.
- **How long a revocation took to arrive**:
  `hoike_revocation_propagation_seconds`. The clock starts at the CA's
  revocation time. No alert rule ships for it.
- **A chained audit file and `hoike audit verify`**
  ([#75](https://github.com/czinda/hoike/issues/75)). `[audit] path` keeps a
  copy of every audit event in a file where each record carries the SHA-256
  of the one before. `hoike audit verify` reports any record that was
  changed, removed or inserted. With `checkpoint_key` the node signs
  checkpoints, and with `journal = true` it hands each record to journald
  to be forwarded off the host. The checkpoint key is a file key: it does
  not hold against the service account or root.
- **Audit events that were missing**: login, failed login, logout, an
  operator's reload and key rotation now write one.
- **Thirteen more alert rules**, 30 in all.
  [Monitoring and Alerting](/operate/monitoring/) lists them.

### Fixed

- **A serial the bundle does not hold is answered from the generation being
  served** ([#59](https://github.com/czinda/hoike/issues/59)). Whether such a
  serial may be called `unknown` was decided by the CA's *configured*
  `completeness`, without the generation's own claim or its validity window.
  On 0.3.2 a node serving a generation the signer had downgraded to
  `partial`, or one that had expired, still signs a fresh `unknown` for a
  nonce request, and an edge still forwards for one. Now a scope is
  `authoritative-complete` only when the configuration and the admitted
  bundle both say so, a nonce request outside the generation's window is
  answered `tryLater`, and a signed `unknown` never outlives the
  generation's `nextUpdate`. A downgraded generation is answered
  `unauthorized` on every node that admits it until a complete one replaces
  it.
- **CertIDs match with or without the NULL digest parameter**
  ([#60](https://github.com/czinda/hoike/issues/60)). Clients encode the
  digest algorithm in a CertID with a NULL parameter or with none; both name
  the same certificate. Bundles store the NULL form, and on 0.3.2 a request
  in the other form misses: `unauthorized`, or a signed `unknown` on an
  authoritative live scope, for a certificate the bundle holds. Both forms
  now find the same entry, pre-signed and live, over GET and POST, for SHA-1
  and SHA-224/256/384/512. Bundles and signed bytes do not change.
- **Forwarding nodes count the answer the client was sent**
  ([#63](https://github.com/czinda/hoike/issues/63)). On 0.3.2 a `tryLater`
  or `internalError` that the node generates while forwarding is recorded as
  `status="forwarded"`, so an upstream outage looks like successful
  forwarding. `forwarded` now means the upstream's answer was relayed.
- **The live-nonce interoperability claim is corrected**
  ([#66](https://github.com/czinda/hoike/issues/66)). The matrix implied
  live signing was verified with EC and RSA keys by five clients. Two answers
  in it are signed on demand. [Client Interoperability](/evaluate/client-interop/#what-the-live-nonce-row-measures)
  now says which, and the test run counts them.
- **`hoike check` loads signing material the way the first pass does**
  ([#14](https://github.com/czinda/hoike/issues/14)). On a signer or combined
  node it loads each CA's signing key (file, PKCS#11 or demo), applies
  `[crypto]` policy to `sig_alg` and `certid_compat`, checks that
  `responder_cert` certifies the key, and loads the seal pair and the
  live-nonce signer. It prints a `Signing Material` section and exits 1 with
  the message `hoike serve` would stop with. `hoike serve` runs the same
  check before its first pass. It does not read the revocation source, so it
  cannot say the source is reachable or fresh.
- **An unrecognised `server.mode` is refused**
  ([#13](https://github.com/czinda/hoike/issues/13)). `hoike check` also
  prints what the mode implies: `produces bundles: yes`, or `no, holds no
  signing key`.
- **One serial is one entry, however it is written**
  ([#12](https://github.com/czinda/hoike/issues/12)). `0A`, `000A`, `0x0a`
  and `00:0a` are the same serial in a CRL and in `--good-serials`. A serial
  in both is signed once, as revoked, and `hoike sign` prints how many there
  were. The generator and the `ahu` bundle builder refuse a repeated entry
  key, so no caller can write the bundle that 0.3.2 wrote.
- **`key_rotation.check_interval_hours` takes effect**
  ([#11](https://github.com/czinda/hoike/issues/11)). A CA with a
  `[ca.X.key_rotation]` block and a `responder_cert` is checked on that
  interval between signing passes, and `rotation_command` runs when it is
  due. `hoike check` prints the resulting cadence.
- **Revocation times and reasons from Dogtag are read correctly.** `revokedOn`
  was read as a count of milliseconds, which put every revocation in January
  1970, and the reason was never read, so every revocation was served as
  `unspecified`. Found by running the feeds against 389 DS 2.5 and 3.1,
  along with four feed defects that lost changes or failed on directories
  above the server's size limit.
- **A retried import could leave a node that does not start**, and a newly
  created state directory was not made durable. Found by killing `hoike
  import` at every step and replaying what a power cut could leave.
- **A second server started on a node by mistake no longer writes to the
  audit file** of the first.

### Changed

- **A node does less work for each request**
  ([#31](https://github.com/czinda/hoike/issues/31)): about 2.0 µs of its
  own time where it took 4.6 µs (ECDSA P-256) or 6.6 µs (ML-DSA-87), and 18
  allocations where it made 62. Measured in process on one laptop. What it
  sends is unchanged, octet for octet.
- **The reload poll loads a bundle only when its file changed.** An idle
  edge with a 343 MiB bundle used to move between 348 MiB and 1.6 GiB
  resident, because every 15-second poll reloaded the unchanged bundle.
- **A live `unknown` that cannot be signed is answered `internalError`**, not
  `unauthorized`. The `HoikeInternalErrors` alert covers it.
- **`hoike_requests_total{status}` on a forwarding node** is `tryLater` or
  `internalError` when the node answered in the upstream's place. A
  dashboard that reads `forwarded` as "requests sent upstream" should read
  `hoike_nonce_requests_total{outcome="forwarded"}`.
- **`hoike_requests_total{status}` for a response that covers several
  certificates** is `good`, `revoked` or `unknown`. Such responses were all
  counted as `served`.
- `GET /api/admin/bundles` reports `configured_completeness` beside
  `completeness` for each bundle. `completeness` is the value in force.
- A signing pass runs `batch_interval` seconds after the previous one. With
  `urgent_revocation` on, 0.3.2 rounded that up to a multiple of the
  300-second urgent poll.
- **`server.multi_certid`** decides what happens to a request with more than
  one CertID: `"first"` (the default, as before) answers for the first,
  `"reject"` answers `malformedRequest`. Both are now counted.

### Qualification

New evidence in this release, each with what it does not cover:

- **ML-DSA verified by three more implementations**: Bouncy Castle 1.87, the
  Go 1.27 standard library and Python `cryptography` 51, at all three
  levels. Not NSS, GnuTLS, a Dogtag ML-DSA CA or any client over HTTP.
- **The 389 DS change feeds against a live directory**, 389 DS 2.5 and 3.1.
  The records are written by the tests in Dogtag's form; no Dogtag CA has
  been used.
- **SQL mirrors over TLS** against PostgreSQL 14 and 17 and MariaDB 10.11
  and 11.4. Managed and clustered databases are not tested.
- **Crash and power-loss tests for the state directory**, under a strict
  POSIX durability model. No run on a real block layer.

[Delivery Status](/project/delivery-status/) has the table.

## 0.3.2 — 2026-12-17

Released as tag `v0.3.2`: four archives and `ghcr.io/czinda/hoike:0.3.2`.
See [Release Artifacts](/project/release-artifacts/).

Bundle seals in ML-DSA and RSA, ML-DSA signing keys in the encoding OpenSSL
writes, security headers on the management plane, and a client
interoperability matrix run in CI. The bundle format version is unchanged.

### Check before upgrading

- **`[crypto] policy` now governs the seal key, and refuses.** In 0.3.1 the
  policy ignored the seal. Now a seal key outside the profile stops the
  signing pass: `cnsa-2.0` needs ML-DSA-87, `pqc-only` any ML-DSA,
  `cnsa-1.0` RSA of at least 3072 bits with SHA-384, `high-assurance`
  RSA-4096 with SHA-384/512 or ML-DSA. **A signer on one of those profiles
  with a P-256 seal must provision a conforming seal key before it
  upgrades** — `hoike check` on 0.3.2 says so before anything is signed.
  `compatibility` (the default) and `enterprise` still accept P-256.
- **Edges upgrade before a seal changes algorithm.** Edges on 0.3.1 or
  earlier verify P-256 seals only; they refuse an ML-DSA or RSA seal and keep
  serving the generation they have. P-256 seals work in both directions
  between 0.3.0, 0.3.1 and 0.3.2. The procedure is in the
  [runbook](/operate/runbook/rotation/#changing-the-seal-key-or-algorithm).
- **Backing out is one-way once the new settings are used.** A 0.3.1 binary
  rejects a configuration that contains `seal_alg`, and cannot load an
  ML-DSA or RSA seal key.
- **A customised web UI** that loads scripts, styles or fonts from another
  origin is blocked by the new Content-Security-Policy.

### Seal algorithms

- **ML-DSA and RSA seal keys.** `seal_key`, `hoike sign --seal-key` and
  `ahu apply --seal-key` accept ML-DSA-44/65/87 and RSA (2048–8192 bits)
  PKCS#8 files as well as ECDSA P-256. The type is read from the file. Until
  now a deployment signing responses with ML-DSA still authenticated each
  bundle to its edges with ECDSA; a `pqc-only` or `cnsa-2.0` deployment can
  now seal with ML-DSA. See [CMS Seals](/evaluate/cms-seals/).
- **`seal_alg`** (per CA) and **`--seal-alg`** choose the RSA form:
  RSASSA-PSS (`rsa-pss-sha256`, the default) or PKCS#1 v1.5, each with
  SHA-256, SHA-384 or SHA-512. P-256 and ML-DSA keys need no setting.
- **Mixed-algorithm seal trust.** A seal CA of one algorithm may certify a
  signer of another, so an existing classical seal CA can issue an ML-DSA
  seal certificate during a migration. Pins and `seal_authorizations` work
  with every key type.
- **The seal algorithm is reported.** `hoike check` on a signer loads each
  seal key, makes and verifies a seal, applies the policy and prints the
  algorithm; on an edge it names the algorithm of the authenticated seal.
  `ahu inspect` has a Seal section, `ahu verify --config` prints the
  algorithm, `POST /api/admin/bundles/verify` returns `seal_algorithm`, and
  the admission audit event carries `seal_alg`.
- **ML-DSA seals carry SHA-512** as the manifest digest, as RFC 9882
  requires implementations to support. The reader also accepts SHA-256.
- **Seals are tested against OpenSSL's CMS.** `openssl cms -verify` accepts
  every seal algorithm hoike writes, and the `ahu` reader verifies seals
  `openssl cms -sign` makes. Three new golden vectors are RSA-PSS, RSA
  PKCS#1 and ML-DSA-87 seals made by OpenSSL 3.5.

### Fixed

- **ML-DSA signing keys written by OpenSSL load.** `openssl genpkey -algorithm
  ML-DSA-65` writes the private key in the `both` form of RFC 9881 §6 (the
  32-byte seed and the expanded key together). 0.3.0 and 0.3.1 read only the
  bare `seed` form and refuse that file with `key does not contain a valid
  ML-DSA-44, ML-DSA-65, or ML-DSA-87 PKCS#8 private key`. From 0.3.2 both
  forms load, for batch signing, live nonce signing and `hoike sign
  --pq-signing-key`. With the `both` form the seed must derive the expanded
  key stored beside it. A file holding only the expanded key (OpenSSL's
  `priv-only`) is still refused, because no seed can be recovered from it,
  and the error now says so. See
  [ML-DSA key files](/evaluate/post-quantum/#ml-dsa-key-files).
- **A CA appeared twice on the dashboard and Bundles page** under the default
  `certid_compat = "dual"`: `GET /api/admin/bundles` returned one row per
  CertID scope. It now returns one row per loaded bundle.
- **The console header was unreadable** — white text on a light background.
- A request for a web UI asset that does not exist is answered 404, not with
  the application shell.

### Security

- **The web UI and admin API send security headers.** UI documents carry a
  Content-Security-Policy (scripts, styles and API calls from the same
  origin only; no framing), `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`. Admin API
  responses, which include session tokens, are `Cache-Control: no-store`.
  Until now neither sent any of these. See
  [Admin API and RBAC](/deploy/admin-api/#response-headers).

### Platform

- **Red Hat Enterprise Linux is supported from RHEL 10.** RHEL 9 is not a
  supported platform. The `-gnu` archives need glibc 2.38: they start on
  RHEL 10 (glibc 2.39; measured on AlmaLinux 10) and do not start on RHEL 9.
  PKCS#11 signing from that archive is measured against SoftHSM2, not yet on
  a RHEL 10 host, and the RPM spec is still unbuilt there. The archives are
  built as before; this is a statement of support.

### Qualification

- **Client interoperability matrix.** OpenSSL, NSS, Go, Java and Python
  clients query hoike in seven configurations and verify the answers
  themselves; a CI job requires all five. Three things an operator should
  know: `certid_compat = "sha256"` is answered `unauthorized` to
  default-configured OpenSSL, NSS, Go and Java clients, which send SHA-1
  CertIDs; Go's and Python's OCSP libraries cannot verify `rsa-pss-*`
  responses; and Python `cryptography`'s single-response properties raise on
  the two-entry answers the default `certid_compat = "dual"` produces. See
  [Client Interoperability](/evaluate/client-interop/).
- **ML-DSA is tested against independent implementations.** A CI job
  (`pqc`, Debian 13) checks ML-DSA-44/65/87 against OpenSSL 3.5: OpenSSL
  generates the keys and certificates, hoike signs, and `openssl ocsp`
  verifies every response, batch and live nonce; hoike authenticates ML-DSA
  CRLs OpenSSL signed and rejects an altered one. The same job runs the
  PKCS#11 provider against Kryoptic 1.5.5, a software token with
  `CKM_ML_DSA`, with P-256, P-384 and RSA keys repeated there as a second
  PKCS#11 implementation beside SoftHSM2.
- **The PostgreSQL and MariaDB mirror tests run.** The ten live-database
  tests had never run in CI. A job (`sql-mirrors`) runs them against
  PostgreSQL 14 and 17 and MariaDB 10.11 and 11.4, and fails if any is
  skipped.
- **Web UI tests.** The console had none. It now has 55 unit and component
  tests and a Chromium smoke test against a real node. See
  [Web UI](/deploy/web-ui/#tests).
- **Status table.** The repository's `docs/status.toml` records, per
  capability, what is implemented and what is qualified, with evidence; the
  README table is generated from it and CI fails when the two disagree.
- All four new jobs gate image publication. Tests: 407 on default features,
  462 with `tls,metrics,pkcs11,dogtag-sync`.

### Known issues carried forward

Open against 0.3.1 and not fixed in 0.3.2. All four are fixed in
[0.4.0](#040--2026-12-28).

- `hoike check` does not load file **signing** keys or apply `[crypto]`
  policy to them, so a file signing key that violates the policy shows at
  the first signing pass, not at check time. It does now check seal keys.
  ([#14](https://github.com/czinda/hoike/issues/14))
- An unrecognised `server.mode` is accepted, and the node then does not
  sign. ([#13](https://github.com/czinda/hoike/issues/13))
- A revoked serial repeated in `--good-serials` with different zero-padding
  yields a bundle with a duplicate entry key, which a reader rejects.
  ([#12](https://github.com/czinda/hoike/issues/12))
- `key_rotation.check_interval_hours` is parsed and never used; the check
  cadence is `batch_interval`. ([#11](https://github.com/czinda/hoike/issues/11))

Still open: the seal key is always a file — there are no PKCS#11 seal keys,
and no P-384, P-521 or EdDSA seals — and vendor HSMs, a live 389 DS and the
SQL backends over TLS remain unqualified. [Delivery Status](/project/delivery-status/)
has the full list.

## 0.3.1 — 2026-12-17

Released as tag `v0.3.1`: four archives and `ghcr.io/czinda/hoike:0.3.1`.
See [Release Artifacts](/project/release-artifacts/) for what was run against them.

### Cryptographic agility

More signature algorithms, on file keys and on HSMs. The ahu bundle format is
unchanged and existing configurations parse unchanged. The operator-facing
reference is [Signature Algorithms and Crypto Policy](/deploy/crypto-policy/).

**Added**

- **RSA and larger-curve OCSP signing.** `sig_alg` and `hoike sign --sig-alg`
  accept `ecdsa-p384`, `ecdsa-p521`, `rsa-pkcs1-sha256|384|512` and
  `rsa-pss-sha256|384|512` for file keys, alongside `ecdsa-p256` and ML-DSA.
  RSA keys from 2048 to 8192 bits. Demo keys stay P-256/ML-DSA and are
  refused, not substituted, for the new algorithms.
- **PKCS#11 signing for every algorithm**, through a provider that discovers
  mechanisms from the token, prefers combined mechanisms, never falls back to
  software, finds keys by `key_label` and/or `key_id`, and pools sessions
  (`session_pool_size`, default 4) with one-shot recovery.
- **`hoike check` and `hoike serve` probe PKCS#11 tokens**: open the token,
  report the mechanism, locate the key, verify an on-token self-test
  signature, apply policy, confirm `responder_cert` certifies the key. Failure
  exits 1; the server refuses to start.
- **Live nonce signing for every algorithm** on file and PKCS#11 keys
  (previously ECDSA P-256 only).
- **`[crypto]` policy**: profiles `compatibility` (default), `enterprise`,
  `high-assurance`, `cnsa-1.0`, `pqc-only`, `cnsa-2.0`, with overrides,
  enforced on every signing pass before a key is used.
- **Wider verification**: `ahu verify` and CRL sources accept ECDSA
  P-384/P-521 and RSASSA-PSS issuers and responders.
- A cryptographic provider layer (`hoike_sign::crypto`), interoperability
  tests against the OpenSSL command line, and a
  [cryptographic inventory](https://github.com/czinda/hoike/blob/main/docs/crypto-inventory-2026-12-16.md).

**Changed — check before upgrading a signer**

- A PKCS#11 key's public half is now established at load by an on-token
  self-test. A token that exposes no public key for a delegated responder key
  needs `responder_cert` configured; previously such a key was used unverified.
- A file key whose type does not match `sig_alg`, or a `responder_cert` that
  does not certify the file key, now fails the signing pass. Previously a
  mismatched responder certificate was embedded and produced responses relying
  parties could not verify.
- Response verification checks the responder certificate's key type and curve
  against the signature algorithm instead of assuming P-256.

Tests: 373 on default features, 427 with `tls,metrics,pkcs11,dogtag-sync`,
including a SoftHSM2-backed PKCS#11 test in CI. At the tag, ML-DSA on a token
and vendor HSMs are not exercised. The policy does not yet govern CMS seals or CRL
verification, `hoike check` does not evaluate it for file keys, and a
configured seal key is P-256 only — a `pqc-only` deployment still seals its
bundles with ECDSA.

### Fixes from running the 0.3.0 artifacts

Merged in [czinda/hoike#6](https://github.com/czinda/hoike/pull/6) and released
in 0.3.1. None changes how the responder answers, and none is in the 0.3.0
artifacts.

- **Licence texts ship with the binaries.** Release archives add `LICENSE`,
  `LICENSE-APACHE`, `LICENSE-MIT`, `THIRD-PARTY-LICENSES.md`, `README.md` and
  `CHANGELOG.md`, and the packaging step fails if any is missing. The container
  image carries the licence files and notices in `/usr/share/doc/hoike/`, and
  the container smoke test checks for them.
- **`THIRD-PARTY-LICENSES.md`.** The licence texts of the 307 Rust crates the
  binaries statically link (for the shipped feature set on all four release
  targets) and of the 24 npm packages the embedded web UI is built from.
  Generated from the lockfiles by `scripts/third-party-licenses.sh`; the
  Security Audit CI job fails a dependency change that does not regenerate it.
- **A gated glibc floor.** `scripts/check-glibc-floor.sh` fails a release
  build whose `hoike` or `ahu` needs a glibc newer than 2.38. The floor used to
  be whatever the CI runner's headers made it.
- **"Which release artifact" guidance** — which archive runs on which
  distribution, and that the musl build cannot sign through PKCS#11. On this
  site: [Release Artifacts](/project/release-artifacts/).
- **Documentation corrected against the running binaries.** The runbook's
  description of `rotation_command` (it runs as `sh -c <command>` with no
  arguments), the all-CA signing route (`POST /api/admin/sign/all`), the
  duplicate-entry-key trap (zero-padding, not any repeat) and the README's
  binary sizes. This site already carries the corrected text.
- **The outage budget for CRL sources was documented wrongly.** The runbook
  and this site gave `validity_secs − batch_interval` for every deployment.
  With a CRL source a response's validity counts from the CRL's own
  `thisUpdate`, so re-signing does not extend it: the budget is
  `validity_secs` minus the age of the newest CRL, and `validity_secs` must
  exceed the CA's CRL publication interval. Behaviour is unchanged since
  0.3.0; only the documentation was wrong. See the
  [Operations Runbook](/operate/runbook/outage-budget/).
- **Three examples on this site did not work and are corrected.** The gossip
  page gave `hoike keygen --gossip`; there is no such command, and identity
  keys are made with `openssl genpkey -algorithm ed25519`. The post-quantum
  page showed `hoike sign` with flags that do not exist, and a `--seal-key`
  example with an ML-DSA key, which every release rejects.

Two defects were found while checking this site against the binaries and were
open at this release (both are fixed in [0.4.0](#040--2026-12-28)): an unrecognised `server.mode` is accepted and runs serving-only, so
a typo of `signer` or `combined` silently disables signing; and on 0.3.1
`hoike check` does not load file signing keys, so a key or `[crypto]` policy
problem passes the check and the node then exits at its first signing pass.
See [Delivery Status](/project/delivery-status/#fixed-in-040).

## 0.3.0 — 2026-12-16

*Release readiness and operability.* The OCSP data plane's decisions are
unchanged: request parsing, routing, bundle admission and status selection
answer exactly as in 0.2.0. What changed is everything around them — what the
published artifacts contain, how the project is built and gated, and what an
operator is given to run it.

Both test suites pass — **345** tests on default features and **394** with
`tls,metrics,pkcs11,dogtag-sync` — alongside a clean
`cargo clippy --all-features -D warnings`, `cargo audit` and `cargo deny`.

### If you only read one section

- **Published artifacts now have the management plane.** 0.2.0's binaries and
  image were built with cargo's defaults: no admin or metrics TLS, no
  `/metrics`, no directory source, no HSM support, no web UI. 0.3.0 builds
  everything with `tls,metrics,pkcs11,dogtag-sync,embed-webui`.
- **The container image works.** The 0.2.0 image could not start on any host.
  The 0.3.0 image is run and scanned in CI before it is pushed.
- **`metrics_listen` without the `metrics` feature is now refused** at startup
  and by `hoike check`. It used to bind the port and answer every scrape with
  HTTP 503. This is the one change that can stop a previously "working"
  configuration from starting — see [Upgrading](/operate/upgrading/).
- **There is an operations runbook, deployment packaging and alerting rules.**
  See [Operations Runbook](/operate/runbook/),
  [Deployment Packaging](/deploy/packaging/) and
  [Monitoring and Alerting](/operate/monitoring/).

### Security

- **Dependency advisories closed.** `cargo audit` reported seven advisories
  and five yanked crates; all are resolved. `serde_json` 1.0.157
  (RUSTSEC-2026-0650, -0649, -0659), `url` 2.5.9 (RUSTSEC-2026-0592), `rustix`
  1.1.6 (RUSTSEC-2026-0486), `quinn-udp` 0.5.16 (RUSTSEC-2026-0538), and the
  yanked `ecdsa`, `serde` family and `pin-project-lite` releases. Two needed
  dependency bumps: `ed25519-dalek` 2 → 3 (carrying `curve25519-dalek` 5.1.0,
  RUSTSEC-2026-0620, under the Ed25519 verification that authenticates gossip)
  and `rusqlite` 0.32 → 0.44 (`libsqlite3-sys` 0.41, RUSTSEC-2026-0459, in the
  issuance mirror). Neither required a source change.
- **`rustls-pemfile` removed from first-party code.** PEM loading for admin
  TLS and the LDAPS CA bundle now uses `rustls::pki_types::pem::PemObject`.
  The unmaintained crate (RUSTSEC-2025-0134) remains only transitively,
  through `axum-server`.
- **Serials query parameters are bounded.** `?ca=` is capped at 256 bytes and
  `?cursor=`, `?since=` and the `/{serial}` path segment at 1 KiB, checked
  before the audit line is written. An authenticated Viewer could previously
  spend arbitrary allocation and audit-log volume on one request.
- **Web UI dependencies updated** — React Router 7.18.7, Vite 6.4.6,
  cross-spawn 7.1.2, typescript-eslint 8.76.0; CI and the image builder use
  Node 24 LTS. High and critical npm findings block publication.
- **Release gates.** Pull requests run the container smoke test and scan the
  image's OS packages for high and critical vulnerabilities. Publication waits
  for the audit, the platform tests, all four archive builds, the deployment
  checks, the enclave job and the container checks, and the release job
  verifies all four archive checksums.

### Added

- **Bundle identity.** The signer assigns each generation a UUIDv7
  `bundle_id`; previously every bundle carried the nil UUID. It appears in
  `ahu inspect`, in the `signer_generation` and `bundle_install*` audit
  events, in `POST /api/admin/sign*` responses, in `GET /api/admin/bundles`
  and as a Bundle ID column in the web UI. A bundle materialized by
  `ahu apply` gets an identity derived from the delta-chain head digest
  (UUIDv8) rather than inheriting its base's, so replaying a chain reproduces
  the same id while two distinct artifacts never share one.
- **`hoike query --cert FILE --issuer FILE`.** The diagnostic client takes
  certificate files (PEM or DER) instead of pre-extracted base64 preimages,
  prints the derived issuer hashes so they can be compared with
  `ahu inspect`, and refuses a pair where the issuer did not issue the
  certificate. `--issuer-name-b64` / `--issuer-key-b64` still work and produce
  a byte-identical CertID.
- **`hoike --version` and `ahu --version`.**
- **Routing-collision metric.** `hoike_routing_collisions_total{ca}` and
  `hoike_routing_collision_scopes{ca}`, plus a `routing_collision` audit
  event, for two configured scopes answering for one serial under the same
  issuer hashes.
- **`deploy/` — reference packaging.** Hardened systemd units for the edge,
  signer and combined profiles (exposure 1.1 and 1.5 under
  `systemd-analyze security`), sysusers and tmpfiles fragments, an RPM spec
  that splits `ahu` into its own Apache-2.0 OR MIT subpackage, a two-tier
  compose example, and a configuration template that deliberately will not
  start until a CA scope is added. The RPM spec has **not** been built or
  installed on RHEL 9.
- **Seventeen Prometheus alerts and a Grafana dashboard**, each alert with a
  promtool unit test that drives the series and asserts it fires. The
  dashboard (twelve graphs in three rows) uses only metrics the server
  actually emits.
- **Enclave (air-gapped) CI job.** `scripts/enclave-smoke.sh` runs the whole
  offline path from an empty directory and asserts an authenticated
  installation, a rejected replay of an older generation, `GOOD` / `REVOKED` /
  `unauthorized` answers, and that no private key material crossed the gap.
- **Operations runbook** (`docs/operations.md`, 15 sections).
- **`cargo deny` gate** covering licences, banned crates (a second TLS stack:
  `openssl`, `openssl-sys`, `native-tls`) and source provenance.
- **A release profile**: thin LTO, one codegen unit, stripped symbols, and
  `panic = "abort"` so a panicking signer crashes cleanly rather than
  unwinding while it holds the writer lock.
- **`CHANGELOG.md`.**

### Changed

- **Shipped artifacts carry the management plane** (above).
- **`metrics_listen` without the `metrics` feature is refused** (above).
- **CI runs on every push**, and the security audit and container jobs —
  which their own trigger conditions had made unreachable — now gate every
  pull request. GitLab gained an equivalent supply-chain audit job.
- **`hoike check` labels build and transport failures `Build/transport:`**
  rather than `Mode:`.
- **Container base images are pinned** to one Debian release on both stages:
  `rust:1.97-slim-trixie` and `distroless/cc-debian13:nonroot`.

### Fixed

- **The container image could not start, and never could** (glibc mismatch
  between a floating build stage and a Debian 12 runtime).
- **`cargo check -p hoike-sign --features pkcs11` failed** for any downstream
  crate depending on `hoike-sign` with `pkcs11` alone.
- **Bundle errors in `hoike check` name the file.** A missing bundle used to
  print a bare `No such file or directory` with no path.
- **The empty NIAP heading in `hoike check`.** An edge with no management or
  inter-component channels now says so — `None configured — the OCSP data
  plane on server.listen is the only channel, and it is plaintext by design` —
  instead of printing a heading with nothing under it.
- **The shipped RPM configuration template could never be initialized**
  (`state_db` nested the bundle directory). All packaging now uses
  `/var/lib/hoike/state`.
- **The security target named the wrong version and runtime base**; both
  protection-profile targets now say 0.3.0 and `cc-debian13`, and
  FPT_IDV_EXT.1 moves from Gap to Met.

### Known issues in the 0.3.0 artifacts

See [Release Artifacts](/project/release-artifacts/#known-issues-in-the-030-artifacts): the
`-gnu` archives need glibc 2.38, the musl archive cannot sign through PKCS#11,
and the archives and image carry no licence texts (fixed for the next
release).

Two defects in the software itself were recorded and open at this release.
Both are fixed in [0.4.0](#040--2026-12-28).

- **`key_rotation.check_interval_hours` does nothing.** The key is parsed and
  never read. The responder certificate is checked before startup and before
  every generation pass, so the effective cadence is `batch_interval`.
- **A revoked serial repeated in `--good-serials` with different zero-padding
  produces a bundle that fails at load.** `hoike sign` exits 0; admission
  rejects the bundle with `duplicate entry key`. A byte-identical serial is
  fine (revocation wins). Run `hoike check` against a bundle before it leaves
  the signer.

## 0.2.0 — 2026-08-29

The first tagged release
([v0.2.0](https://github.com/czinda/hoike/releases/tag/v0.2.0)): four platform
archives with checksums, and a container image. Development then continued for
72 commits under the same crate version without a release — the October 2026
audit remediation, the SQL issuance mirror, the Dogtag change feeds and the
serials query API all landed in that window and are first *released* in 0.3.0.

The 0.2.0 binaries were built without any optional feature, and the 0.2.0
container image cannot start. Use 0.3.0.
