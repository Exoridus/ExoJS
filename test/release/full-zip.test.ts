import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSiteBuildManifest, SITE_BUILD_FILE } from '../../scripts/pages/site-manifest';
import { CORE_BUNDLE_FILES, scanForbiddenContent, vendorDirFor, writeSiteServer } from '../../scripts/release/full-zip';
import { LOCKSTEP_PACKAGES } from '../../scripts/release/lockstep-packages';

let tree: string;

const write = (rel: string, content: string): void => {
  const abs = join(tree, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content);
};

beforeEach(() => {
  tree = mkdtempSync(join(tmpdir(), 'exo-fullzip-'));
});

afterEach(() => rmSync(tree, { recursive: true, force: true }));

describe('vendor tree', () => {
  it('ships exactly the single-file bundles the npm tarball ships', () => {
    const files = (JSON.parse(readFileSync(resolve(import.meta.dirname!, '..', '..', 'package.json'), 'utf8')) as { files: string[] })
      .files;
    const bundles = files.filter(f => f.startsWith('dist/') && !f.endsWith('/')).map(f => f.slice('dist/'.length));

    expect([...CORE_BUNDLE_FILES].sort()).toEqual([...bundles].sort());
  });

  it('gives every lockstep package a distinct vendor directory', () => {
    const dirs = LOCKSTEP_PACKAGES.map(p => vendorDirFor(p.name));

    expect(new Set(dirs).size).toBe(LOCKSTEP_PACKAGES.length);
    expect(dirs).toContain('exojs');
    expect(dirs.every(d => !d.includes('/') && !d.startsWith('@'))).toBe(true);
  });
});

describe('scanForbiddenContent', () => {
  it('passes a clean tree (compiled ESM + TS example sources, no forbidden patterns)', () => {
    write('vendor/exojs/esm/index.js', "export * from './core/index.js';\n");
    write('vendor/exojs/esm/index.d.ts', 'export declare const x: number;\n');
    write('examples/js/sprites/basic.js', "import { Application } from '@codexo/exojs';\n");
    write('examples/src/sprites/basic.ts', "import { Application } from '@codexo/exojs';\nconst p = assets.ship;\n");
    write('examples/examples.json', '{"sprites":[]}');
    expect(scanForbiddenContent(tree)).toEqual([]);
  });

  it('flags a workspace: specifier leaking into a manifest', () => {
    write('examples/js/x.js', 'ok');
    write('vendor/exojs/esm/package.json', '{"dependencies":{"@codexo/exojs-config":"workspace:*"}}');
    const hits = scanForbiddenContent(tree);
    expect(hits.some(h => h.pattern === 'workspace: specifier')).toBe(true);
  });

  it('flags an @assets alias import', () => {
    write('examples/js/x.js', "import { textures } from '@assets';\n");
    const hits = scanForbiddenContent(tree);
    expect(hits.some(h => h.pattern === '@assets alias')).toBe(true);
  });

  it('flags an @/ alias import', () => {
    write('vendor/exojs/esm/y.js', "import { Foo } from '@/core/foo';\n");
    const hits = scanForbiddenContent(tree);
    expect(hits.some(h => h.pattern === '@/ alias import')).toBe(true);
  });

  it('requires the site asset library for example imports and keeps it outside engine runtimes', () => {
    write('examples/js/x.js', "import { ship } from '@codexo/exojs-assets/textures';\n");
    expect(scanForbiddenContent(tree)).toEqual([{ file: 'examples/js/x.js', pattern: 'unresolved asset library reference' }]);

    write('site/vendor/exojs-assets/esm/index.js', 'export {};\n');
    write('site/vendor/exojs-assets/manifest.json', '{}');
    expect(scanForbiddenContent(tree)).toEqual([]);

    write('vendor/exojs/esm/index.js', "import { assets } from '@codexo/exojs-assets';\n");
    write('examples/src/old.ts', "import { demoAssets } from '@codexo/exojs-demo-assets';\n");
    expect(scanForbiddenContent(tree)).toEqual([
      { file: 'vendor/exojs/esm/index.js', pattern: 'unresolved asset library reference' },
      { file: 'examples/src/old.ts', pattern: 'obsolete asset package reference' },
    ]);
  });

  it('flags a raw .ts runtime entrypoint shipped under vendor/', () => {
    write('vendor/exojs/esm/index.ts', 'export const raw = 1;\n');
    const hits = scanForbiddenContent(tree);
    expect(hits.some(h => h.pattern === 'raw .ts runtime entrypoint')).toBe(true);
  });

  it('allows .ts under examples/src (lesson sources are not runtime entrypoints)', () => {
    write('examples/src/a/b.ts', 'const p = assets.musicJingleSuccess;\nexport {};\n');
    expect(scanForbiddenContent(tree)).toEqual([]);
  });
});

describe('writeSiteServer', () => {
  const buildSite = (base: string): void => {
    write('index.html', '<!doctype html><title>ExoJS</title>');
    write(
      SITE_BUILD_FILE,
      JSON.stringify(
        createSiteBuildManifest(tree, {
          channel: 'stable',
          basePath: base,
          sourceSha: 'a'.repeat(40),
          packageVersion: '0.22.0',
          assetProfile: 'standard',
          createdAt: '2026-12-16T00:00:00.000Z',
          localTest: base !== '/ExoJS/',
        }),
      ),
    );
  };

  it('ships JavaScript, not the TypeScript template it is written in', () => {
    buildSite('/ExoJS/');
    writeSiteServer(tree);

    const server = readFileSync(join(tree, 'serve.mjs'), 'utf8');

    // The artifact runs on the Node of whoever unpacks the archive, with no
    // type-stripping flag - a copied template would fail there and nowhere in
    // this repository.
    expect(server).not.toMatch(/:\s*Readonly<Record</);
    expect(server).toContain('createServer');
    expect(server).toContain("'/ExoJS'");
    expect(server).not.toContain('__SITE_BASE__');
  });

  it('serves the archived publication under the public blog routes', () => {
    write('_publication/index.html', 'Blog');
    write('_publication/story/index.html', 'Story');
    write('_publication/fox.glb', 'Model');
    buildSite('/ExoJS/');
    writeSiteServer(tree);

    // Exercise the generated request handler without binding a port.
    const probe = `
      import { Server } from 'node:http';
      Server.prototype.listen = function () {
        for (const url of process.argv.slice(1)) {
          this.emit('request', { url }, {
            writeHead(code) { this.code = code },
            end(data) { console.log(this.code, String(data)) }
          });
        }
      };
      await import('./serve.mjs');
    `;
    const request = (...paths: string[]) =>
      execFileSync(process.execPath, ['--input-type=module', '--eval', probe, ...paths], { cwd: tree, encoding: 'utf8' })
        .trim()
        .split(/\r?\n/);

    expect(request('/ExoJS/blog/', '/ExoJS/blog/story/', '/ExoJS/blog/fox.glb?v=1', '/ExoJS/blog/missing')).toEqual([
      '200 Blog',
      '200 Story',
      '200 Model',
      '404 Not found: /blog/missing',
    ]);

    write('blog/index.html', 'Existing blog');
    expect(request('/ExoJS/blog/')).toEqual(['200 Existing blog']);
  });

  it('strips the trailing slash off the base path it substitutes', () => {
    buildSite('/nested/base/');
    writeSiteServer(tree);

    expect(readFileSync(join(tree, 'serve.mjs'), 'utf8')).toContain("'/nested/base'");
  });
});
