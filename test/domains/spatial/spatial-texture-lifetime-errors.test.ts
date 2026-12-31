import { Texture } from '@codexo/exojs/rendering';
import { expect, test } from 'vitest';

import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';

test('a throwing texture owner cannot strand another warm spatial owner on a destroyed sampler', () => {
  const image = new Texture(document.createElement('canvas'));
  const firstMaterial = new Material3D({ texture: image });
  const secondMaterial = new Material3D({ texture: image });
  const geometry = createBox3D();
  const root = new Node3D().addChild(new Mesh3D(geometry, firstMaterial), new Mesh3D(geometry, secondMaterial));
  const prepared = SpatialPreparation.acquire(root);

  try {
    prepared.prepare();
    expect(prepared.meshes).toHaveLength(2);
    firstMaterial.onChanged.add(() => {
      throw new Error('texture observer failed');
    });
    expect(() => image.destroy()).toThrow('texture observer failed');
    expect(image.destroyed).toBe(true);
    prepared.prepare();
    expect(prepared.meshes).toHaveLength(0);
    expect(prepared.layers).toHaveLength(0);
  } finally {
    prepared.release();
    root.destroy();
    firstMaterial.destroy();
    secondMaterial.destroy();
    geometry.destroy();
    image.destroy();
  }
});
