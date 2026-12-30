import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import { expect, test } from 'vitest';

const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
  'size-limit': Array<{ path: string; ignore?: string[] }>;
};
const spatial = manifest['size-limit'].find(check => check.path === 'scripts/ci/spatial-size.ts');

const measure = (cwd: string, limit: number) => {
  mkdirSync(join(cwd, 'dist/esm/spatial/nested'), { recursive: true });
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ devDependencies: { '@size-limit/preset-small-lib': '*' } }));
  // Both import depths in the Spatial graph refer to the same external Core module.
  writeFileSync(join(cwd, 'dist/esm/spatial/index.js'), 'import "../animation/index.js"; export { value } from "./nested/feature.js";');
  writeFileSync(join(cwd, 'dist/esm/spatial/nested/feature.js'), 'export { value } from "../../animation/index.js";');
  // Observe the actual bytes without --save-bundle, which would relocate the import entry itself.
  writeFileSync(
    join(cwd, '.size-limit.mjs'),
    `
    import { writeFileSync } from 'node:fs';
    export default [{
      name: 'feature', path: 'dist/esm/spatial/index.js', import: '{ value }', ignore: ${JSON.stringify(spatial?.ignore)},
      gzip: true, limit: '${limit} B',
      modifyRolldownConfig(config) {
        config.plugins = [{ name: 'capture', writeBundle(_, bundles) {
          writeFileSync('measured.js', bundles['index.js'].code);
        } }];
        return config;
      }
    }];
  `,
  );

  const run = spawnSync(process.execPath, [resolve('scripts/ci/bundle-size.ts'), '--json'], { cwd, encoding: 'utf8' });
  expect(run.error).toBeUndefined();
  expect(run.stdout).toMatch(/^\[/);

  return { bytes: readFileSync(join(cwd, 'measured.js'), 'utf8'), report: JSON.parse(run.stdout), status: run.status };
};

test('size-limit measures identical bytes across checkout paths and rejects one byte of growth', () => {
  const root = mkdtempSync(join(tmpdir(), 'exo-size-'));

  try {
    const short = measure(join(root, 'a'), 1000);
    const long = measure(join(root, 'nested', 'a longer checkout with spaces', 'ExoJS'), 1000);
    expect(long).toEqual(short);
    expect(short.bytes).toContain('dist/esm/animation/index.js');
    // @size-limit/rolldown subtracts its gzipped empty import harness.
    const size = gzipSync(short.bytes, { level: 9 }).length - 34;
    expect(short.report).toEqual([{ name: 'feature', size, sizeLimit: 1000, passed: true }]);
    expect(short.status).toBe(0);
    const over = measure(join(root, 'b'), size - 1);
    expect(over.status).toBe(1);
    expect(over.report).toEqual([{ name: 'feature', size, sizeLimit: size - 1, passed: false }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
