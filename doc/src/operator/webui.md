# Web UI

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

- React 19 + TypeScript
- PatternFly 6 (Red Hat's design system)
- Vite 6 (build tool)
- React Router 7 (client-side routing)
- Pure React state management (useState, useEffect, useContext)

The UI has no automated tests of its own yet: CI type-checks and builds it, and a high or critical npm advisory blocks a release. The licence notices of the npm packages it is built from ship in `THIRD-PARTY-LICENSES.md` from the release after 0.3.0.
