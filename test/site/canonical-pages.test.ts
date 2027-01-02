import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { writeLocaleRedirects, writePlaygroundRedirects } from '../../scripts/pages/legacy-routes';
import { writeSitemap } from '../../site/scripts/write-site-build';
import { appInfo } from '../../site/src/lib/app-info';
import { STABLE_SITE } from '../../site/src/lib/version-notice';

describe('canonical pages', () => {
  let dir: string;

  const page = (route: string, head = '') => {
    const file = join(dir, route, 'index.html');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `<head><link rel="canonical" href="${STABLE_SITE}${route}">${head}</head>`);
  };

  it('uses the source repository for GitHub links even when the package has a project homepage', () => {
    expect(appInfo.repositoryUrl).toBe('https://github.com/Exoridus/ExoJS');
  });

  const read = (file: string) => readFileSync(join(dir, file), 'utf8');
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'canonical-pages-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('maps old example bookmarks straight to a real page in the same channel', () => {
    page('playground/examples/showcase/sample/');
    writePlaygroundRedirects(dir, '/ExoJS/next/', { 'demo/old.js': 'showcase/sample.js' });
    writeLocaleRedirects(dir, '/ExoJS/next/');
    const old = 'playground/examples/demo/old/index.html';
    expect(read(`de/${old}`)).toEqual(read(old));
    expect(read(old)).toContain('location.replace("/ExoJS/next/playground/examples/showcase/sample/"+location.search+location.hash)');
    expect(() => writePlaygroundRedirects(dir, '/ExoJS/', { 'demo/a.js': 'demo/b.js', 'demo/b.js': 'showcase/sample.js' })).toThrow();
    expect(() => writePlaygroundRedirects(dir, '/ExoJS/', { 'demo/a.js': 'demo/missing.js' })).toThrow();
  });

  it('includes only indexable self-canonical addresses in a Stable sitemap', () => {
    page('');
    page('api/scene/');
    page('tools/fixture/', '<meta name="robots" content="noindex">');
    writeLocaleRedirects(dir, '/ExoJS/');
    writeSitemap(dir);
    expect(
      read('sitemap.xml')
        .match(/<loc>[^<]+/gu)
        ?.sort(),
    ).toEqual([`<loc>${STABLE_SITE}`, `<loc>${STABLE_SITE}api/scene/`]);
  });
});
