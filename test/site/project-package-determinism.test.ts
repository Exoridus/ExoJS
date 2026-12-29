// @vitest-environment node
import { gunzipSync, gzipSync } from 'node:zlib';

import { expect, it } from 'vitest';

import { deterministicProjectPackage } from '../../site/scripts/sync-project-packages';
import { createTar } from '../support/archive-fixtures';

it('stabilizes workspace dependency order without changing export conditions or other tar entries', () => {
  const pack = (devDependencies: Record<string, string>) =>
    createTar([
      {
        name: 'package/package.json',
        data: JSON.stringify({ exports: { types: './index.d.ts', default: './index.js' }, devDependencies }, null, 2),
      },
      { name: 'package/index.js', data: 'export const value = 42;' },
    ]);
  const sorted = pack({ a: '1', b: '2' });
  const result = deterministicProjectPackage(gzipSync(pack({ b: '2', a: '1' })));

  expect(gunzipSync(result)).toEqual(sorted);
  expect(result).toEqual(deterministicProjectPackage(gzipSync(sorted)));
  expect(() => deterministicProjectPackage(gzipSync(createTar([])))).toThrow('one package manifest');
});
