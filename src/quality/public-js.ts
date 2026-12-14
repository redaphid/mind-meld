import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every module under public/js, as the URL public/sw.js would have to list in
 * SHELL. Vendored code is not ours, and a *.test.js beside its module is never
 * served. Shared by the freshness test and scripts/quality/sw-shell-digest.ts,
 * so the check and the re-recorder cannot disagree about what must be listed.
 */
export const publicJsUrls = (root: string): string[] => {
  const walk = (dir: string): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
      if (entry.name === 'vendor') return [];
      const child = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return walk(child);
      return entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') ? [child] : [];
    });
  return walk('public/js')
    .map((repoPath) => repoPath.replace(/^public/, ''))
    .sort();
};
