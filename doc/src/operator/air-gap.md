# Air-Gap Deployments

hoike supports air-gapped (enclave) deployments where there is no network connectivity between the signer and edge nodes. Bundles are transferred via removable media, and the edge serves responses using byte-identical code — there is no special air-gap binary.

## When to Use Air-Gap Mode

Air-gap deployments are appropriate for:

- **Classified networks** where no data path exists between the signing environment and the serving environment
- **High-security enclaves** with strict network segmentation requirements
- **Compliance regimes** that mandate physical separation of key material from internet-facing infrastructure
- **Disaster recovery** environments where the normal bundle distribution path is unavailable

## Configuration

Air-gap mode is simply an edge with gossip disabled:

```toml
[server]
mode   = "edge"
listen = "0.0.0.0:2560"

[storage]
bundle_dir       = "/var/lib/hoike/bundles"
state_db         = "/var/lib/hoike/state"
seal_signer_pins = ["/etc/hoike/trust/seal-signer.pem"]   # carried across the gap once

[gossip]
enabled = false

[[ca]]
label          = "enterprise-issuing-01"
certid_compat  = "dual"
nonce_policy   = "ignore"
```

Everything else is standard edge configuration — the same `[[ca]]` sections, the same `[storage]` layout, the same serving behavior. An enclave configuration also has **no** admin listener, no metrics listener, no revocation source, no `forward_to`, and no gossip; if you need any of those, you are not running an enclave. It needs seal trust (`seal_signer_pins` or `seal_trust_anchors`) so that imported bundles authenticate. A build at default features — with no management plane at all — is sufficient for an enclave edge.

### What `hoike check` reports

On an enclave edge, `hoike check` should report `Seal: authenticated` for each bundle and, in the trusted-channel section, a line like:

```
None configured — the OCSP data plane on server.listen is the only channel, and it is
plaintext by design (responses carry their own signatures and CMS seal)
```

That is the expected posture for an enclave, not a finding. (Before 0.3.0 the section printed an empty `Transport / Trusted Channels (NIAP PPCA)` heading, which read as "the check did not run".) Until the first bundle is imported, `hoike check` exits 1 because the expected `bundle_dir/<label>.ahu` does not exist yet; the error names that path.

## Bundle Import Workflow

```mermaid
flowchart LR
    A[Signer produces bundle] --> B[Copy to removable media]
    B --> C[Physical transfer]
    C --> D["Verify: ahu verify bundle.ahu --config hoike.toml"]
    D --> E["Import: hoike import --bundle … --ca … --config …"]
    E --> F[Edge serves responses]
```

### Step by Step

1. **Signer produces bundles** on the signing network as usual (via `batch_interval` scheduling).

2. **Copy bundles to removable media.** USB drives, optical discs, or any physically transferable storage. Exactly two kinds of file need to cross the gap: the `.ahu` bundle and, once, the seal signer certificate the edge pins it against. No keys, no DSN, no network.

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
   - **Scoped.** `--ca` selects the destination through the configuration — the CA's `bundle_file` when set, otherwise `bundle_dir/<label>.ahu`. Unknown or unsafe labels are rejected. The file name on the media does not matter; the installed name does — the server only ever looks for `bundle_dir/<label>.ahu`.
   - **Audited.** The installation emits `bundle_install` and `bundle_install_committed` audit events carrying the bundle's `bundle_id`, so what crossed the gap can be matched to the signer's `signer_generation` event for the same generation.
   - **Offline.** Import fails while a server holds the writer lock on the state directory — stop `hoike serve` first. There is no `--force`; import refuses an active writer by design. Completion instructs you to start the server.

   `hoike check` remains read-only throughout: it validates configuration and bundle trust without installing anything or changing state.

## Verification with `ahu verify`

Always verify bundles before importing. `ahu verify` requires an explicit mode:

| Invocation | What it validates |
|------------|-------------------|
| `ahu verify FILE --config PATH` | **Authenticated.** Structure, digests, and the CMS seal under the configured trust and scope-authorization policy. Missing trust, corrupt seals, expired seal certificates, and unauthorized scopes fail. |
| `ahu verify FILE --structure-only` | **Structure only.** Container structure and content digests; prints `Structure valid; authenticity not checked.` Never a basis for import decisions outside local demos. |
| `ahu verify FILE --entries --config PATH` | As `--config`, plus checks each embedded OCSP response signature via the embedded responder keys. |

```bash
$ ahu verify bundle-epoch-42.ahu --config /etc/hoike/hoike.toml
✓ CMS seal valid and trusted (signer: CN=OCSP Signer, O=Example Corp)
✓ Epoch 42 — chain consistent
✓ Manifest integrity OK (sha-256)
```

Replaying an older bundle across the gap — the classic sneakernet failure — is refused by import with an anti-rollback error (`reason="rollback"` on a serving reload). That is the mechanism working, not a fault; publish the current generation.

If verification fails, do **not** import the bundle. Investigate the cause — possible media corruption, tampering, or a stale bundle from the wrong signer.

## Byte-Identical Serving Code

The edge binary is exactly the same regardless of how bundles arrive:

- Via a shared volume, `rsync`, or scheduled fetch from the signer
- Via manual file copy (e.g., `scp`)
- Via `hoike import` from removable media

There is no compile-time flag, no special air-gap mode in the binary, and no runtime code-path divergence. The only difference is configuration: `gossip.enabled = false`.

This means security auditors can verify a single binary for all deployment models.

## Tested in CI

The whole offline path is exercised on every pipeline run by `scripts/enclave-smoke.sh` (the `Enclave deployment` / `enclave-deployment` CI job, at default features, and a dependency of the GitHub release job). Starting from an empty directory it generates a CA, two end-entity certificates, a CRL, and a seal pair; signs a sealed bundle; carries one file across a simulated gap; installs it with `hoike import`; and serves from it with no admin plane, no metrics listener, no revocation source, no forwarding, and no gossip. It asserts:

- the authenticated installation;
- the `None configured` trusted-channel posture in `hoike check`;
- an anti-rollback rejection of a replayed older generation;
- `GOOD`, `REVOKED`, and `unauthorized` answers;
- `ahu verify` against the pin;
- that no private key material reached the enclave side.

## Operational Considerations

### Plan Import Frequency Around Validity Windows

Bundles have a `validity_secs` window (default 86400). You must import fresh bundles **before the current bundle expires**, or the edge will start returning stale responses that relying parties may reject.

The **signer outage budget** — the maximum time you can go without producing a new bundle — is:

```
outage_budget = validity_secs − batch_interval
```

With defaults (86400 s validity, 3600 s batch interval), you have a 23-hour window, and the source's own `nextUpdate` (for example the CRL's) can shorten it further. For air-gap, plan your physical transfer cadence well within this window — a daily transfer against the default 24-hour validity leaves very little margin, so raise `validity_secs` on the signer for enclave scopes if transfers are daily, and keep `urgent_revocation` handling in your incident procedure.

### Reload Cost

A running enclave edge polls `bundle_dir` every 15 seconds (`HOIKE_RELOAD_INTERVAL_SECS`) and re-verifies the whole bundle, seal included, on each poll — about 100 ms of CPU for a 25 MB bundle. On an enclave, where bundles change at most once per transfer, raising the interval costs nothing. Note that `hoike import` itself requires the server to be stopped; start it again afterwards.

### Container Images

The published image runs as `nonroot`, uid 65532. If an enclave edge runs it, the state volume must be writable by that uid; the bundle volume can stay read-only.

### state_db Must Persist

The `state_db` directory stores epoch high-water marks, manifest-digest records, and committed bundle snapshots. It **must persist** across restarts, even in air-gap mode. State is strict: a missing or corrupt state directory is a **recovery error**, never a silent fresh timeline — `hoike serve` refuses to start without initialized state, and `hoike import` requires state that has already been initialized with `hoike init-state`.

If `state_db` is lost:

- Restore it from backup — marks, snapshots, and lock file **as one unit**; do not re-initialize over recovery material
- See [Anti-Rollback Protection](./anti-rollback.md) for the full state and exclusive-writer semantics

### Only Full, Uncompressed Bundles Are Served

The serving profile admits **full, uncompressed bundles only**. Delta bundles, delta chains, tombstones, and compression are ahu format features that the serving path rejects at admission — an orphan delta never becomes durable state. If your signing side produces deltas, materialize them into a full bundle first:

```sh
ahu apply base.ahu delta.ahu -o merged.ahu \
  --seal-key /etc/hoike/keys/seal.p8 \
  --seal-cert /etc/hoike/keys/seal.crt \
  --input-signer-pin /etc/hoike/trust/seal-signer-2026.crt
```

`ahu apply` produces an **unsigned** intermediate by default; sealing it requires the seal key pair and authenticated inputs (see [Seal Trust Policy](./seal-trust.md)). For air-gap transfers, the simplest posture remains transferring full bundles only — the size overhead buys operational simplicity.

### No Automatic Urgent Revocation

In gossip-connected deployments, urgent revocations trigger immediate off-cycle bundle production and gossip notification. In air-gap mode, there is no notification channel. If an urgent revocation occurs:

1. The signer produces the off-cycle bundle as usual
2. You must physically transfer it to the air-gapped network
3. The edge cannot serve the updated revocation status until the import completes

Plan your incident response procedures to account for the physical transfer latency.
