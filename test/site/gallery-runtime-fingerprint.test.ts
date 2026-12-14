// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { getGalleryRuntimeFingerprint } from '../../site/scripts/gallery-runtime-fingerprint';

const roots: string[] = [];

const fixture = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'exo-gallery-fingerprint-'));
  roots.push(root);

  const directories = [
    'src',
    'examples/shared',
    'examples/assets',
    'packages/exojs-aseprite/src',
    'packages/exojs-particles/src',
    'packages/exojs-skeleton/src',
    'site/src',
  ];

  for (const directory of directories) {
    mkdirSync(join(root, directory), { recursive: true });
  }

  writeFileSync(join(root, 'package.json'), '{"version":"0.20.0"}');
  writeFileSync(join(root, 'src/index.ts'), 'export const engine = 1;');
  writeFileSync(join(root, 'examples/example.ts'), 'export const scene = 1;');
  writeFileSync(join(root, 'examples/examples.json'), '{}');
  writeFileSync(join(root, 'examples/assets/sprite.png'), 'image-bytes');
  writeFileSync(join(root, 'packages/exojs-particles/package.json'), '{"version":"0.20.0"}');
  writeFileSync(join(root, 'packages/exojs-particles/src/index.ts'), 'export const particles = 1;');
  writeFileSync(join(root, 'packages/exojs-skeleton/package.json'), '{"version":"0.20.0"}');
  writeFileSync(join(root, 'packages/exojs-skeleton/src/index.ts'), 'export const skeleton = 1;');

  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true });
  }
});

describe('gallery runtime fingerprint', () => {
  it('ignores UI changes and generated example output without invalidating real captures', () => {
    const root = fixture();
    const before = getGalleryRuntimeFingerprint(root);
    writeFileSync(join(root, 'site/src/gallery.tsx'), 'new UI');
    writeFileSync(join(root, 'examples/example.js'), 'generated JavaScript');
    writeFileSync(join(root, 'examples/shared/runtime.d.ts'), 'generated declarations');
    expect(getGalleryRuntimeFingerprint(root)).toBe(before);
    expect(before).toMatch(/^[a-f\d]{64}$/);
  });

  it('hashes files in repository path order on every platform', () => {
    const root = fixture();

    // A native Windows separator sorts after capitals, so "a\\x.ts" would follow "aB.ts".
    mkdirSync(join(root, 'src/a'));
    writeFileSync(join(root, 'src/a/x.ts'), 'export const x = 1;');
    writeFileSync(join(root, 'src/aB.ts'), 'export const b = 1;');
    expect(getGalleryRuntimeFingerprint(root)).toBe('06091ab042cc5f70ed0af05b3fe0cff73b1505d3846f4473b8a2264e55e7d1f1');
  });

  it.each([
    'src/index.ts',
    'examples/example.ts',
    'examples/examples.json',
    'examples/assets/sprite.png',
    'packages/exojs-aseprite/src/binary.ts',
    'packages/exojs-particles/src/index.ts',
    'packages/exojs-particles/package.json',
    'packages/exojs-skeleton/src/index.ts',
    'packages/exojs-skeleton/package.json',
    'package.json',
  ])('invalidates captures when %s changes', file => {
    const root = fixture();
    const before = getGalleryRuntimeFingerprint(root);
    writeFileSync(join(root, file), file.endsWith('package.json') ? '{"version":"0.21.0"}' : 'changed content');
    expect(getGalleryRuntimeFingerprint(root)).not.toBe(before);
  });

  it.each([
    ['exojs-spatial', 'src/index.ts'],
    ['exojs-spatial', 'src/native.wgsl'],
    ['exojs-spatial', 'package.json'],
    ['exojs-vfx', 'src/index.ts'],
    ['exojs-vfx', 'src/native.wgsl'],
    ['exojs-vfx', 'package.json'],
  ])('invalidates native captures when %s/%s changes', (packageName, file) => {
    const root = fixture();
    const packageRoot = join(root, 'packages', packageName);
    mkdirSync(join(packageRoot, 'src'), { recursive: true });
    writeFileSync(join(packageRoot, 'src/index.ts'), 'export const native = 1;');
    writeFileSync(join(packageRoot, 'src/native.wgsl'), 'fn nativeValue() -> f32 { return 1.0; }');
    writeFileSync(join(packageRoot, 'package.json'), '{"version":"0.20.0","exports":{".":"./dist/index.js"}}');
    const before = getGalleryRuntimeFingerprint(root);

    writeFileSync(
      join(packageRoot, file),
      file === 'package.json' ? '{"version":"0.20.0","exports":{".":"./dist/native.js"}}' : 'changed native content',
    );
    expect(getGalleryRuntimeFingerprint(root)).not.toBe(before);
  });
});
