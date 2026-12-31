import { expect, test } from 'vitest';

import { invalidEdge } from '../../scripts/ci/check-domain-edges';

test.each([
  ['core/Application', 'importers/gltf/index'],
  ['tilemap/TileMap', 'tilemap/physics/index'],
  ['vfx/public', 'vfx/lighting/index'],
  ['vfx/public', 'vfx/3d/ParticleSystem3D'],
  ['physics/2d/PhysicsWorld', 'physics/3d/PhysicsWorld3D'],
  ['lighting/3d/SpatialEnvironment', 'rendering/3d/Camera3D'],
])('rejects a value dependency from %s to %s', (from, to) => {
  expect(invalidEdge({ from: 'src/' + from + '.ts', to: 'src/' + to + '.ts', type: false })).toBe(true);
});

test('allows borrowed camera types but keeps importer types out of the engine', () => {
  const from = 'src/lighting/3d/SpatialEnvironment.ts';
  expect(invalidEdge({ from, to: 'src/rendering/3d/Camera3D.ts', type: true })).toBe(false);
  expect(invalidEdge({ from, to: 'src/importers/gltf/index.ts', type: true })).toBe(true);
});
