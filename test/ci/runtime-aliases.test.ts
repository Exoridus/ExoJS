// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildSync } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';

import { runtimeAliases, runtimeEntries, runtimeImportMap } from '../../scripts/lib/runtime-entries.ts';
import { qualificationAliases } from '../../scripts/qualification/runtime-aliases.ts';

const roots: string[] = [];

const snapshot = (entries: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'exo-frozen-'));
  roots.push(root);
  const exports = Object.fromEntries(
    Object.entries(entries).map(([name, source], index) => {
      const file = `frozen-${index}.js`;
      writeFileSync(join(root, file), source);

      return [name, { import: `./${file}` }];
    }),
  );
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@codexo/exojs', exports }));

  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('qualification checkout isolation', () => {
  it('mounts every browser entry at its exported ESM file and skips type-only entries', () => {
    const imports = runtimeImportMap('/runtime');

    for (const entry of runtimeEntries) {
      if (entry.import) {
        expect(imports[entry.name]?.replace('/runtime/', './dist/esm/')).toBe(entry.import);
      } else {
        expect(imports).not.toHaveProperty(entry.name);
      }
    }

    expect(imports['@codexo/exojs/animation']).toBe('/runtime/animation/index.js');
    expect(imports['@codexo/exojs/spine']).toBe('/runtime/importers/spine/index.js');
  });

  it('uses the frozen manifest without adding current entries to it', () => {
    const root = snapshot({ '.': '', './rendering': '', './platform': '' });
    const aliases = runtimeAliases(root);
    expect(aliases).toEqual({
      '@codexo/exojs': join(root, 'frozen-0.js'),
      '@codexo/exojs/rendering': join(root, 'frozen-1.js'),
      '@codexo/exojs/platform': join(root, 'frozen-2.js'),
    });
    expect(qualificationAliases(root)).toEqual(aliases);
  });

  it.each([true, false])('keeps older visibility capability intact (GPU %s)', gpu => {
    const root = snapshot({
      '.': 'export const Sprite="old-rendering"',
      './audio-fx': 'export const BeatDetector="old-audio"',
      './spatial': 'export const Vector3="old-math", SpatialEnvironment="old-env"',
      './spatial/lighting': 'export const ScreenSpaceLighting="old-screen"',
      './spatial/clustered-lights': 'export const enableClusteredLights="old-clusters"',
      ...(gpu ? { './spatial/gpu': 'export const gpuSpatialVisibility="old-gpu"' } : {}),
    });
    const output = buildSync({
      absWorkingDir: root,
      bundle: true,
      write: false,
      format: 'esm',
      alias: qualificationAliases(root),
      stdin: {
        resolveDir: root,
        contents: `
        export { Sprite } from '@codexo/exojs/rendering';
        export { Vector3 } from '@codexo/exojs/math';
        export { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
        export { BeatDetector } from '@codexo/exojs/audio/music';
        export { ScreenSpaceLighting, enableClusteredLights, gpuSpatialVisibility } from '@codexo/exojs/rendering/3d';
      `,
      },
    }).outputFiles[0]!.text;

    for (const entry of ['old-rendering', 'old-math', 'old-env', 'old-screen', 'old-clusters', 'old-audio']) {
      expect(output).toContain(entry);
    }

    expect(output.includes('old-gpu')).toBe(gpu);
  });
});
