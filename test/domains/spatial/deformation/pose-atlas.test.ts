import { DataTexture } from '@codexo/exojs/rendering';
import { expect, test } from 'vitest';

import { DeformedMesh3D } from '#rendering/3d/deformation/DeformedMesh3D';
import { MorphTargets3D } from '#rendering/3d/deformation/MorphTargets3D';
import { MorphWeights3D } from '#rendering/3d/deformation/MorphWeights3D';
import { PoseAtlas3D } from '#rendering/3d/deformation/PoseAtlas3D';
import { SkinWeights3D } from '#rendering/3d/deformation/SkinWeights3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { SkeletonDefinition3D } from '#skeleton/3d/SkeletonDefinition3D';
import { SkeletonPose3D } from '#skeleton/3d/SkeletonPose3D';

const fixture = () => {
  const root = new Node3D();
  const geometry = createQuad3D(1, 1);
  const material = new Material3D();
  const definition = new SkeletonDefinition3D({ joints: [0], inverseBindMatrices: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -2, 0, 0, 1] });
  const skin = new SkinWeights3D({
    jointCount: 1,
    influences: 4,
    joints: new Uint16Array(16),
    weights: Array.from({ length: 16 }, (_, i) => Number(i % 4 === 0)),
  });
  const targets = new MorphTargets3D(4, [{ position: new Float32Array(12).fill(0.5) }]);
  const resources: Array<{ destroy(): void }> = [];

  const create = (x: number, weight = 0) => {
    const joint = new Node3D().setPosition(x, 0, 0);
    const pose = new SkeletonPose3D(definition, [joint]);
    const weights = new MorphWeights3D(1);
    weights.set(0, weight);
    const mesh = new DeformedMesh3D(geometry, material, { skin: { pose, weights: skin }, morph: { targets, weights } });
    root.addChild(joint, mesh);
    resources.push(pose, weights);

    return { mesh, joint, weights };
  };

  const destroy = () => {
    for (const item of [root, ...resources, definition, skin, targets, geometry, material]) {
      item.destroy();
    }
  };

  return { root, geometry, create, material, destroy };
};

const texture = (mesh: DeformedMesh3D) => {
  const data = mesh.renderMaterial.textureBindings!.textures[11];

  if (!(data instanceof DataTexture)) {
    throw new Error('Missing pose texture');
  }

  return data;
};

test('row identity is independent of traversal, slot reuse and version collisions', () => {
  const f = fixture();
  const atlas = new PoseAtlas3D(1);
  const prepared = SpatialPreparation.acquire(f.root);
  const a = f.create(5, -0.5);
  const b = f.create(12, 1.25);
  const individual = texture(a.mesh);
  expect(atlas.tryAdd(a.mesh)).toBe(true);
  expect(individual.destroyed).toBe(true);
  const first = texture(a.mesh);
  expect(first.buffer[28]).toBe(3);
  expect(atlas.tryAdd(b.mesh)).toBe(true);
  expect(first.destroyed).toBe(true);
  expect(atlas.capacity).toBe(2);
  expect(atlas.byteLength).toBe(2 * 9 * 16);
  prepared.prepare();
  const shared = texture(b.mesh);
  expect(shared).toBe(texture(a.mesh));
  expect(shared.buffer[28]).toBe(3);
  expect(shared.buffer[33]).toBe(-0.5);
  expect(shared.buffer[36 + 28]).toBe(10);
  expect(shared.buffer[36 + 33]).toBe(1.25);
  const version = shared.version;
  shared._consumeDirtyRegion(-1);
  prepared.prepare();
  expect(texture(b.mesh).version).toBe(version);
  b.joint.setPosition(17, 0, 0);
  b.weights.set(0, 0);
  prepared.prepare();
  expect(shared._consumeDirtyRegion(version)).toMatchObject({ full: false, x: 0, y: 1, width: 9, height: 1 });
  expect(shared.buffer[36 + 28]).toBe(15);
  expect(shared.buffer[36 + 3]).toBe(0);
  expect(atlas.remove(a.mesh)).toBe(true);
  const c = f.create(-3, 0.75);
  expect(atlas.tryAdd(c.mesh)).toBe(true);
  expect(atlas.remove(a.mesh)).toBe(false);
  expect(() => atlas._prepare(a.mesh)).toThrow('Stale');
  a.joint.setPosition(42, 0, 0);
  prepared.prepare();
  expect(prepared.layers).toHaveLength(2);
  expect(shared.buffer[28]).toBe(-5);
  expect(shared.buffer[33]).toBe(0.75);
  expect(texture(a.mesh).buffer[28]).toBe(40);
  expect(shared.buffer[36 + 28]).toBe(15);
  c.mesh.destroy();
  expect(atlas.size).toBe(1);
  atlas.destroy();
  atlas.destroy();
  expect(shared.destroyed).toBe(true);
  expect(atlas.capacity).toBe(0);
  expect(texture(b.mesh).buffer[28]).toBe(15);
  expect(() => atlas.tryAdd(b.mesh)).toThrow('live');
  prepared.release();
  f.destroy();
});

test('rejects incompatible groups and automatically leaves when a material changes', () => {
  for (const capacity of [0, 1.25, 2049, Number.NaN]) {
    expect(() => new PoseAtlas3D(capacity)).toThrow(RangeError);
  }

  const atlas = new PoseAtlas3D();
  const another = new PoseAtlas3D();
  const f = fixture();
  const foreign = fixture();
  const a = f.create(1);
  const b = f.create(2);
  expect(atlas.tryAdd(a.mesh)).toBe(true);
  expect(atlas.tryAdd(a.mesh)).toBe(true);
  expect(atlas.tryAdd(foreign.create(1).mesh)).toBe(false);
  expect(another.tryAdd(a.mesh)).toBe(false);
  expect(another.capacity).toBe(0);
  expect(atlas.tryAdd(b.mesh)).toBe(true);
  const replacement = new Material3D();
  b.mesh.material = replacement;
  expect(b.mesh.renderMaterial).not.toBe(a.mesh.renderMaterial);
  expect(atlas.size).toBe(1);
  f.material.transparency = 'sorted';
  expect(texture(a.mesh).buffer[28]).toBe(-1);
  expect(atlas.size).toBe(0);
  expect(atlas.tryAdd(a.mesh)).toBe(false);
  const morphOnly = new DeformedMesh3D(f.geometry, replacement, { morph: a.mesh.deformation.morph! });
  expect(atlas.tryAdd(morphOnly)).toBe(false);
  morphOnly.destroy();
  atlas.destroy();
  another.destroy();
  f.destroy();
  foreign.destroy();
  replacement.destroy();
});

test('only the original native shader may use the atlas instance payload', () => {
  const f = fixture();
  const atlas = new PoseAtlas3D(1);
  const pbr = new PbrMaterial3D();
  const { mesh } = f.create(1);
  const native = pbr.shader;
  f.material.shader = native;
  expect(atlas.tryAdd(mesh)).toBe(false);
  mesh.material = pbr;
  expect(atlas.tryAdd(mesh)).toBe(true);
  pbr.shader = null;
  expect(texture(mesh).buffer[28]).toBe(-1);
  expect(atlas.size).toBe(0);
  expect(atlas.tryAdd(mesh)).toBe(false);
  pbr.shader = native;
  expect(atlas.tryAdd(mesh)).toBe(true);
  atlas.destroy();
  f.destroy();
  pbr.destroy();
});

test('growth publishes the new member before retiring the previous binding', () => {
  const f = fixture();
  const atlas = new PoseAtlas3D(1);
  const a = f.create(3);
  const b = f.create(4);
  const c = f.create(5);
  atlas.tryAdd(a.mesh);
  a.mesh.renderMaterial.onDestroy.add(() => {
    expect(atlas.tryAdd(c.mesh)).toBe(true);
  });
  expect(atlas.tryAdd(b.mesh)).toBe(true);
  expect(atlas.size).toBe(3);
  expect(atlas.capacity).toBe(4);

  for (const [index, actor] of [a, b, c].entries()) {
    expect(texture(actor.mesh).buffer[36 * index + 28]).toBe(index + 1);
  }

  atlas.destroy();
  f.destroy();
});

test('retiring the last binding cannot re-enroll a dying mesh', () => {
  const f = fixture();
  const atlas = new PoseAtlas3D(1);
  const a = f.create(3);
  atlas.tryAdd(a.mesh);
  a.mesh.renderMaterial.onDestroy.add(() => {
    expect(() => atlas.tryAdd(a.mesh)).toThrow('live');
  });
  a.mesh.destroy();
  expect(atlas.size).toBe(0);
  expect(atlas.capacity).toBe(0);
  atlas.destroy();
  f.destroy();
});
