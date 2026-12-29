---
title: "Air-Gap Deployments"
description: "hoike supports air-gapped (enclave) deployments where there is no network connectivity between the signer and edge nodes. Bundles are transferred via…"
---

hoike supports air-gapped (enclave) deployments where there is no network connectivity between the signer and edge nodes. Bundles are transferred via removable media, and the edge serves responses using byte-identical code — there is no special air-gap binary.

## When to Use Air-Gap Mode

Air-gap deployments are appropriate for:

- **Classified networks** where no data path exists between the signing environment and the serving environment
- **High-security enclaves** with strict network segmentation requirements
- **Compliance regimes** that mandate physical separation of key material from internet-facing infrastructure
- **Disaster recovery** environments where gossip infrastructure is unavailable

## Configuration

An enclave node is an edge with nothing but the OCSP data plane: no admin listener, no metrics listener, no revocation source, no `forward_to` and no gossip.

```toml
[server]
mode   = "edge"
listen = "0.0.0.0:2560"

[storage]
bundle_dir = "/var/lib/hoike/bundles"
state_db   = "/var/lib/hoike/state"
# The seal certificate carried across the gap with the first bundle.
# Without configured seal trust, import and serving both refuse the bundle.
seal_signer_pins = ["/etc/hoike/seal-cert.pem"]

[gossip]
enabled = false

[[ca]]
label          = "enterprise-issuing-01"
nonce_policy   = "ignore"
completeness   = "partial"
```

Everything else is standard edge configuration — the same `[[ca]]` sections, the same `[storage]` layout, the same serving behavior.

A binary built with cargo's default features — no `tls`, `metrics`, `pkcs11`, `dogtag-sync` or web UI — is the natural enclave build: it contains no management plane at all. The release archives and container image carry the full feature set and work equally well; an enclave simply does not configure those listeners.

### What crosses the gap

Exactly two files, and no secrets:

- the `.ahu` bundle, every transfer — or, after the first, a delta that carries only what changed (see [Carrying Only What Changed](#carrying-only-what-changed));
- the seal signer certificate the edge pins it against, once (and again when the seal key rotates).

No signing key, no seal key, no DSN and no network path leave the signing side.

### What `hoike check` reports

On a correctly configured enclave edge the trusted-channel section reads:

```text
  ── Transport / Trusted Channels (NIAP PPCA) ──
    None configured — the OCSP data plane on server.listen is the only channel, and it is plaintext by design (responses carry their own signatures and CMS seal).
```

That is the expected posture for an enclave, not a finding. (Before 0.3.0 the heading was printed with nothing under it.)

## Bundle Import Workflow

```mermaid
flowchart LR
    A[Signer produces bundle] --> B[Copy to removable media]
    B --> C[Physical transfer]
    C --> D["Verify: ahu verify bundle.ahu --config hoike.toml"]
    D --> E["Import: hoike import --bundle … --ca … --config …"]
    E --> F[Edge serves responses]
```

A replayed older bundle is refused at the import step with a rollback error. That is the mechanism working, not a fault to clear: never reset state to make an import succeed.

### Step by Step

1. **Signer produces bundles** on the signing network as usual (via `batch_interval` scheduling).

2. **Copy bundles to removable media.** USB drives, optical discs, or any physically transferable storage.

3. **Physically transfer the media** to the air-gapped network following your site's security procedures.

4. **Verify bundles before importing.** On the air-gapped edge (or a verification workstation on the air-gapped network), authenticating under the edge's configured seal trust:

   ```bash
   ahu verify /media/usb/bundles/enterprise.ahu --config /etc/hoike/hoike.toml
   ```

   A bare `ahu verify FILE` invocation fails — verification is always an explicit mode. See [Verification with `ahu verify`](#verification-with-ahu-verify).

5. **Initialize state once, before the first import** (and before the first `serve`):

   ```bash
   hoike init-state --config /etc/hoike/hoike.toml
   ```

6. **Install the verified bundle:**

   ```bash
   hoike import --bundle /media/usb/bundles/enterprise.ahu \
                 --ca enterprise-issuing-01 \
                 --config /etc/hoike/hoike.toml
   ```

   Import is an **offline, authenticated, recoverable installation**, not a staging copy:

   - **Authenticated.** The bundle is verified under the configured CMS seal trust and scope authorizations, even if `allow_unauthenticated_bundles` is set for demo serving. Rollback and fork checks run against committed state.
   - **Single-read source.** The bundle is read exactly once before installation, so everything published comes from the checked bytes even if the source media changes afterwards.
   - **Recoverable.** The immutable generation snapshot is written and fsynced first, the state descriptor is committed atomically (the installation commit point), and only then is the configured bundle path published. A failure before the commit preserves the previous generation byte-for-byte; a failure after it recovers from the committed snapshot, and retrying the identical import repairs the published path.
   - **Scoped.** `--ca` selects the destination through the configuration — the CA's `bundle_file` when set, otherwise `bundle_dir/<label>.ahu`. Unknown or unsafe labels are rejected.
   - **Offline.** Import fails while a server holds the writer lock on the state directory — stop `hoike serve` first. There is no `--force`; import refuses an active writer by design. Completion instructs you to start the server.

   `hoike check` remains read-only throughout: it validates configuration and bundle trust without installing anything or changing state.

## Carrying Only What Changed

New in 0.4.0. After the first bundle, a later generation can cross the gap as a delta. A delta holds no key and is not trusted or served: the edge rebuilds the signer's bundle from it byte for byte and admits that bundle under its own seal.

1. **Sign one pass at a time from the signer's configuration**, with `incremental_signing = true` on the CA and the same signing key from pass to pass:

   ```bash
   hoike sign --config /etc/hoike/signer.toml --ca enterprise-issuing-01 \
     --delta-out /media/transfer/enterprise-issuing-01.delta.ahu
   ```

   The pass signs what changed and its share of renewals, keeps the rest, installs the generation as `hoike import` would, and writes the delta from the generation the node held before. The signer's configuration must pin its own seal certificate, since it admits what it signs. The first pass has nothing to build on and says so: carry `bundle_dir/<label>.ahu` that once. A key on a token takes its PIN from `pin_env`; the pass does not prompt.

2. **Carry the delta.** `ahu delta OLD NEW -o FILE` makes the same file from two full bundles, on any host that has both, and needs no key.

3. **Import it on the edge, with the server stopped:**

   ```bash
   hoike import --bundle /media/transfer/enterprise-issuing-01.delta.ahu \
                 --ca enterprise-issuing-01 \
                 --config /etc/hoike/hoike.toml
   ```

Things to know:

- **A delta applies to exactly one generation.** If the edge holds another — it missed a transfer, or was restored — the import fails, says so, and changes nothing: carry the full bundle. Keep each full bundle on the signer side until the next has crossed.
- **The delta is small only when the pass kept most responses.** A delta between two whole generations is larger than the bundle: the saving needs `incremental_signing`, and passes less than half a response's validity apart. A pass that reports `0 kept` signed the whole CA; carry the bundle.
- **`incremental_signing` halves the outage tolerance.** A generation is promised at least half of `validity_secs`, not nearly all of it — plan transfer cadence around that ([Signer Mode](/deploy/signer/#incremental-signing)).
- **An edge on 0.3.2 applies no delta.** Upgrade the edge first, or carry full bundles.

The [runbook](/operate/runbook/air-gap/) works through sizing `validity_secs` and `batch_interval` for a signer run by hand. Upstream's enclave CI job carries a delta this way between processes on one host; nothing here has run at scale or across hosts.

## Verification with `ahu verify`

Always verify bundles before importing. `ahu verify` requires an explicit mode:

| Invocation | What it validates |
|------------|-------------------|
| `ahu verify FILE --config PATH` | **Authenticated.** Structure, digests, and the CMS seal under the configured trust and scope-authorization policy. Missing trust, corrupt seals, expired seal certificates, and unauthorized scopes fail. |
| `ahu verify FILE --structure-only` | **Structure only.** Container structure and content digests; prints `Structure valid; authenticity not checked.` Never a basis for import decisions outside local demos. |
| `ahu verify FILE --entries --config PATH` | As `--config`, plus checks each embedded OCSP response signature via the embedded responder keys. |

```text
$ ahu verify demo-ca.ahu --config /etc/hoike/hoike.toml
Verifying demo-ca.ahu...
  Header:           OK
  Manifest parse:   OK
  Index digest:     OK
  Data digest:      OK
  Sort order:       OK
  Entry bounds:     OK
  Entry count:      OK
  Seal present:     yes

  Manifest digest: 20f0c3b6d69d7e00069225bb645dffe98033c739a1ac7786b771872207cbc089
  CMS seal:         authenticated
  Signer SHA-256:   2cfea351262015a2f46c7cd27b07ef92a6d0024f854004945cd7554766ebec21

Bundle authenticated. Installation eligibility not checked.
```

"Installation eligibility not checked" means `ahu verify` does not consult the anti-rollback store: whether this epoch is acceptable on this edge is decided by `hoike import`.

If verification fails, do **not** import the bundle. Investigate the cause — possible media corruption, tampering, or a stale bundle from the wrong signer.

## Byte-Identical Serving Code

The edge binary is exactly the same regardless of how bundles arrive:

- Via a shared volume or scheduled copy into `bundle_dir`
- Via `hoike import` from removable media
- Via pull-on-announce, on a connected fleet that has switched it on

There is no compile-time flag, no special air-gap mode in the binary, and no runtime code-path divergence. The only difference is configuration: `gossip.enabled = false`.

This means security auditors can verify a single binary for all deployment models.

## Tested in CI

Since 0.3.0 the whole offline path is exercised on every pull request, on both CI pipelines, by [`scripts/enclave-smoke.sh`](https://github.com/czinda/hoike/blob/main/scripts/enclave-smoke.sh). Starting from an empty directory and a default-feature build, it:

1. generates a CA, two end-entity certificates, a CRL and a seal pair;
2. signs a sealed bundle on the "signer side";
3. carries the bundle and the seal certificate across a simulated gap;
4. installs with `hoike import` and serves with no admin plane, no metrics listener, no source, no forwarding and no gossip.

It then asserts: the installation was authenticated; `hoike check` reports the `None configured` posture above; **replaying an older generation is refused** by the anti-rollback store — the classic sneakernet failure; the responder answers `GOOD`, `REVOKED` and `unauthorized` correctly; `ahu verify` passes against the pin; and no private key material reached the enclave side. Releases cannot be published unless this job passes.

Since 0.4.0 the same script also carries a later generation across as a delta, with a second signing host and a second edge: `hoike sign --config … --delta-out` on the signer side and `hoike import` of the delta on the enclave side.

You can run the same script against your own build as an acceptance test.

## Operational Considerations

### Plan Import Frequency Around Validity Windows

Bundles have a `validity_secs` window (default 86400). You must import fresh bundles **before the current bundle expires**, or the edge will start returning stale responses that relying parties may reject.

How long a bundle stays usable depends on the revocation source, because a response's validity counts from the source's snapshot time, not from when it was signed:

```
directory source:  outage_budget = validity_secs − batch_interval
CRL source:        outage_budget = validity_secs − (age of the newest CRL the signer has read)
```

With a directory source and the defaults (86400 s validity, 3600 s batch interval), a freshly produced bundle has about 23 hours left. With a CRL source, re-signing the same CRL does not extend anything — only a newer CRL does — so a bundle built from a 20-hour-old CRL at the default validity has about four hours left however recently it was signed. For air-gap, set `validity_secs` to cover the CA's CRL publication interval **plus** your transfer cadence, and check the window on the bundle you are about to carry with `ahu inspect`. The arithmetic is worked through in the [Operations Runbook](/operate/runbook/outage-budget/).

### state_db Must Persist

The `state_db` directory stores epoch high-water marks, manifest-digest records, and committed bundle snapshots. It **must persist** across restarts, even in air-gap mode. State is strict: a missing or corrupt state directory is a **recovery error**, never a silent fresh timeline — `hoike serve` refuses to start without initialized state, and `hoike import` requires state that has already been initialized with `hoike init-state`.

If `state_db` is lost:

- Restore it from backup — marks, snapshots, and lock file **as one unit**; do not re-initialize over recovery material
- See [Anti-Rollback Protection](/operate/anti-rollback/) for the full state and exclusive-writer semantics

### Only Full, Uncompressed Bundles Are Served

The serving profile admits **full, uncompressed bundles only**. A delta is never served. One that names the bundle it produces — which is what hoike's signer, `hoike sign --config --delta-out` and `ahu delta` write since 0.4.0 — is turned back into that full bundle first, by `hoike import` or by the reload poll, and the full bundle is what admission sees. `ahu apply BASE DELTA -o OUT` rebuilds the same sealed bundle offline without a key and without installing it.

Any other delta, delta chains, tombstones and compression are ahu format features that the serving path rejects at admission — an orphan delta never becomes durable state. In 0.3.2 and earlier hoike's signer produced full bundles only and no delta was applied by a node. To serve a delta that does not name its target, materialize it into a full bundle first:

```sh
ahu apply base.ahu delta.ahu -o merged.ahu \
  --seal-key /etc/hoike/keys/seal.p8 \
  --seal-cert /etc/hoike/keys/seal.crt \
  --input-signer-pin /etc/hoike/trust/seal-signer-2026.crt
```

For such a delta `ahu apply` produces an **unsigned** intermediate by default (with its own derived bundle ID, not the base's); sealing it requires the seal key pair and authenticated inputs (see [Seal Trust Policy](/deploy/seal-trust/)). For air-gap transfers, the simplest posture remains transferring full bundles only — the size overhead buys operational simplicity.

### No Automatic Urgent Revocation

In connected deployments an urgent revocation triggers immediate off-cycle bundle production, and your distribution carries the new generation to the edges within minutes. Across an air gap there is no such path. If an urgent revocation occurs:

1. The signer produces the off-cycle bundle as usual
2. You must physically transfer it to the air-gapped network
3. The edge cannot serve the updated revocation status until the import completes

With `urgent_revocation = "delta"` on a running signer (0.4.0, off by default) the off-cycle pass also writes `<label>.delta.ahu`, which `hoike import` installs on an edge that holds the generation before it. That shortens the transfer, not the walk: the latency is still yours. A delta generation expires with the generation it was built on, so the next scheduled bundle must still cross.

Plan your incident response procedures to account for the physical transfer latency.
