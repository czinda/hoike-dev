#!/usr/bin/env node
// Freeze the current documentation as an archived version before the docs move
// on to the next minor release.
//
//   node scripts/archive-docs.mjs 0.3
//
// Copies every page to src/content/docs/<slug>/ (served at /<slug>/...), with a
// version picker in the header. Run it while release.json still describes the
// release being archived: the %%release.…%% tokens are replaced with that
// release's values so the archive stops tracking later releases.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fillRelease } from '../src/plugins/remark-release.mjs';

const slug = process.argv[2];
if (!/^\d+\.\d+$/.test(slug ?? '')) {
  console.error('usage: node scripts/archive-docs.mjs <major.minor>');
  process.exit(2);
}
const LIST = 'src/data/versions.json';
const versions = JSON.parse(readFileSync(LIST, 'utf8'));
const dir = join('src/content/docs', slug);
if (versions.includes(slug) || existsSync(dir)) throw new Error(`Version ${slug} is already archived`);

// Newest archive first; the versioning plugin copies the pages during a build.
writeFileSync(LIST, JSON.stringify([slug, ...versions]) + '\n');
execFileSync('npx', ['astro', 'build'], { stdio: 'inherit' });

const fix = (file) => {
  const before = readFileSync(file, 'utf8');
  // The API reference is not versioned, and archived pages must not follow later releases.
  const after = fillRelease(before).replaceAll(`/${slug}/api/`, '/api/');
  if (after !== before) writeFileSync(file, after);
};
let pages = 0;
for (const file of readdirSync(dir, { recursive: true })) {
  if (/\.mdx?$/.test(file)) { fix(join(dir, file)); pages++; }
}
fix(join('src/content/versions', `${slug}.json`));
console.log(`Archived ${pages} pages as version ${slug}. Review, then commit src/content/docs/${slug}/, src/content/versions/ and ${LIST}.`);
