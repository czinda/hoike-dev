// Write a redirect page at every pre-overhaul /doc/... URL so old links,
// bookmarks and search results still land on the right page.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const { pages, runbook_anchors: runbook } = JSON.parse(readFileSync('src/data/legacy-urls.json', 'utf8'));
const stub = (target, anchors) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>This page has moved</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="https://hoike.dev${target}">
<meta http-equiv="refresh" content="0; url=${target}">
<script>
  var anchors = ${JSON.stringify(anchors ?? {})};
  var hash = location.hash.slice(1);
  location.replace(anchors[hash] || ${JSON.stringify(target)} + (hash ? '#' + hash : ''));
</script>
<p>This page has moved to <a href="${target}">${target}</a>.</p>
</html>
`;
const write = (path, html) => {
  const file = join('deploy/doc', path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
};

let count = 0;
for (const [source, slug] of Object.entries(pages)) {
  write(source.replace(/\.md$/, '.html'), stub(`/${slug}/`));
  count++;
}
const runbookAnchors = Object.fromEntries(
  Object.entries(runbook).map(([old, [slug, anchor]]) => [old, `/${slug}/${anchor ? '#' + anchor : ''}`]));
write('operator/operations.html', stub('/operate/runbook/', runbookAnchors));
write('index.html', stub('/evaluate/what-is-hoike/'));
console.log(`Wrote ${count + 2} legacy redirects under deploy/doc/`);
