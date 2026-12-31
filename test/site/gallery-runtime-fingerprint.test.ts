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
    'src/importers/aseprite',
    'src/vfx/particles',
    'src/skeleton',
    'packages/exojs-assets',
    'src/importers/tiled',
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
  writeFileSync(join(root, 'src/importers/tiled/index.ts'), 'export const tiled = 1;');
  writeFileSync(join(root, 'src/vfx/particles/index.ts'), 'export const particles = 1;');
  writeFileSync(join(root, 'packages/exojs-assets/package.json'), '{"version":"0.20.0"}');
  writeFileSync(join(root, 'src/skeleton/index.ts'), 'export const skeleton = 1;');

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
    expect(getGalleryRuntimeFingerprint(root)).toBe('3a77d5acea11ed95ce5bb4135bdc99816b6af99f47f46508cdef18464fd5cb9d');
  });

  it.each([
    'src/index.ts',
    'examples/example.ts',
    'examples/examples.json',
    'examples/assets/sprite.png',
    'src/importers/aseprite/binary.ts',
    'src/vfx/particles/index.ts',
    'src/importers/tiled/index.ts',
    'src/skeleton/index.ts',
    'packages/exojs-assets/package.json',
    'package.json',
  ])('invalidates captures when %s changes', file => {
    const root = fixture();
    const before = getGalleryRuntimeFingerprint(root);
    writeFileSync(join(root, file), file.endsWith('package.json') ? '{"version":"0.21.0"}' : 'changed content');
    expect(getGalleryRuntimeFingerprint(root)).not.toBe(before);
  });

  it.each(['src/rendering/3d', 'src/vfx', 'src/importers/tiled', 'packages/exojs-assets/src'])(
    'invalidates native captures when shaders in %s change',
    directory => {
      const root = fixture();
      const source = join(root, directory);
      mkdirSync(source, { recursive: true });
      const shader = join(source, 'native.wgsl');
      writeFileSync(shader, 'fn nativeValue() -> f32 { return 1.0; }');
      const before = getGalleryRuntimeFingerprint(root);
      writeFileSync(shader, 'fn nativeValue() -> f32 { return 2.0; }');
      expect(getGalleryRuntimeFingerprint(root)).not.toBe(before);
    },
  );
});
