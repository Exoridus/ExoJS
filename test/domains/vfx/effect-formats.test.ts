// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { generateAssetModule } from '@codexo/exojs-build';
import { describe, expect, test } from 'vitest';

import { spatialVisualEffectImport, visualEffectImport } from '../../../src/vfx/formats/index';

const fixture = () => ({
  format: 'exojs.vfx',
  version: 1,
  id: 'campfire',
  parameters: {
    intensity: { type: 'number', default: 1, min: 0, max: 4 },
    color: { type: 'color', default: '#FF9900' },
    sparks: { type: 'boolean', default: true },
  },
  timeline: [
    {
      id: 'fire',
      at: 0,
      duration: 1,
      layer: { type: 'particles', capacity: 64, lifetime: [0.2, 0.6], modules: [{ type: 'force', x: 0, y: -50 }] },
      bindings: [
        { parameter: 'intensity', property: 'rate', scale: 50 },
        { parameter: 'color', property: 'tint' },
        { parameter: 'sparks', property: 'enabled' },
      ],
    },
  ],
  resources: {},
  loop: false,
});

describe('native VFX build formats', () => {
  test('generates content-derived parameter types with the existing asset type generator', () => {
    const content = JSON.stringify(fixture());
    const result = generateAssetModule({
      files: ['effects/campfire.vfx.json'],
      formats: [visualEffectImport],
      rootLabel: 'assets',
      fileSystem: { read: () => content, exists: () => true },
    });
    expect(result.problems).toEqual([]);
    expect(result.code).toContain('NumberEffectParameter');
    expect(result.code).toContain('BooleanEffectParameter');
    expect(result.code).toContain('ColorEffectParameter');
    expect(result.code).toContain('VisualEffect<');
    expect(result.code).toContain('intensity:');
    expect(result.code).toContain('type: VisualEffect');
    expect(result.code).not.toContain('unknown');
  });

  test('the checked-in typed fixture is generated from the three actual authored assets', () => {
    const root = new URL('../../../', import.meta.url);
    const result = generateAssetModule({
      files: ['vfx/campfire.vfx.json', 'vfx/explosion.vfx.json', 'vfx/shockwave.vfx.json'],
      formats: [visualEffectImport],
      rootLabel: 'examples/assets',
      fileSystem: {
        read: path => readFileSync(fileURLToPath(new URL(`examples/assets/${path}`, root)), 'utf8'),
        exists: () => true,
      },
    });
    expect(result.problems).toEqual([]);
    expect(result.code).toBe(readFileSync(new URL('./fixtures/effects.generated.ts', import.meta.url), 'utf8'));
  });
});

test('generates explicit spatial descriptors with typed parameters and the same .vfx.json suffix', () => {
  const content = JSON.stringify({
    format: 'exojs.vfx',
    version: 3,
    dimension: '3d',
    id: 'sparks',
    parameters: { power: { type: 'number', default: 1 } },
    timeline: [{ id: 'particles', at: 0, duration: 1, layer: { type: 'particles3d', capacity: 64, burst: 8 } }],
  });
  const result = generateAssetModule({
    files: ['effects/sparks.vfx.json'],
    formats: [spatialVisualEffectImport],
    rootLabel: 'assets',
    fileSystem: { read: () => content, exists: () => true },
  });
  expect(result.problems).toEqual([]);
  expect(result.code).toContain('VisualEffect3D<');
  expect(result.code).toContain('type: VisualEffect3D');
  expect(result.code).toContain('NumberEffectParameter');
  expect(result.code).not.toContain('unknown');
  const invalid = generateAssetModule({
    files: ['effects/sparks.vfx.json'],
    formats: [visualEffectImport],
    rootLabel: 'assets',
    fileSystem: { read: () => content, exists: () => true },
  });
  expect(invalid.problems).toHaveLength(1);
});
