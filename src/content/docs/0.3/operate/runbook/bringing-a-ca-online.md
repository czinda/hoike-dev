---
title: Bringing a CA online
description: "1. Initialise state. State is never created implicitly:"
slug: 0.3/operate/runbook/bringing-a-ca-online
---

1. **Initialise state.** State is never created implicitly:

   ```bash
   hoike init-state --config /etc/hoike/hoike.toml
   ```

   Starting `serve` against an uninitialised directory fails with
   *"State is never created implicitly; run `hoike init-state`"*. This is
   deliberate: an implicitly created state directory would be an implicitly
   reset anti-rollback high-water mark.

2. **Provision trust.** For a signer: `issuer_cert` (independently obtained —
   never taken from the CRL), the signing key (`signing_key.type = "file"` with
   a `path`, or `"pkcs11"`), and a seal key/certificate pair distinct from the
   signing key. For an edge: `seal_signer_pins` (exact signer certificates) or
   `seal_trust_anchors`, plus `seal_authorizations` if you want to restrict
   which producer may claim which CA scope. With no configured trust there is
   no authenticated admission — do not treat certificates embedded in a bundle
   as trust anchors.

3. **Check the configuration.**

   ```bash
   hoike check --config /etc/hoike/hoike.toml
   ```

   It validates config, reports the effective trusted-channel posture, loads
   each configured bundle and reports its seal trust — without touching state.

4. **Produce or install the first bundle.** Signer:

   ```bash
   hoike sign --ca demo-ca --crl /var/lib/pki/demo.crl --issuer /etc/pki/demo-ca.der \
     --signing-key /etc/hoike/ocsp-key.p8 \
     --seal-key /etc/hoike/seal-key.p8 --seal-cert /etc/hoike/seal-cert.pem \
     -o /var/lib/hoike/bundles/demo-ca.ahu
   ```

   Enclave edge (offline, server stopped):

   ```bash
   hoike import --bundle /media/transfer/demo-ca.ahu --ca demo-ca --config /etc/hoike/hoike.toml
   ```

5. **Start and verify.**

   ```bash
   systemctl start hoike-signer      # or hoike-edge / hoike-combined
   hoike query --url http://127.0.0.1:2560 --cert /etc/pki/leaf.pem --issuer /etc/pki/demo-ca.pem
   ```

## Two things that surprise operators on day one

**`hoike check` fails until a generation exists.** The bundle stage reports
`FAIL — configuration error: reading bundle bundles/demo-ca.ahu: ... No such
file or directory` and the command exits 1. That is correct — there is nothing
to serve — but it means `hoike check` is not usable as a liveness probe on a
cold volume without a start period. The shipped compose example gates its edges
on a signer healthcheck with `start_period: 30s` and `retries: 6` for exactly
this reason.

**A CRL-backed signer with no good-serial list can only answer `revoked` or
`unauthorized`.** A CRL enumerates revocations, not issuances: it cannot tell
hoike that serial `01` was ever issued. There is no `good_serials`
configuration key — only the `--good-serials` CLI flag, taking a file of hex
serials. Without it, a `partial`-completeness scope answers `unauthorized`
(RFC 9919 §3.2.3) for every serial that is not on the CRL, including every
valid certificate you have issued. Either supply `--good-serials`, or use a
source that knows about issuance (the 389 DS feeds, which populate the SQL
issuance mirror). Operators who see `unauthorized` for a certificate they know
is good should check this first.

A related trap: a serial that the CRL revokes and that `--good-serials` also
lists *with different zero-padding* (`0A` in one, `000A` in the other — the
same integer, different bytes) produces two entries with the same CertID.
`hoike sign` writes that bundle without complaint; the server rejects it at
load with `bundle error: duplicate entry key at index N: <hex>`. A
byte-identical serial is fine — revocation wins. Write good-serial lists in the
same hex form the CA uses (`openssl x509 -noout -serial`), and run
`hoike check` against the bundle before it leaves the signer.

> **Fixed on `main`, not yet released.** There `hoike sign` reads a serial as a
> number, so `0A`, `000A`, `0x0a` and `00:0a` are one entry, signed as
> revoked, and a line that is not a hexadecimal serial stops the run with
> the file and line number instead of being skipped.

***
