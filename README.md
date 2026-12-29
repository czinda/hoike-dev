# hoike.dev

The website for [hoike](https://github.com/czinda/hoike): landing page, documentation and Rust API
reference. Built with [Astro Starlight](https://starlight.astro.build/) and deployed as Cloudflare
Workers Static Assets from [czinda/hoike-dev](https://github.com/czinda/hoike-dev).

## Layout

| Path | What it is |
|---|---|
| `src/pages/index.astro` | Landing page |
| `src/content/docs/` | Documentation, one Markdown file per page, in five sections: `evaluate/`, `deploy/`, `operate/`, `reference/`, `project/` |
| `astro.config.mjs` | Site config and the sidebar |
| `src/data/release.json` | Facts about the current hoike release. **Generated** by `scripts/release-facts.mjs` |
| `src/content/docs/reference/cli-help.md` | `--help` of every command. **Generated** by the same script |
| `HOIKE_REF` | The hoike commit the Rust API reference is built from. Set by the same script |
| `src/data/legacy-urls.json` | Map from the pre-2026-12 `/doc/...html` URLs to the current pages; the build writes a redirect page for each |
| `src/styles/hoike.css`, `src/components/` | Theme and header |
| `api-index.html`, `api-theme.css`, `api-header.html` | Styling for the rustdoc output under `/api/` |

## Writing pages

Pages are plain Markdown with a `title` (and usually a `description`) in the front matter. Link to
other pages by site path with a trailing slash, for example `[Install](/deploy/install/)`. A new page
also needs a line in the sidebar in `astro.config.mjs`. Fenced `mermaid` blocks render as diagrams.

The documentation describes the **current release**. Work that is merged upstream but not yet
released belongs in the "On `main` since ..." section of the release notes and on the Delivery
Status page, not scattered through the other pages.

### Release facts

Do not type the current version, image reference, download URLs, archive sizes or digests into a
page. Write a token and the build fills it in from `src/data/release.json`:

| Token | Example value |
|---|---|
| `%%release.version%%` | `0.4.0` |
| `%%release.tag%%` | `v0.4.0` |
| `%%release.image.reference%%` | `ghcr.io/czinda/hoike:0.4.0` |
| `%%release.image.digest%%` | `sha256:...` |
| `%%release.archives.x86_64-unknown-linux-gnu.size_mb%%` | `10.5` |
| `%%release.manual.tests_all_features%%` | `462` |

Any key in `release.json` works. Tokens are replaced in prose, inline code, code blocks and link
targets, but not in front matter. The build fails on an unknown token, and `scripts/check-facts.mjs`
fails it if a page pins the current release by hand. Naming a past version in prose ("since 0.3.1")
is fine and stays literal.

## Cutting a release

When hoike publishes a new tag (archives and container image included):

1. **If the minor version changes** (for example 0.3 to 0.4), archive the outgoing docs first, while
   `release.json` still describes the old release:
   ```bash
   node scripts/archive-docs.mjs 0.3
   ```
   This freezes the current pages under `/0.3/` and adds a version picker to the header.
2. Measure the new release:
   ```bash
   node scripts/release-facts.mjs v0.4.0
   ```
   It downloads the four archives, verifies their checksums, records sizes and contents, runs the
   Linux binaries for `--version` and `--help`, reads the image digest from ghcr.io, and updates
   `release.json`, `cli-help.md` and `HOIKE_REF`. It stops if an artifact is missing or does not
   verify, so the site cannot announce a release that is not published.
3. Fill in `manual` in `release.json`: the release date and the two test counts.
4. Regenerate the runbook pages from the tag's `docs/operations.md`, then read the diff:
   ```bash
   python3 scripts/sync-runbook.py /path/to/hoike-at-the-tag v0.4.0
   ```
5. Write what a script cannot: the release notes, upgrade steps, delivery status, and any page whose
   behaviour changed.
6. `npm run build`, open a pull request.

## Build and deploy

Cloudflare Workers Builds connects this repository to the `hoike-dev` Worker:

- **Production branch:** `main`
- **Build command:** `npm run build`
- **Deploy command:** `npx wrangler deploy`
- **Hostnames:** `hoike.dev` and `www.hoike.dev`

A push to `main` installs the locked npm dependencies, builds, checks, and deploys only if every
check passes. Inspect the **Workers Builds: hoike-dev** check on GitHub or the Worker's **Builds** tab.

`npm run build` (`scripts/build-ci.sh`) does this:

1. `astro build` writes the landing page, docs, search index and sitemap to `deploy/`.
2. `cargo doc` builds the Rust API reference from the `czinda/hoike` commit in `HOIKE_REF`, in a
   separate checkout under `.build/`, and it is copied to `deploy/api/`.
3. Redirect pages are written under `deploy/doc/` for every old URL.
4. `/build-info.json` records both commit IDs and the build time.
5. Checks: required pages and asset limits (`check-site.mjs`), release facts (`check-facts.mjs`),
   and every internal link and anchor (`check-links.mjs`).

Changes in `czinda/hoike` alone do not deploy this site.

## Local work

Node.js 22+. For the full build also a C/C++ compiler and CMake; the script installs Rust 1.97
through rustup if necessary.

```bash
npm ci
npm run dev        # docs and landing page with live reload, no API reference
npm run build      # the full production build into deploy/
npm run preview    # serve deploy/ the way the Worker does
```

For a manual production deployment with authenticated Wrangler:

```bash
npm run deploy
npm run smoke -- https://hoike.dev "$(git rev-parse HEAD)"
```

The smoke check fetches real pages, an old URL's redirect page and the deployed commit ID.

## Hosting and rollback

Static assets are served directly at the edge; the site runs no code in the Worker. The Worker owns
`hoike.dev` and `www.hoike.dev` as native custom domains. To roll back content, revert the Git
commit and push to `main`, or roll back the Worker version in Cloudflare. Do not run
`wrangler pages deploy` for this site.
