---
title: Web UI
description: hoike includes a React + PatternFly 6 web dashboard for monitoring
  and managing the OCSP responder. The UI is served at /ui/ on the same listener
  as…
slug: 0.3/deploy/web-ui
---

hoike includes a React + PatternFly 6 web dashboard for monitoring and managing the OCSP responder. The UI is served at `/ui/` on the same listener as the admin API: the dedicated `server.admin_listen` when one is configured (recommended, with `admin_tls`), otherwise alongside the OCSP protocol endpoints on the OCSP port.

Since 0.3.0 the UI is **embedded in every release archive and in the container image**. An empty `[server.webui]` table turns it on; no separate download or build is needed. (RPMs built from the reference spec omit it, because embedding needs a Node toolchain in the build root.)

## Pages

| Page | Description |
|------|-------------|
| **Dashboard** | Server mode, uptime, total entries, bundle count. Per-CA status table with rotation indicators. |
| **Bundles** | Bundle inventory table with each bundle's **Bundle ID** (the UUIDv7 assigned when it was produced), epoch, entry count and freshness. Reload button. Detail view per CA. Inspect, diff, extract and apply pages for uploaded bundles. |
| **CAs** | Per-CA list with algorithm, nonce policy, cert expiry, rotation status. Detail view with config and action buttons. |
| **Signing** | Trigger signing operations (combined/signer mode only). Per-CA sign buttons. |
| **Query** | OCSP query form with serial, issuer hashes, and algorithm preference. Displays parsed results. |
| **Gossip** | Fleet membership and, per node and scope, the last announced epoch, how many epochs behind it is and when it was last heard from — colour-coded (when gossip is enabled). |
| **Config** | Read-only view of the running configuration (passwords and keys redacted). |

## Setup

### Released binaries and the container image

Nothing to build. Add the table and restart:

```toml
[server.webui]
# Empty: serve the embedded UI
```

### Development mode (disk serving)

Build the UI and configure hoike to serve from disk:

```sh
cd webui
npm install
npm run build    # Produces webui/dist/
```

Add to `hoike.toml`:

```toml
[server.webui]
static_dir = "/path/to/hoike/webui/dist"
```

For hot-reload during development:

```sh
cd webui
npm run dev      # Starts Vite on http://localhost:9000
```

The Vite dev server proxies `/api/admin` to `http://localhost:2560`.

### Building an embedded binary yourself

Build the UI **first**, then build with the `embed-webui` feature to bake it into the binary — a missing or stale `webui/dist` silently ships an empty or old UI. Node.js 24 is what CI and the image builder use:

```sh
(cd webui && npm ci --no-audit --no-fund && npm run build)
cargo build --release --locked --features tls,metrics,pkcs11,dogtag-sync,embed-webui
```

Add `[server.webui]` to your config (without `static_dir`) to enable the embedded UI:

```toml
[server.webui]
# No static_dir — served from embedded binary
```

### Authentication

The webui requires `[server.admin]` to be configured with at least one operator. The login page authenticates against the admin API and stores a session token in the browser's `sessionStorage`.

Role-based access controls which pages and actions are available:

| Role | Visible pages | Actions |
|------|---------------|---------|
| Administrator | All | Sign, rotate, reload, view config |
| Operator | All except config details | Sign, reload |
| Viewer | Dashboard, Bundles, CAs, Query, Gossip | Read-only |

## Technology stack

* React 19 + TypeScript
* PatternFly 6 (Red Hat's design system)
* Vite 6 (build tool)
* React Router 7 (client-side routing)
* Pure React state management (useState, useEffect, useContext)

## Security headers

Since 0.3.2 the UI is served with a Content-Security-Policy that allows
scripts, styles, fonts and API calls from the same origin only and forbids
framing, with `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and
`Referrer-Policy: no-referrer`. The full list is under
[Admin API and RBAC](/0.3/deploy/admin-api/#response-headers).

A `static_dir` UI gets the same headers. **A customised UI that loads
scripts, styles or fonts from another origin is blocked by the policy** —
serve them from the same origin. The application shell is served `no-cache`
and content-hashed assets `immutable`, so an upgraded server is not masked by
a cached old console.

## Tests

Since 0.3.2 the UI has 55 unit and component tests (Vitest and Testing
Library: the API client, session lifetime, role gating in the shell, and the
Dashboard, Gossip and Signing pages) and a Chromium smoke test that drives a
real combined node with the embedded UI — login, every page, a signing pass,
and a viewer being refused — and fails on any Content-Security-Policy
violation. Both run in CI, with lint, on every pull request.

```sh
cd webui
npm run lint
npm test
```

Not covered: the Bundles upload pages (inspect, verify, diff, apply), the
CAs, Query and Config pages, an accessibility audit, and any browser but
Chromium ([czinda/hoike#32](https://github.com/czinda/hoike/issues/32)).

The smoke test found three defects, fixed in 0.3.2: a CA appeared twice on
the Dashboard and Bundles page under the default `certid_compat = "dual"`;
the console header was white text on a light background; and a missing asset
was answered with the application shell.

A high or critical npm advisory blocks a release. The licence notices of the
npm packages the UI is built from ship in `THIRD-PARTY-LICENSES.md` since
0.3.1.
