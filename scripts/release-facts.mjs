#!/usr/bin/env node
// Measure a published hoike release and write the facts the site prints.
//
//   node scripts/release-facts.mjs v0.3.2
//
// Downloads the four release archives, verifies each against its .sha256,
// records sizes and contents, runs the Linux binaries for --version and the
// CLI help, reads the container image digest from ghcr.io, and writes
// src/data/release.json and the generated reference/cli-help.md page. It also sets HOIKE_REF to
// the commit the tag points at. Facts a script cannot measure (release date,
// test counts) live under "manual" in release.json and are carried over.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tag = process.argv[2];
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '')) {
  console.error('usage: node scripts/release-facts.mjs vX.Y.Z');
  process.exit(2);
}
const version = tag.slice(1);
const REPO = 'czinda/hoike';
const TARGETS = ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu', 'x86_64-unknown-linux-musl', 'aarch64-apple-darwin'];
const OUT = 'src/data/release.json';
const HELP_OUT = 'src/content/docs/reference/cli-help.md';
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...opts });
const curl = (args) => sh('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '3', ...args]);
const mb = (bytes) => (bytes / 1e6).toFixed(1);
const have = (cmd) => { try { sh('sh', ['-c', `command -v ${cmd}`]); return true; } catch { return false; } };

// The tag's commit (peeled if the tag is annotated).
const refs = sh('git', ['ls-remote', '--tags', `https://github.com/${REPO}`, tag, `${tag}^{}`]).trim().split('\n');
const commit = (refs.find((l) => l.endsWith('^{}')) ?? refs[0] ?? '').split('\t')[0];
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Tag ${tag} not found on ${REPO}`);

const work = mkdtempSync(join(tmpdir(), 'hoike-release-'));
const archives = {};
let help = null;
let glibcFloor = null;
try {
  for (const target of TARGETS) {
    const file = `hoike-${tag}-${target}.tar.gz`;
    const url = `https://github.com/${REPO}/releases/download/${tag}/${file}`;
    const path = join(work, file);
    curl(['-o', path, url]);
    const expected = curl([`${url}.sha256`]).trim().split(/\s+/)[0];
    const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex');
    if (sha256 !== expected) throw new Error(`${file}: checksum mismatch (${sha256} != ${expected})`);
    const dir = join(work, target);
    mkdirSync(dir);
    sh('tar', ['-xzf', path, '-C', dir]);
    const contents = readdirSync(dir, { recursive: true }).filter((f) => statSync(join(dir, f)).isFile()).sort();
    const size = (name) => statSync(join(dir, name)).size;
    const entry = {
      file, url, sha256,
      size_bytes: statSync(path).size, size_mb: mb(statSync(path).size),
      hoike_mb: mb(size('hoike')), ahu_mb: mb(size('ahu')),
      contents,
    };
    if (target.includes('linux') && target.startsWith(process.arch === 'x64' ? 'x86_64' : 'aarch64') && process.platform === 'linux') {
      for (const bin of ['hoike', 'ahu']) {
        const reported = sh(join(dir, bin), ['--version']).trim();
        if (reported !== `${bin} ${version}`) throw new Error(`${file}: ${bin} --version says "${reported}"`);
      }
      entry.version_checked = true;
      if (target.endsWith('gnu')) {
        help = collectHelp(dir);
        if (have('objdump')) glibcFloor = floorOf(dir);
      }
    }
    archives[target] = entry;
    console.log(`${file}: ${entry.size_mb} MB, checksum ok${entry.version_checked ? ', --version ok' : ''}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

function floorOf(dir) {
  const versions = ['hoike', 'ahu'].flatMap((bin) =>
    sh('objdump', ['-T', join(dir, bin)]).split('\n')
      // Undefined, strongly bound symbols only: a weak reference does not stop the binary starting.
      .filter((line) => line.includes('*UND*') && !/^\S+\s+w\s/.test(line))
      .flatMap((line) => [...line.matchAll(/GLIBC_(\d+)\.(\d+)/g)].map((m) => [Number(m[1]), Number(m[2])])));
  versions.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return versions.length ? versions.at(-1).join('.') : null;
}

// `--help` for each binary and every subcommand, recursively.
function collectHelp(dir) {
  const pages = [];
  const visit = (bin, path) => {
    const text = sh(join(dir, bin), [...path, '--help']).trimEnd();
    pages.push({ command: [bin, ...path].join(' '), help: text });
    const block = text.match(/\nCommands:\n([\s\S]*?)(\n\n|$)/);
    if (!block) return;
    for (const line of block[1].split('\n')) {
      const name = line.match(/^ {2}([a-z][a-z0-9-]*)\b/)?.[1];
      if (name && name !== 'help') visit(bin, [...path, name]);
    }
  };
  visit('hoike', []);
  visit('ahu', []);
  return pages;
}

// Container image: which tags share the release's digest.
const token = JSON.parse(curl([`https://ghcr.io/token?scope=repository:${REPO}:pull`])).token;
const accept = ['application/vnd.oci.image.index.v1+json', 'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json', 'application/vnd.docker.distribution.manifest.v2+json'].join(',');
const digestOf = (t) => {
  try {
    const headers = curl(['--head', '-H', `Authorization: Bearer ${token}`, '-H', `Accept: ${accept}`, `https://ghcr.io/v2/${REPO}/manifests/${t}`]);
    return headers.match(/docker-content-digest:\s*(\S+)/i)?.[1] ?? null;
  } catch { return null; }
};
const digest = digestOf(version);
if (!digest) throw new Error(`ghcr.io/${REPO}:${version} is not published`);
const minor = version.split('.').slice(0, 2).join('.');
const shaTag = `sha-${commit.slice(0, 7)}`;
const image = {
  repository: `ghcr.io/${REPO}`,
  reference: `ghcr.io/${REPO}:${version}`,
  digest,
  tags: [version, minor, 'latest', shaTag].filter((t) => digestOf(t) === digest),
  sha_tag: shaTag,
};
console.log(`${image.reference}: ${digest} (${image.tags.join(', ')})`);

const previous = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
const release = {
  version, tag, minor, commit, short_commit: commit.slice(0, 7),
  release_url: `https://github.com/${REPO}/releases/tag/${tag}`,
  download_base: `https://github.com/${REPO}/releases/download/${tag}`,
  glibc_floor: glibcFloor ?? previous.glibc_floor ?? null,
  archives, image,
  measured_at: new Date().toISOString().slice(0, 10),
  manual: previous.manual ?? { released: null, tests_default: null, tests_all_features: null },
};
writeFileSync(OUT, JSON.stringify(release, null, 2) + '\n');
if (help) {
  const fence = '`'.repeat(3);
  const body = help.map(({ command, help: text }) => `## ${command}\n\n${fence}text\n${text}\n${fence}\n`).join('\n');
  writeFileSync(HELP_OUT, `---
title: Command-line help
description: The --help output of every hoike and ahu command, captured from the released binaries.
---

This page is generated. It is the \`--help\` output of the **${version}** release binaries
(\`x86_64-unknown-linux-gnu\`), captured by \`scripts/release-facts.mjs\`, so it cannot drift
from what the release accepts. For explanation and examples see the
[hoike CLI](/reference/hoike-cli/) and [ahu CLI](/reference/ahu-cli/) pages.

${body}`);
}
writeFileSync('HOIKE_REF', commit + '\n');
console.log(`Wrote ${OUT}${help ? ` and ${HELP_OUT}` : ''}; HOIKE_REF = ${commit}`);
if (previous.version && previous.version !== version) {
  console.log('\nNew release: update "manual" in release.json (release date, test counts) and write the release notes.');
}
