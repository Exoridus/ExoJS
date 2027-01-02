import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { findExampleCompanions } from './example-companions';
import { readSnippetSource, repoRoot } from './source-snippets';

export const chapterSources = (body: string): string[] => [
  ...new Set([...body.matchAll(/<SourceSnippet\b[^>]*\bsource="([^"]+)"/gu)].map(match => match[1])),
];

/** Include local dependencies, including TSX siblings and worker entry points.
 * This is a collection of separate lessons. Only the scene exporter owns a runnable project. */
export const collectChapterSources = (sources: readonly string[]): Map<string, string> => {
  const files = new Map<string, string>();
  const pending = new Set(sources);

  for (const file of pending) {
    if (!/^(?:examples|packages)\/[\w./-]+\.tsx?$/u.test(file) || file.split('/').includes('..')) {
      throw new Error(`Invalid chapter source: ${file}`);
    }

    const source = readSnippetSource(file);
    files.set(file, source);

    for (const dependency of findExampleCompanions(source, file)) {
      const path = dependency.startsWith('shared/') ? `examples/${dependency}` : dependency;
      pending.add(path.endsWith('.ts') && !existsSync(join(repoRoot(), path)) ? `${path}x` : path);
    }
  }

  return files;
};
