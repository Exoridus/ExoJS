import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { englishCompatibilityHref } from '../../site/src/lib/site-locales.ts';
import { isSafeBasePath } from './site-channel.ts';

const escape = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** A static compatibility page, never a second authored locale or server rewrite. */
export const localeAliasHtml = (destination: string, defaultAnchor = ''): string => {
  if (!isSafeBasePath(destination) || (defaultAnchor && !/^#[\w-]+$/.test(defaultAnchor))) {
    throw new Error('Unsafe locale alias destination');
  }

  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex"><link rel="canonical" href="${escape(destination)}"><title>ExoJS</title>` +
    `<script>location.replace(${JSON.stringify(destination)}+location.search+(location.hash||${JSON.stringify(defaultAnchor)}))</script>` +
    `<noscript><meta http-equiv="refresh" content="0;url=${escape(destination + defaultAnchor)}"></noscript></head>` +
    `<body><p>German translation is not available yet. <a href="${escape(destination + defaultAnchor)}">Open the English page</a>.</p></body></html>`
  );
};

/** Derive every legacy German path from the completed English HTML tree. Missing routes remain 404s. */
export const generateEnglishCompatibilityAliases = (root: string, base: string): number => {
  if (!isSafeBasePath(base) || existsSync(join(root, 'de'))) {
    throw new Error('Expected an English-only build and a canonical base before generating aliases');
  }

  const english = resolve(root, 'en');
  let count = 0;

  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = join(directory, entry.name);

      if (entry.isDirectory()) {
        visit(file);
      } else if (entry.isFile() && entry.name === 'index.html') {
        const suffix = relative(english, file).split('\\').join('/').slice(0, -'index.html'.length);
        const path = `${base}de/${suffix}`;
        let destination = englishCompatibilityHref(base, path);
        let anchor = '';

        if (suffix === 'benchmarks/physics/') {
          destination = `${base}en/benchmarks/`;
          anchor = '#physics';
        } else if (suffix === 'playground/tools/') {
          destination = `${base}en/playground/`;
        }

        const target = join(root, 'de', suffix, 'index.html');
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, localeAliasHtml(destination, anchor), { flag: 'wx' });
        count++;
      } else if (!entry.isFile()) {
        throw new Error('Unsafe entry in English site tree');
      }
    }
  };

  visit(english);

  return count;
};
