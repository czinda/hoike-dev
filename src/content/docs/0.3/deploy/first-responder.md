---
title: Starting the Responder
description: This guide picks up from Your First Bundle. You will create a
  minimal configuration, validate it, start the responder, and test it with an
  OpenSSL OCSP…
slug: 0.3/deploy/first-responder
---

This guide picks up from [Your First Bundle](/0.3/deploy/first-bundle/). You will
create a minimal configuration, validate it, start the responder, and test
it with an OpenSSL OCSP client.

## 1. Create a configuration file

Create a minimal `hoike.toml` for edge mode (serving pre-signed responses):

```toml
[server]
mode        = "edge"
listen      = "0.0.0.0:2560"
max_request = 8192

[storage]
bundle_dir = "/tmp/hoike-demo/bundles"
# A directory, not a file: it holds state.json, the writer lock and the
# committed bundle snapshots. Give it a path of its own -- never nest it
# with bundle_dir.
state_db   = "/tmp/hoike-demo/state"
# Pin the demo seal certificate so the edge authenticates the bundle's
# CMS seal on admission. Admission is fail-closed: without configured
# seal trust, the edge refuses to serve the bundle.
seal_signer_pins = ["/tmp/hoike-demo/seal.crt"]

[[ca]]
label          = "demo-ca"
bundle_file    = "/tmp/hoike-demo/bundles/demo-ca.ahu"
nonce_policy   = "ignore"
# The bundle was produced from a CRL, which enumerates revocations but not
# issuance, so its scope is partial. A serial with no entry is answered
# with the unsigned `unauthorized` error -- see Revocation Sources.
completeness   = "partial"
```

Set up the directories and move the bundle into place:

```sh
mkdir -p /tmp/hoike-demo/bundles /tmp/hoike-demo/state
cp /tmp/hoike-demo/demo-ca.ahu /tmp/hoike-demo/bundles/
```

The file name matters. The server looks for exactly
`bundle_dir/<label>.ahu` (here `demo-ca.ahu`) unless the CA block overrides
it with `bundle_file`; a differently named file in the bundle directory is
ignored.

Save the configuration as `/tmp/hoike-demo/hoike.toml`.

## 2. Validate the configuration

Before starting the server, run `hoike check` to validate the
configuration and authenticate the bundle:

```sh
hoike check --config /tmp/hoike-demo/hoike.toml
```

```text
  Config:    OK (/tmp/hoike-demo/hoike.toml)
  Mode:      edge
  Listen:    0.0.0.0:2560
  Bundle:    /tmp/hoike-demo/bundles

  ── Transport / Trusted Channels (NIAP PPCA) ──
    None configured — the OCSP data plane on server.listen is the only channel, and it is plaintext by design (responses carry their own signatures and CMS seal).

  Bundle:    /tmp/hoike-demo/bundles/demo-ca.ahu
    Seal: authenticated (signer SHA-256: 2cfea351…)
    Scope: f84b96e8… epoch=1 completeness=Partial
    Scope: 475cf41f… epoch=1 completeness=Partial

  Bundles:   1
  Scopes:    2
  Entries:   6

  Read-only configuration and bundle authentication checks passed.
  Installation eligibility not checked.
```

This verifies that:

* the configuration parses and is one this build can honour (a
  configuration that needs a feature the binary was built without --
  `metrics_listen` without `metrics`, `admin_tls` without `tls` -- is
  refused here, not discovered later);
* every configured bundle exists and its CMS seal authenticates under the
  same admission trust policy the server uses. A missing bundle is reported
  with the path that was looked for.

`hoike check` is read-only: it never creates or changes state, and it does
not test whether the bundle's epoch would be accepted by the anti-rollback
store ("Installation eligibility not checked"). It exits non-zero until a
bundle exists, so it is a pre-flight check, not a liveness probe.

Fix any reported issues before proceeding.

## 3. Initialize state and start the responder

hoike never creates anti-rollback state implicitly. Initialize the state
directory once, then launch the OCSP responder:

```sh
hoike init-state --config /tmp/hoike-demo/hoike.toml
hoike serve --config /tmp/hoike-demo/hoike.toml
```

`init-state` bootstraps a fresh state directory and refuses to run against
one that is already initialized (there is no `--force`). `serve` holds an
exclusive writer lock on the state directory for the life of the process,
so only one hoike process may write a given state directory at a time.

You should see log output indicating the server is listening on port 2560
and has loaded the `demo-ca` bundle. The server is now ready to accept
OCSP requests.

To run in the background:

```sh
hoike serve --config /tmp/hoike-demo/hoike.toml &
```

## 4. Test with OpenSSL

Use `openssl ocsp` to query the responder for the status of one of the
issued certificates:

```sh
# Query status of a good certificate
openssl ocsp \
  -issuer /tmp/hoike-demo/ca.crt \
  -cert /tmp/hoike-demo/ee1.crt \
  -url http://localhost:2560 \
  -noverify
```

```text
/tmp/hoike-demo/ee1.crt: good
	This Update: Dec 17 02:59:31 2026 GMT
	Next Update: Dec 18 04:42:47 2026 GMT
```

> **Why `-noverify`.** This walkthrough signs responses with a standalone
> OCSP key (`ocsp.key`) that has no certificate, so OpenSSL has nothing to
> chain the response signature to. Without the flag it prints
> `Response Verify Failure … signer certificate not found` before the
> status. That is a property of the demo, not of hoike: a real deployment
> either signs with the CA key (try `--signing-key ca.key` in the previous
> page and OpenSSL prints `Response verify OK`) or configures a delegated
> `responder_cert`, which hoike embeds in every response per
> RFC 9919 §3.2.2. See [Signer Mode](/0.3/deploy/signer/).

Now query the revoked certificate:

```sh
# Query status of the revoked certificate
openssl ocsp \
  -issuer /tmp/hoike-demo/ca.crt \
  -cert /tmp/hoike-demo/ee3.crt \
  -url http://localhost:2560 \
  -noverify
```

This should return a response with status **revoked**, including the
revocation time from the CRL.

## 5. Test with hoike query

hoike includes a built-in diagnostic client. Give it the certificate and its
issuer; it derives the serial number and both issuer hashes itself:

```sh
hoike query \
  --url http://localhost:2560 \
  --cert /tmp/hoike-demo/ee1.crt \
  --issuer /tmp/hoike-demo/ca.crt
```

```text
Sending OCSP request to http://localhost:2560
  Serial:    28AB08A357ADD0AAF564525D12DB54DA740A4788
  Issuer name hash (SHA-256): 0df513e0fb8843980f1bc3e3259a6720da9e74f77d172e880e26e4d86666bf86
  Issuer key hash  (SHA-256): f84b96e80da5aad9ae56c006606c4c8f8bf5136104f89be54284549fe5f7094e
  Request:   115 bytes

── Response ──
  HTTP status: 200 OK
  Body size:   436 bytes
  OCSP status: Successful
  Algorithm:   ecdsa-p256-sha256
  Signature:   71 bytes
  Responses:   2
    [0] Status: GOOD
    [1] Status: GOOD
```

The two issuer hashes it prints are the same values `ahu inspect` shows for
the bundle's SHA-256 CA scope. When a query comes back `unauthorized`,
comparing them is the first thing to do. (Two responses, because the
bundle was built with `--certid-compat dual`: one `BasicOCSPResponse`
carries both the SHA-256 and the SHA-1 CertID.)

Both files may be PEM or DER. If the issuer did not issue the certificate,
the query is refused before anything is sent:

```text
--issuer did not issue --cert: the certificate names issuer 'O=Hoike Test,CN=Demo Issuing CA'
but --issuer has subject 'O=Hoike Test,CN=Demo Bundle Sealer'. The responder would answer
'unauthorized' for this pair.
```

To ask about a serial you have no certificate for, combine `--serial` with
`--issuer`:

```sh
hoike query --url http://localhost:2560 --serial DEADBEEF --issuer /tmp/hoike-demo/ca.crt
```

A serial that was never issued returns the unsigned `unauthorized` error
(`OCSP status: Unauthorized`, a 5-byte body): the demo scope is partial, so
the responder cannot assert anything about a serial it cannot see.

## 6. Connectivity checks

The OCSP data plane speaks only OCSP -- there is no `/health` endpoint on
the public port. The queries above are the connectivity check. For
continuous monitoring, configure the dedicated metrics listener
(`server.metrics_listen`, Prometheus format on `/metrics`) and watch that
instead.

## Understanding the response path

When the edge server receives an OCSP request, it:

1. Parses the request to extract the `CertID` (issuer name hash, issuer
   key hash, and serial number)
2. Looks up the `CertID` in the ahu bundle's sorted index via binary
   search
3. Returns the pre-signed response bytes directly from the in-memory
   bundle

There is no cryptographic work at request time. The response was fully
signed during the `hoike sign` step. The edge node is keyless.

## Stopping the server

```sh
# If running in the foreground, press Ctrl+C
# If running in the background:
kill %1
```

## Admin Web UI

If the admin API is configured, you can monitor the responder from a browser. Add to your `hoike.toml`:

```toml
[server.admin]
session_ttl_secs = 3600

[[server.admin.operators]]
name          = "admin"
password_hash = "$2b$12$..."   # bcrypt hash of your password
role          = "administrator"

[server.webui]
# Empty: serve the UI embedded in the binary. Release archives and the
# container image embed it. For a build without `embed-webui`, point
# static_dir at a built webui/dist instead.
```

Then visit `http://localhost:2560/ui/` for the dashboard: bundle status (including each bundle's ID), CA health, rotation status and more.

For this demo the admin API rides the OCSP port, and `hoike check` warns that operator credentials would cross in cleartext. Outside a demo, move it to its own listener with `server.admin_listen` and `[server.admin_tls]` -- see [Admin API and RBAC](/0.3/deploy/admin-api/).

## Next steps

You now have a working OCSP responder serving pre-signed responses. From
here you can:

* Read the [Configuration Reference](/0.3/reference/configuration/) for
  all available options
* Set up [Gossip Configuration](/0.3/deploy/gossip/) for multi-node
  edge fleets
* Explore the [hoike CLI Reference](/0.3/reference/hoike-cli/) for the
  full set of commands and flags
* Review the [Architecture Overview](/0.3/evaluate/architecture/) for a
  deeper understanding of the signer/edge split
