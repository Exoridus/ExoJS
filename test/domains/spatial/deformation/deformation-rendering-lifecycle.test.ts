import { expect, test } from 'vitest';

import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import { MorphTargets3D } from '#rendering/3d/deformation/MorphTargets3D';
import { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { Material3D } from '#rendering/3d/Material3D';
import { createSpatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import { SpatialShader } from '#rendering/3d/SpatialShader';

test('shader replacement and teardown release leases even when resource observers throw', () => {
  const geometry = createQuad3D();
  const source = new Material3D();
  const targets = new MorphTargets3D(geometry.vertexCount, [{ position: new Float32Array(geometry.vertexCount * 3) }]);
  const weights = new MorphWeights3D(1);
  const mesh = new DeformedMesh3D(geometry, source, { morph: { targets, weights } });
  const proxy = mesh.renderMaterial;
  const previous = proxy.shader!;
  const replacement = new SpatialShader(createSpatialShaderSources());
  previous.onDestroy.add(() => {
    throw new Error('previous shader observer');
  });
  source.shader = replacement;

  expect(() => mesh.renderMaterial).toThrow('previous shader observer');
  expect(previous.destroyed).toBe(true);
  expect(mesh.renderMaterial).toBe(proxy);
  const current = proxy.shader!;
  const pose = proxy.textureBindings!.textures[11]!;
  const shared = proxy.textureBindings!.textures[10]!;
  expect(current).not.toBe(previous);
  expect(current.destroyed).toBe(false);
  current.onDestroy.add(() => {
    throw new Error('current shader observer');
  });
  shared.addDestroyListener(() => {
    throw new Error('shared morph observer');
  });

  expect(() => mesh.destroy()).toThrow('current shader observer');
  expect(current.destroyed).toBe(true);
  expect(pose.destroyed).toBe(true);
  expect(shared.destroyed).toBe(true);
  expect(() => mesh.destroy()).not.toThrow();
  expect(source.destroyed).toBe(false);
  expect(replacement.destroyed).toBe(false);
  const next = new DeformedMesh3D(geometry, source, { morph: { targets, weights } });
  expect(next.renderMaterial.shader!.destroyed).toBe(false);
  expect(next.renderMaterial.textureBindings!.textures[10]!.destroyed).toBe(false);
  next.destroy();
  source.destroy();
  replacement.destroy();
  targets.destroy();
  weights.destroy();
  geometry.destroy();
});
