// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { checkFreshness } from '../../scripts/dist-freshness.ts';
import { hashSourceTree, writeSourceStamp } from '../../scripts/source-hash.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'exo-source-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it('hashes Windows and POSIX directory prefixes in portable path order across source roots', () => {
  const core = join(root, 'src');
  const extension = join(root, 'packages', 'extension', 'src');
  mkdirSync(join(core, 'basis'), { recursive: true });
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(core, 'basis', 'LICENSE'), 'license');
  writeFileSync(join(core, 'basisTargets.ts'), 'target');
  writeFileSync(join(extension, 'index.ts'), 'module');

  // '/' sorts before 'T', while the Windows separator sorts after it.
  const expected = createHash('sha1')
    .update('packages/extension/src/index.ts\0module\0')
    .update('src/basis/LICENSE\0license\0')
    .update('src/basisTargets.ts\0target\0')
    .digest('hex');
  expect(hashSourceTree([core, extension])).toBe(expected);
});

it('orders single-root paths by UTF-8 bytes and preserves binary content', () => {
  const bytes = Buffer.from([0xff, 0, 0x0d, 0x0a]);
  writeFileSync(join(root, '\u{10000}'), 'last');
  writeFileSync(join(root, '\uE000'), bytes);
  const expected = createHash('sha1').update('\uE000\0').update(bytes).update('\0\u{10000}\0last\0').digest('hex');
  expect(hashSourceTree(root)).toBe(expected);
});

it('rejects a real source change even when only the line endings differ', () => {
  const source = join(root, 'src');
  const file = join(source, 'index.ts');
  mkdirSync(source);
  writeFileSync(file, 'export {};\r\n');
  writeSourceStamp(source, root);
  const units = [{ name: 'fixture', sourceDirs: [source], distDir: root, built: true }];
  expect(checkFreshness(units).stale).toEqual([]);
  writeFileSync(file, 'export {};\n');
  expect(checkFreshness(units).stale).toEqual([expect.stringContaining('changed since')]);
});
