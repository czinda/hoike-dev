import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import remarkMermaid from './src/plugins/remark-mermaid.mjs';
import remarkRelease from './src/plugins/remark-release.mjs';
import starlightVersions from 'starlight-versions';
import { readFileSync } from 'node:fs';

// Archived documentation versions, oldest last. Empty until the first minor
// release after 0.3; see "Cutting a release" in README.md.
const archived = JSON.parse(readFileSync(new URL('./src/data/versions.json', import.meta.url), 'utf8'));
const { version } = JSON.parse(readFileSync(new URL('./src/data/release.json', import.meta.url), 'utf8'));

const page = (slug, label) => (label ? { slug, label } : { slug });

export default defineConfig({
  site: 'https://hoike.dev',
  outDir: './deploy',
  trailingSlash: 'always',
  // The landing page and the 404 page are not documentation pages, so an
  // archive has no copy of them; the version picker on those two pages links
  // to these addresses.
  redirects: Object.fromEntries(
    archived.flatMap((slug) => [`/${slug}/`, `/${slug}/404/`].map((from) => [from, `/${slug}/evaluate/what-is-hoike/`])),
  ),
  markdown: { remarkPlugins: [remarkRelease, remarkMermaid] },
  integrations: [
    starlight({
      title: 'hoike',
      description: 'A pre-signed OCSP responder for private PKI: the machine that signs certificate status is never the machine that serves it.',
      favicon: '/favicon.svg',
      social: [{ icon: 'github', label: 'Source on GitHub', href: 'https://github.com/czinda/hoike' }],
      plugins: archived.length
        ? [starlightVersions({ current: { label: `${version} (current)` }, versions: archived.map((slug) => ({ slug })) })]
        : [],
      customCss: ['./src/styles/hoike.css'],
      components: { SiteTitle: './src/components/SiteTitle.astro' },
      lastUpdated: false,
      pagination: true,
      head: [
        { tag: 'meta', attrs: { property: 'og:image', content: 'https://hoike.dev/og.png' } },
        { tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' } },
        { tag: 'script', attrs: { type: 'module', src: '/mermaid-init.js' } },
      ],
      sidebar: [
        {
          label: 'Evaluate',
          collapsed: true,
          items: [
            page('evaluate/what-is-hoike'),
            page('evaluate/features'),
            page('project/delivery-status', 'What is and is not built'),
            {
              label: 'How it works',
              collapsed: true,
              items: [
                page('evaluate/architecture', 'Architecture overview'),
                page('evaluate/request-path'),
                page('evaluate/response-production'),
                page('evaluate/issuance-mirror'),
                page('evaluate/ahu-format'),
                page('evaluate/dual-algorithm'),
              ],
            },
            {
              label: 'Standards and compliance',
              collapsed: true,
              items: [
                page('evaluate/rfc-support'),
                page('evaluate/client-interop'),
                page('evaluate/post-quantum'),
                page('evaluate/cms-seals'),
                page('evaluate/fips'),
                page('evaluate/niap'),
                page('evaluate/stig'),
              ],
            },
            page('evaluate/security-audit-2026-10'),
          ],
        },
        {
          label: 'Deploy',
          collapsed: true,
          items: [
            {
              label: 'Quick start',
              items: [page('deploy/install'), page('deploy/first-bundle'), page('deploy/first-responder')],
            },
            {
              label: 'Choose a mode',
              collapsed: true,
              items: [page('deploy/signer'), page('deploy/edge'), page('deploy/combined'), page('deploy/air-gap')],
            },
            page('deploy/packaging'),
            {
              label: 'Configure',
              collapsed: true,
              items: [
                page('deploy/revocation-sources'),
                page('deploy/multi-ca'),
                page('deploy/nonce-policies'),
                page('deploy/crypto-policy'),
                page('deploy/seal-trust'),
                page('deploy/tls'),
                page('deploy/gossip'),
                page('deploy/admin-api'),
                page('deploy/web-ui'),
              ],
            },
            page('deploy/hardening'),
          ],
        },
        {
          label: 'Operate',
          collapsed: true,
          items: [
            {
              label: 'Runbook',
              collapsed: true,
              items: [
                page('operate/runbook', 'Start here'),
                page('operate/runbook/outage-budget'),
                page('operate/runbook/topologies'),
                page('operate/runbook/bringing-a-ca-online'),
                page('operate/runbook/steady-state'),
                page('operate/runbook/failure-triage'),
                page('operate/runbook/backup-and-restore'),
                page('operate/runbook/upgrade'),
                page('operate/runbook/rotation'),
                page('operate/runbook/capacity'),
                page('operate/runbook/air-gap'),
                page('operate/runbook/sharp-edges'),
              ],
            },
            page('operate/monitoring'),
            page('operate/key-rotation'),
            page('operate/anti-rollback'),
            page('operate/upgrading'),
            page('operate/audit-logging'),
          ],
        },
        {
          label: 'Reference',
          collapsed: true,
          items: [
            page('reference/configuration'),
            page('reference/hoike-cli'),
            page('reference/ahu-cli'),
            page('reference/cli-help'),
            page('reference/rust-api', 'Rust API'),
          ],
        },
        {
          label: 'Project',
          collapsed: true,
          items: [
            page('project/release-notes'),
            page('project/release-artifacts'),
            page('project/delivery-status'),
            {
              label: 'Contributing',
              collapsed: true,
              items: [page('project/development-setup'), page('project/testing'), page('project/contributing')],
            },
          ],
        },
      ],
    }),
  ],
});
