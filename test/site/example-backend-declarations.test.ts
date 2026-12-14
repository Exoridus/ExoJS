// @vitest-environment node
import fs from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import examples from '../../examples/examples.json';
import { detectRuntimeSupport, getAvailabilityForBackend } from '../../site/src/lib/runtime-support';
import type { ExampleBackend } from '../../site/src/lib/types';

vi.mock('@codexo/exojs', () => ({
  Capabilities: {
    ready: Promise.resolve({
      webgpuAdapter: null,
      webgl2: true,
      pointer: true,
      keyboard: true,
      gamepad: false,
      touch: false,
      audio: true,
      fullscreen: true,
      vibration: false,
      offscreenCanvas: true,
      webWorkers: true,
    }),
  },
}));

interface CatalogEntry {
  readonly slug: string;
  readonly path: string;
  readonly backend: string;
  readonly capabilities?: readonly string[];
}

const forcesWebGpu = (entry: CatalogEntry): boolean => {
  const source = fs.readFileSync(`examples/${entry.path.replace(/\.js$/, '.ts')}`, 'utf8');

  return /backend:\s*\{\s*type:\s*['"]webgpu['"]/.test(source);
};

describe('example backend declarations', () => {
  // The playground gate and the smoke runner skip an example only when the catalog declares WebGPU.
  it('declares the webgpu capability and backend for every example that pins the WebGPU backend', () => {
    const entries = Object.values(examples as Record<string, CatalogEntry[]>).flat();
    const undeclared = entries
      .filter(forcesWebGpu)
      .filter(entry => !['webgpu', 'advanced'].includes(entry.backend) || !(entry.capabilities ?? []).includes('webgpu'))
      .map(entry => entry.slug);

    expect(undeclared).toEqual([]);
  });

  it('keeps native spatial examples available when only WebGL2 is present', async () => {
    await detectRuntimeSupport();

    for (const entry of examples.spatial) {
      expect({ slug: entry.slug, ...getAvailabilityForBackend(entry.backend as ExampleBackend) }).toEqual({
        slug: entry.slug,
        available: true,
        reason: null,
      });
    }
  });
});
