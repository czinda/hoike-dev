// Replace %%release.<path>%% tokens in prose, inline code and code blocks with
// values from src/data/release.json, so a release sync edits one file.
import { readFileSync } from 'node:fs';

const release = JSON.parse(readFileSync(new URL('../data/release.json', import.meta.url), 'utf8'));
const TOKEN = /%%release\.([A-Za-z0-9_.-]+)%%/g;

export function releaseValue(path) {
  const value = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), release);
  if (value == null || typeof value === 'object') throw new Error(`Unknown release fact: release.${path}`);
  return String(value);
}

export const fillRelease = (text) => text.replace(TOKEN, (_, path) => releaseValue(path));

export default function remarkRelease() {
  return (tree) => {
    const walk = (node) => {
      if (typeof node.value === 'string' && ['text', 'inlineCode', 'code', 'html'].includes(node.type)) {
        node.value = fillRelease(node.value);
      }
      if (typeof node.url === 'string') node.url = fillRelease(node.url);
      (node.children || []).forEach(walk);
    };
    walk(tree);
  };
}
