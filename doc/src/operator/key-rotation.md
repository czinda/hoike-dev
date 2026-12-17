# Key Rotation

hoike monitors OCSP signing certificate expiry and can automatically execute a renewal command when the certificate approaches its expiration date.

## Configuration

```toml
[[ca]]
label          = "enterprise-ca"
responder_cert = "/etc/hoike/ocsp-responder.pem"

[ca.key_rotation]
renew_before_days = 7
rotation_command  = "/usr/local/bin/renew-ocsp-cert.sh enterprise-ca /etc/hoike/ocsp-responder.pem"
```

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `renew_before_days` | integer | `7` | Days before cert expiry to trigger the renewal warning and rotation command. The default applies even with no `[ca.key_rotation]` table. |
| `check_interval_hours` | integer | `1` | **Parsed but not consumed.** Setting it changes no behaviour; see [Check cadence](#check-cadence). |
| `rotation_command` | string | — | Command to run when renewal is needed, as `sh -c <command>` with no arguments |

Monitoring applies only where `responder_cert` is configured.

## How it works

### Check cadence

The signer checks the responder certificate once before startup and again **before every signing pass**. The effective cadence is therefore `batch_interval` (plus any urgent-revocation or on-demand passes), not a separate timer. `check_interval_hours` is accepted by the configuration parser for compatibility but nothing reads it; treat the cadence as `batch_interval` until that is wired up.

### Evaluation

Before each signing pass, hoike:

1. Parses the `responder_cert` to extract `notBefore` and `notAfter`
2. Computes `expires_in_secs = notAfter - now`
3. Evaluates the rotation status:

| Status | Condition | Action |
|--------|-----------|--------|
| **Ok** | `expires_in_secs > renew_before_days * 86400` | Log info: "OCSP signing certificate valid" |
| **RenewSoon** | `0 < expires_in_secs <= renew_before_days * 86400` | Log warning + execute `rotation_command` |
| **Expired** | `expires_in_secs <= 0` | Log error "OCSP signing certificate has EXPIRED" + execute `rotation_command` |

After running the command, the signer re-reads the certificate.

### Expired responder certificate

If the re-read certificate is still outside its validity window, the signer **refuses the pass** with `responder certificate is not currently valid after renewal check`, rather than emitting responses nobody will trust. The symptom is a signer that logs `OCSP signing certificate has EXPIRED` and then fails every pass, an epoch that stops advancing (`HoikeEpochNotAdvancing`), and the [outage budget](signer.md#signer-outage-budget) draining. Edges keep serving the last good generation until its `nextUpdate`.

## Rotation command

The `rotation_command` is executed as `sh -c <command>` when the certificate is inside the renewal window **or already expired**. It receives **no arguments** — not the CA label, not the certificate path — so the command string itself must name what it renews (put the label and path in the string, as in the example above). A non-zero exit is logged with its stderr. hoike **monitors and invokes**; it does not itself obtain a new certificate. Typical implementations:

- Request a new certificate from the CA via EST or CMP
- Trigger a certmonger renewal
- Call an internal API to issue a new OCSP signing certificate
- Send an alert to the operations team

## Admin API

The rotation status for each CA is available via the admin API:

```
GET /api/admin/rotation
```

Returns a list of per-CA rotation statuses with `expires_in_secs` for dashboard display. The admin API also exposes `POST /api/admin/rotate/{label}` (administrator role) to manually trigger the rotation command.

## Rotating the OCSP signing key

Install the new key and the new responder certificate, then produce a generation. The new `responder_cert` must certify the new key — a mismatch fails the signing pass — and the key's type must still match `sig_alg`. Responses in previously published bundles remain valid until their `nextUpdate`: they were signed by the old key, and relying parties validate them against the responder certificate embedded in each response (RFC 9919 §3.2.2), not against whatever key you hold now. Keep the old responder certificate's validity overlapping the outage budget so nothing in flight breaks.

## Rotating the seal key

The seal authenticates bundles to your own edges, not to relying parties, and the order matters:

1. Add the new seal certificate to every edge's `storage.seal_signer_pins` **before** the signer starts using the new key.
2. Run `hoike check` on each edge and confirm both pins load.
3. Switch the signer to the new `seal_key` / `seal_cert`.
4. Remove the old pin only after no edge is serving a bundle sealed with it.

Reversing that order fails admission on every edge at once with `reason="bundle"`. See [Seal Trust Policy](seal-trust.md) and the [Operations Runbook](operations.md).

## Certificate requirements

The OCSP signing certificate must:

- Have the `id-kp-OCSPSigning` Extended Key Usage
- Be issued by the CA it serves
- Include `id-pkix-ocsp-nocheck` extension (recommended)

hoike validates these properties and logs warnings when they are missing. Use `hoike check` to verify certificate configuration before deployment.
