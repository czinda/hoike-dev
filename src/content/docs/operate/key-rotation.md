---
title: "Key Rotation"
description: "hoike monitors OCSP signing certificate expiry and can automatically execute a renewal command when the certificate approaches its expiration date."
---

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
| `renew_before_days` | integer | `7` | Days before cert expiry to trigger the renewal warning and rotation command |
| `check_interval_hours` | integer | `1` | How often the certificate is checked between signing passes, for a CA with a `responder_cert`. `0` is a configuration error. Parsed and ignored in 0.3.2 and earlier. See below. |
| `rotation_command` | string | — | Shell command to execute when renewal is needed |

## How it works

The responder certificate is checked once before startup and again before every generation pass, and the 7-day `renew_before_days` default applies even with no `[ca.key_rotation]` block.

A CA with a `[ca.key_rotation]` block and a `responder_cert` is also checked every `check_interval_hours` between passes, and `rotation_command` runs when it is due. A check between passes renews the certificate and reloads the live signer; it does not produce a generation. `hoike check` prints the resulting cadence, and `check_interval_hours = 0` is refused. Without a `key_rotation` block there is no timer and the cadence is `batch_interval` (default one hour). Key rotation writes a `key_rotation` audit event.

> **0.3.2 and earlier parsed `check_interval_hours` and ignored it**, so the cadence was `batch_interval` whatever the setting said: `check_interval_hours = 1` against a `batch_interval` of 86400 gave a daily check. A configuration carried over from those releases with `check_interval_hours = 0` now fails to load. See [Release Notes](/project/release-notes/#040--2026-12-28).

At each check, hoike:

1. Parses the `responder_cert` to extract `notBefore` and `notAfter`
2. Computes `expires_in_secs = notAfter - now`
3. Evaluates the rotation status:

| Status | Condition | Action |
|--------|-----------|--------|
| **Ok** | `expires_in_secs > renew_before_days * 86400` | Log info: "OCSP signing certificate valid" |
| **RenewSoon** | `0 < expires_in_secs <= renew_before_days * 86400` | Log warning + execute `rotation_command` |
| **Expired** | `expires_in_secs <= 0` | Log error: "OCSP signing certificate has EXPIRED" + execute `rotation_command` |

After the check — and after the rotation command, if one ran — the signer re-reads the certificate. If it is still outside its validity window the generation pass is refused (`responder certificate is not currently valid after renewal check`) rather than producing responses nobody will trust. The symptoms are a signer that fails every pass, an epoch that stops advancing (the `HoikeEpochNotAdvancing` alert) and an [outage budget](/operate/runbook/outage-budget/) that starts to drain.

## Rotation command

The `rotation_command` is executed via `sh -c` whenever a check finds the certificate in the `RenewSoon` window or already expired — so it runs on every pass until renewal succeeds, and should be idempotent. hoike passes it **no arguments and no extra environment** — the CA label appears only in hoike's own log line — so write whatever the script needs into the command string, as the example above does. hoike monitors and invokes; it does not itself obtain a certificate. Under the shipped systemd units the command runs inside the signer's sandbox. Typical implementations:

- Request a new certificate from the CA via EST or CMP
- Trigger a certmonger renewal
- Call an internal API to issue a new OCSP signing certificate
- Send an alert to the operations team

## Admin API

The rotation status for each CA is available via the admin API:

```
GET /api/admin/rotation
```

Returns a list of per-CA rotation statuses with `expires_in_secs` for dashboard display. The admin API also exposes `POST /api/admin/rotate/{label}` to manually trigger the rotation command.

## Certificate requirements

The OCSP signing certificate must:

- Have the `id-kp-OCSPSigning` Extended Key Usage
- Be issued by the CA it serves
- Include `id-pkix-ocsp-nocheck` extension (recommended)

hoike validates these properties and logs warnings when they are missing. Use `hoike check` to verify certificate configuration before deployment.

## Rotating in practice

- **OCSP signing key.** Install the new key and responder certificate, then produce a generation. Responses already published stay valid until their `nextUpdate` — relying parties validate them against the responder certificate embedded in each response, not against the key you hold now. Keep the old certificate's validity overlapping the outage budget.
- **With `incremental_signing`.** A new signing key, responder certificate or algorithm means the next pass signs a whole generation; nothing is kept across the change.
- **Seal key.** Add the new seal certificate to every edge's `seal_signer_pins` **before** the signer starts using the new key, and confirm with `hoike check` on each edge. Remove the old pin only when no edge is serving a bundle sealed with it. The reverse order fails admission on every edge at once.

The [Operations Runbook](/operate/runbook/rotation/) covers both procedures.
