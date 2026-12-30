// Check every internal link and #anchor in the built site.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'deploy';
const SKIP = /^(api|pagefind|_astro|doc)\//; // rustdoc, search index, bundles, legacy redirect stubs
const files = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.html')) files.push(p);
  }
})(ROOT);

const ids = new Map();
const idsOf = (file) => {
  if (!ids.has(file)) {
    const html = readFileSync(file, 'utf8');
    ids.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  }
  return ids.get(file);
};
const resolve = (path) => {
  const p = join(ROOT, decodeURIComponent(path));
  if (existsSync(p) && statSync(p).isFile()) return p;
  if (existsSync(join(p, 'index.html'))) return join(p, 'index.html');
  // Cloudflare serves /name.html at /name, and sends /name/ there.
  const bare = p.replace(/\/$/, '');
  if (existsSync(bare + '.html')) return bare + '.html';
  return null;
};

const broken = [];
let checked = 0;
for (const file of files) {
  const rel = file.slice(ROOT.length + 1);
  if (SKIP.test(rel)) continue;
  const html = readFileSync(file, 'utf8');
  const base = new URL('/' + rel.replace(/index\.html$/, ''), 'https://hoike.dev');
  // Links, and the version picker's options, which navigate to their value.
  for (const [, href] of html.matchAll(/<(?:a\s[^>]*?href|option\s[^>]*?value)="((?<=href=")[^"]+|\/[^"]*)"/g)) {
    const link = href.replace(/&amp;/g, '&');
    if (/^(https?:|mailto:|data:)/.test(link)) continue;
    const url = new URL(link, base);
    if (url.origin !== base.origin) continue;
    checked++;
    const target = resolve(url.pathname);
    if (!target) { broken.push(`${rel}: ${link} (no such page)`); continue; }
    if (url.hash.length > 1 && !target.startsWith(join(ROOT, 'api'))) {
      const id = decodeURIComponent(url.hash.slice(1));
      if (!idsOf(target).has(id)) broken.push(`${rel}: ${link} (no such anchor)`);
    }
  }
}
if (broken.length) {
  console.error(broken.join('\n'));
  console.error(`\n${broken.length} broken internal link(s).`);
  process.exit(1);
}
console.log(`Link check passed: ${checked} internal links in ${files.length} pages.`);
