// Release facts must come from src/data/release.json, not be typed into pages.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const release = JSON.parse(readFileSync('src/data/release.json', 'utf8'));
const ref = readFileSync('HOIKE_REF', 'utf8').trim();
assert.equal(ref, release.commit, `HOIKE_REF (${ref}) is not the ${release.tag} commit in release.json (${release.commit}). Run: node scripts/release-facts.mjs <tag>`);
for (const key of ['released', 'tests_default', 'tests_all_features']) {
  assert.ok(release.manual?.[key], `release.json: manual.${key} is not filled in`);
}

const files = (dir, ext) => readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(ext)).map((f) => join(dir, f));
const version = release.version.replaceAll('.', '\\.');
const pinned = new RegExp(`ghcr\\.io/czinda/hoike:${version}|releases/download/v${version}|hoike-v${version}-`);
const problems = [];
const archived = JSON.parse(readFileSync('src/data/versions.json', 'utf8'));
for (const file of files('src/content/docs', '.md')) {
  if (archived.some((slug) => file.startsWith(join('src/content/docs', slug) + '/'))) continue; // frozen on purpose
  if (file.endsWith('project/release-notes.md')) continue; // history is allowed to name versions
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (pinned.test(line)) problems.push(`${file}:${i + 1}: write %%release.…%% instead of the literal ${release.version}`);
  });
}
for (const file of files('deploy', '.html')) {
  if (/^deploy\/(api|doc)\//.test(file)) continue;
  if (readFileSync(file, 'utf8').includes('%%release.')) problems.push(`${file}: unresolved %%release.…%% token`);
}
assert.equal(problems.length, 0, '\n' + problems.join('\n'));
console.log(`Release facts consistent: ${release.version} at ${release.short_commit}`);
