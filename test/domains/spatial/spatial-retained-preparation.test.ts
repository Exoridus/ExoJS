import type { Matrix4 } from '@codexo/exojs/math';
import { RenderTexture, Texture } from '@codexo/exojs/rendering';
import { describe, expect, test, vi } from 'vitest';

import { createBox3D, createQuad3D } from '#rendering/3d/geometryPrimitives';
import { INSTANCE_FLOATS, InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { InstanceFlag } from '#rendering/3d/spatialTypes';
import { Sprite3D } from '#rendering/3d/Sprite3D';

const identity = (): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// The reference uses authored TRS and ordinary arithmetic, never cached matrices or prepared membership.
const referenceLocal = (node: Node3D): number[] => {
  const { position: p, rotation: q, scale: s, origin: o } = node.transform;
  const length = Math.hypot(q.x, q.y, q.z, q.w);
  const x = q.x / length;
  const y = q.y / length;
  const z = q.z / length;
  const w = q.w / length;
  const result = [
    (1 - 2 * (y * y + z * z)) * s.x,
    2 * (x * y + z * w) * s.x,
    2 * (x * z - y * w) * s.x,
    0,
    2 * (x * y - z * w) * s.y,
    (1 - 2 * (x * x + z * z)) * s.y,
    2 * (y * z + x * w) * s.y,
    0,
    2 * (x * z + y * w) * s.z,
    2 * (y * z - x * w) * s.z,
    (1 - 2 * (x * x + y * y)) * s.z,
    0,
    p.x,
    p.y,
    p.z,
    1,
  ];
  result[12] = p.x - result[0]! * o.x - result[4]! * o.y - result[8]! * o.z;
  result[13] = p.y - result[1]! * o.x - result[5]! * o.y - result[9]! * o.z;
  result[14] = p.z - result[2]! * o.x - result[6]! * o.y - result[10]! * o.z;

  return result;
};

const referenceWorld = (node: Node3D): number[] => {
  const path: Node3D[] = [];

  for (let ancestor: Node3D | null = node; ancestor !== null; ancestor = ancestor.parent) {
    path.push(ancestor);
  }

  let world = identity();

  for (let index = path.length - 1; index >= 0; index--) {
    const local = referenceLocal(path[index]!);
    const product = Array<number>(16).fill(0);

    for (let column = 0; column < 4; column++) {
      for (let row = 0; row < 4; row++) {
        for (let inner = 0; inner < 4; inner++) {
          product[column * 4 + row]! += world[inner * 4 + row]! * local[column * 4 + inner]!;
        }
      }
    }

    world = product;
  }

  return world;
};

const visible = (node: Node3D): boolean => {
  for (let ancestor: Node3D | null = node; ancestor !== null; ancestor = ancestor.parent) {
    if (!ancestor.visible || ancestor.destroyed) {
      return false;
    }
  }

  return true;
};

const rowKey = (geometry: number, mode: string, values: readonly number[]): string =>
  `${geometry}/${mode}/${values.map(value => Math.fround(value).toFixed(4)).join(',')}`;

const linear = (channel: number): number => {
  const value = channel / 255;

  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

const expectReference = (root: Node3D, prepared: SpatialPreparation): void => {
  const expected: string[] = [];
  const actual: string[] = [];
  root.traverse(node => {
    if (!(node instanceof Mesh3D) || !visible(node) || node.geometry.destroyed || node.material.destroyed) {
      return;
    }

    if (node.material.sampleTexture.destroyed) {
      return;
    }

    const world = referenceWorld(node);
    expected.push(
      rowKey(node.geometry.id, node.material.transparency, [
        world[0]!,
        world[1]!,
        world[2]!,
        world[12]!,
        world[4]!,
        world[5]!,
        world[6]!,
        world[13]!,
        world[8]!,
        world[9]!,
        world[10]!,
        world[14]!,
        linear((node.material.color >>> 16) & 255),
        linear((node.material.color >>> 8) & 255),
        linear(node.material.color & 255),
        node.material.opacity,
      ]),
    );
  });

  for (const layer of prepared.layers) {
    for (let slot = 0; slot < layer.count; slot++) {
      if (layer.isActive(slot)) {
        const row = Array.from(layer.instanceData.subarray(slot * INSTANCE_FLOATS, slot * INSTANCE_FLOATS + 16));
        actual.push(rowKey(layer.geometry.id, layer.transparencyMode, row));
      }
    }
  }

  expect(actual.sort()).toEqual(expected.sort());
};

describe('automatic retained spatial preparation', () => {
  test('one leaf edit skips every unaffected sibling and does not rewrite appearance', () => {
    const root = new Node3D();
    const geometry = createBox3D();
    const material = new Material3D();
    const meshes = Array.from({ length: 1024 }, () => new Mesh3D(geometry, material));
    root.addChild(...meshes);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const unchanged = vi.spyOn(meshes[700]!, 'getWorldVersion');
    const appearance = vi.spyOn(material, 'writeColor');
    meshes[17]!.position.x = 3;
    prepared.prepare();
    expect(unchanged).not.toHaveBeenCalled();
    expect(appearance).not.toHaveBeenCalled();
    expect(prepared.metrics.nodesVisited).toBe(2);
    expect(prepared.metrics.worldMatricesUpdated).toBe(1);
    expect(prepared.metrics.meshesReconciled).toBe(1);
    expect(prepared.metrics.membershipChanges).toBe(0);
    expectReference(root, prepared);
    prepared.prepare();
    expect(prepared.metrics.nodesVisited).toBe(0);
    prepared.release();
    root.destroy();
    geometry.destroy();
    material.destroy();
  });

  test('changed hierarchy paths and parent motion agree with an independent affine oracle', () => {
    const root = new Node3D().setPosition(5, -2, 8);
    const moving = new Node3D().setScale(2, 0.5, -1.5);
    const stable = new Node3D().setPosition(-3, 5, 1);
    root.addChild(moving, stable);
    const geometry = createBox3D();
    const material = new Material3D();
    const meshes: Mesh3D[] = [];

    for (const parent of [moving, stable]) {
      for (let index = 0; index < 32; index++) {
        const mesh = new Mesh3D(geometry, material).setPosition(index, index / 3, -index / 7);
        mesh.rotation.set(0.13, -0.22, 0.07, 0.91);
        mesh.transform.origin.set(0.2, -0.1, 0.4);
        parent.addChild(mesh);
        meshes.push(mesh);
      }
    }

    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    expectReference(root, prepared);
    const untouched = vi.spyOn(stable, 'getWorldMatrix');
    moving.rotation.set(0.25, 0.1, -0.18, 0.93);
    prepared.prepare();
    expect(untouched).not.toHaveBeenCalled();
    expect(prepared.metrics.nodesVisited).toBe(34);
    expect(prepared.metrics.worldMatricesUpdated).toBe(33);
    expectReference(root, prepared);
    meshes[4]!.scale.set(0, -2, 4);
    prepared.prepare();
    expect(prepared.metrics.nodesVisited).toBe(3);
    expectReference(root, prepared);
    prepared.release();
    root.destroy();
    material.destroy();
    geometry.destroy();
  });

  test('subtree preparations retain independent cursors and notice changes above their root', () => {
    const root = new Node3D();
    const branch = new Node3D().setPosition(3, 0, 0);
    const geometry = createBox3D();
    const changed = new Mesh3D(geometry).setPosition(0, 2, 0);
    const outside = new Mesh3D(geometry);
    root.addChild(branch, outside);
    branch.addChild(changed);
    const whole = SpatialPreparation.acquire(root);
    const subtree = SpatialPreparation.acquire(branch);
    whole.prepare();
    subtree.prepare();
    changed.position.z = 4;
    subtree.prepare();
    whole.prepare();
    expectReference(root, whole);
    expectReference(branch, subtree);
    const count = subtree.prepareCount;
    outside.position.x = 10;
    whole.prepare();
    subtree.prepare();
    expect(subtree.prepareCount).toBe(count);
    root.position.y = -7;
    subtree.prepare();
    whole.prepare();
    expectReference(root, whole);
    expectReference(branch, subtree);
    root.visible = false;
    subtree.prepare();
    expect(subtree.layers).toHaveLength(0);
    root.visible = true;
    subtree.prepare();
    expectReference(branch, subtree);
    whole.release();
    subtree.release();
    root.destroy();
    geometry.destroy();
  });

  test('moving a subtree preserves live slots and prunes detached cached topology after later edits', () => {
    const root = new Node3D();
    const left = new Node3D().setPosition(-4, 0, 0);
    const right = new Node3D().setPosition(6, 0, 0);
    const moving = new Node3D();
    const geometry = createBox3D();
    const a = new Mesh3D(geometry);
    const b = new Mesh3D(geometry).setPosition(2, 0, 0);
    root.addChild(left, right);
    left.addChild(moving);
    moving.addChild(a, b);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const layer = prepared.layers[0]!;
    const identities = [layer.getUserId(0), layer.getUserId(1)];
    right.addChild(moving);
    prepared.prepare();
    expect(prepared.layers[0]).toBe(layer);
    expect([layer.getUserId(0), layer.getUserId(1)]).toEqual(identities);
    expect(prepared.metrics.membershipChanges).toBe(0);
    expectReference(root, prepared);
    moving.removeFromParent();
    b.removeFromParent();
    a.destroy();
    right.addChild(b);
    prepared.prepare();
    expect(layer.activeCount).toBe(1);
    expect(layer.isActive(1)).toBe(true);
    expectReference(root, prepared);
    moving.destroy();
    prepared.release();
    root.destroy();
    geometry.destroy();
  });

  test('hidden branch edits stay dormant and the final visible state is rebuilt correctly', () => {
    const root = new Node3D();
    const hidden = new Node3D();
    const geometry = createBox3D();
    const meshes = Array.from({ length: 64 }, (_value, index) => new Mesh3D(geometry).setPosition(index, 0, 0));
    root.addChild(hidden);
    hidden.addChild(...meshes);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    hidden.visible = false;
    prepared.prepare();
    expect(prepared.layers).toHaveLength(0);
    expect(prepared.metrics.nodesVisited).toBe(2);
    meshes[9]!.position.y = 5;
    meshes[10]!.destroy();
    hidden.addChild(new Mesh3D(geometry).setPosition(90, 2, 3));
    prepared.prepare();
    expect(prepared.metrics.nodesVisited).toBe(2);
    hidden.visible = true;
    prepared.prepare();
    expectReference(root, prepared);
    prepared.release();
    root.destroy();
    geometry.destroy();
  });

  test('a detached subtree can change its membership before returning to the same prepared root', () => {
    const root = new Node3D();
    const branch = new Node3D();
    const geometry = createBox3D();
    const a = new Mesh3D(geometry);
    const b = new Mesh3D(geometry).setPosition(2, 0, 0);
    branch.addChild(a, b);
    root.addChild(branch);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const layer = prepared.layers[0]!;
    const stableId = layer.getUserId(1);
    branch.removeFromParent();
    a.removeFromParent();
    branch.addChild(new Mesh3D(geometry).setPosition(4, 0, 0));
    root.addChild(branch);
    prepared.prepare();
    expect(layer.getUserId(1)).toBe(stableId);
    expectReference(root, prepared);
    prepared.release();
    root.destroy();
    a.destroy();
    geometry.destroy();
  });

  test('resource replacement, destruction and texture regrouping affect only their consumers', () => {
    const root = new Node3D();
    const geometry = createBox3D();
    const image = new Texture();
    const material = new Material3D({ texture: image });
    const changed = new Mesh3D(geometry, material);
    const stable = new Mesh3D(geometry);
    root.addChild(changed, stable);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const unaffected = vi.spyOn(stable, 'getWorldVersion');
    material.opacity = 0.4;
    prepared.prepare();
    expect(unaffected).not.toHaveBeenCalled();
    expect(prepared.metrics.worldMatricesUpdated).toBe(0);
    expectReference(root, prepared);
    image.destroy();
    prepared.prepare();
    expectReference(root, prepared);
    changed.material = new Material3D({ transparency: 'sorted', opacity: 0.25 });
    changed.geometry = createQuad3D();
    prepared.prepare();
    expectReference(root, prepared);
    changed.geometry.destroy();
    prepared.prepare();
    expectReference(root, prepared);
    prepared.release();
    changed.material.destroy();
    root.destroy();
    material.destroy();
    geometry.destroy();
  });

  test('explicit populations retain membership and synchronize only affected branches', () => {
    const root = new Node3D();
    const geometry = createBox3D();
    const left = new Node3D();
    const right = new Node3D();
    const a = new InstancedMesh3D(geometry);
    const b = new InstancedMesh3D(geometry);
    a.add({ position: { x: 1, y: 0, z: 0 } });
    b.add({ position: { x: 4, y: 0, z: 0 } });
    root.addChild(left, right);
    left.addChild(a);
    right.addChild(b);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const untouched = vi.spyOn(b, '_syncRecords');
    left.position.x = 2;
    prepared.prepare();
    expect(untouched).not.toHaveBeenCalled();
    expect(a.instanceData[3]).toBe(3);
    right.addChild(a);
    prepared.prepare();
    expect(a.instanceData[3]).toBe(1);
    expect(new Set(prepared.populations)).toEqual(new Set([a, b]));
    a.destroy();
    prepared.prepare();
    expect(prepared.populations).toEqual([b]);
    prepared.release();
    root.destroy();
    geometry.destroy();
  });

  test('a failed preparation retries descendants whose parent matrix was already synchronized', () => {
    class FailingMesh extends Mesh3D {
      public fail = false;

      public override getRenderMatrix(out: Matrix4): Matrix4 {
        if (this.fail) {
          throw new Error('render matrix unavailable');
        }

        return super.getRenderMatrix(out);
      }
    }

    const root = new Node3D();
    const geometry = createBox3D();
    const broken = new FailingMesh(geometry).setPosition(2, 0, 0);
    root.addChild(new Mesh3D(geometry), broken, new Mesh3D(geometry).setPosition(4, 0, 0));
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    root.position.y = 7;
    broken.fail = true;
    expect(() => prepared.prepare()).toThrow('render matrix unavailable');
    broken.fail = false;
    prepared.prepare();
    expectReference(root, prepared);
    prepared.release();
    root.destroy();
    geometry.destroy();
  });

  test('initial preparation retries a partial group without adding a second slot for the failed mesh', () => {
    class FailingMesh extends Mesh3D {
      public fail = true;

      public override getRenderMatrix(out: Matrix4): Matrix4 {
        if (this.fail) {
          throw new Error('cold matrix unavailable');
        }

        return super.getRenderMatrix(out);
      }
    }

    const root = new Node3D().setPosition(5, -2, 1);
    const geometry = createBox3D();
    const material = new Material3D({ color: 0x346789, opacity: 0.6 });
    const broken = new FailingMesh(geometry, material).setPosition(2, 3, 4).setScale(-2, 0.5, 3);
    root.addChild(new Mesh3D(geometry, material), broken, new Mesh3D(geometry, material).setPosition(4, 0, 0));
    const prepared = SpatialPreparation.acquire(root);

    try {
      expect(() => prepared.prepare()).toThrow('cold matrix unavailable');
      broken.fail = false;
      prepared.prepare();
      expectReference(root, prepared);
      expect(prepared.layers).toHaveLength(1);
      const layer = prepared.layers[0]!;
      expect(layer.count).toBe(3);
      expect(layer.activeCount).toBe(3);
      expect(new Set([layer.getUserId(0), layer.getUserId(1), layer.getUserId(2)]).size).toBe(3);
      prepared.prepare();
      expect(prepared.metrics.nodesVisited).toBe(0);
    } finally {
      prepared.release();
      root.destroy();
      material.destroy();
      geometry.destroy();
    }
  });

  test('ordinary appearance changes preserve affine records while custom matrix providers refresh', () => {
    class MaterialOffsetMesh extends Mesh3D {
      public override getRenderMatrix(out: Matrix4): Matrix4 {
        super.getRenderMatrix(out);
        out.elements[12]! += this.material.emissive;

        return out;
      }
    }

    const root = new Node3D();
    const geometry = createBox3D();
    const material = new Material3D();
    const ordinary = new Mesh3D(geometry, material).setPosition(1, 0, 0);
    const custom = new MaterialOffsetMesh(geometry, material).setPosition(3, 0, 0);
    root.addChild(ordinary, custom);
    const prepared = SpatialPreparation.acquire(root);

    try {
      prepared.prepare();
      const matrixWrites = vi.spyOn(prepared.layers[0]!, '_setPreparedMatrix');
      const customMatrix = vi.spyOn(custom, 'getRenderMatrix');
      material.emissive = 2.5;
      prepared.prepare();
      expect(matrixWrites).toHaveBeenCalledOnce();
      expect(customMatrix).toHaveBeenCalledOnce();
      expect(prepared.metrics.worldMatricesUpdated).toBe(0);
      const data = prepared.layers[0]!.instanceData;
      expect(data[3]).toBe(1);
      expect(data[INSTANCE_FLOATS + 3]).toBe(5.5);
      expect(data[22]).toBe(2.5);
      expect(data[INSTANCE_FLOATS + 22]).toBe(2.5);
    } finally {
      prepared.release();
      root.destroy();
      material.destroy();
      geometry.destroy();
    }
  });

  test('destroying and replacing a sprite clears recycled appearance and preserves living member ownership', () => {
    const root = new Node3D();
    const oldImage = new Texture();
    const stableImage = new Texture();
    const newImage = new Texture();
    const oldMaterial = new Material3D({ color: 0xff0000, unlit: true, emissive: 3, castShadow: true });
    const stableMaterial = new Material3D({ color: 0x00ff00, castShadow: false });
    const newMaterial = new Material3D({ color: 0x003366, opacity: 0.5, castShadow: false, emissive: 0.25, specular: 0.75 });
    newMaterial.setUvTransform(0.25, 0.5, -0.75, 0.25);
    const removed = new Sprite3D(oldImage, { material: oldMaterial, billboard: 'spherical', billboardRoll: Math.PI / 2 });
    const stable = new Sprite3D(stableImage, { material: stableMaterial });
    root.addChild(removed, stable);
    const prepared = SpatialPreparation.acquire(root);

    try {
      prepared.prepare();
      const layer = prepared.layers[0]!;
      const removedId = layer.getUserId(0);
      const stableId = layer.getUserId(1);
      expect(layer.cameraDependent).toBe(true);
      expect(layer.castShadow).toBe(true);
      removed.destroy();
      const replacement = new Sprite3D(newImage, { material: newMaterial, billboard: 'fixed', width: 3, height: 2 });
      replacement.setPosition(7, 8, 9);
      root.addChild(replacement);
      prepared.prepare();
      expect(prepared.layers[0]).toBe(layer);
      expect(layer.activeCount).toBe(2);
      expect(layer.count).toBe(2);
      expect(layer.getUserId(0)).not.toBe(removedId);
      expect(layer.getUserId(1)).toBe(stableId);
      expect(layer.cameraDependent).toBe(false);
      expect(layer.castShadow).toBe(false);
      expect(layer.textureBindings.textures).toEqual([newImage, stableImage]);
      const row = Array.from(layer.instanceData.subarray(12, INSTANCE_FLOATS));
      expect(row).toEqual([
        0,
        Math.fround(linear(0x33)),
        Math.fround(linear(0x66)),
        0.5,
        0.25,
        0.5,
        -0.75,
        0.25,
        0,
        InstanceFlag.ReceiveShadow,
        0.25,
        0.75,
      ]);
      expect(prepared.metrics.membershipChanges).toBe(2);
      expect(oldMaterial.destroyed).toBe(false);
      expect(oldImage.destroyed).toBe(false);
      newMaterial.opacity = 0.25;
      prepared.prepare();
      expect(layer.instanceData[15]).toBe(0.25);
      expect(layer.getUserId(1)).toBe(stableId);
    } finally {
      prepared.release();
      root.destroy();
      oldMaterial.destroy();
      stableMaterial.destroy();
      newMaterial.destroy();
      oldImage.destroy();
      stableImage.destroy();
      newImage.destroy();
    }
  });

  test.each(['texture', 'render-texture'] as const)('sampler destruction invalidates warm material and sprite consumers: %s', kind => {
    const root = new Node3D();
    const image = kind === 'texture' ? new Texture() : new RenderTexture(16, 16);
    const geometry = createBox3D();
    const material = new Material3D({ texture: image });
    const mesh = new Mesh3D(geometry, material);
    const sprite = new Sprite3D(image);
    root.addChild(mesh, sprite);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    expect(prepared.meshes).toHaveLength(2);
    image.addDestroyListener(() => {
      prepared.prepare();
      expect(prepared.meshes).toHaveLength(0);
    });
    image.destroy();
    prepared.prepare();
    expect(prepared.layers).toHaveLength(0);
    const replacement = new Texture();
    material.texture = replacement;
    sprite.texture = replacement;
    prepared.prepare();
    expect(prepared.meshes).toHaveLength(2);
    prepared.release();
    root.destroy();
    material.destroy();
    geometry.destroy();
    replacement.destroy();
  });

  test('destruction hooks may move a pending child and prepare an overlapping root safely', () => {
    const root = new Node3D();
    const dying = new Node3D();
    const geometry = createBox3D();
    const a = new Mesh3D(geometry);
    const b = new Mesh3D(geometry).setPosition(2, 0, 0);
    const c = new Mesh3D(geometry).setPosition(4, 0, 0);
    dying.addChild(a, b, c);
    root.addChild(dying);
    const prepared = SpatialPreparation.acquire(root);
    const overlapping = SpatialPreparation.acquire(b);
    prepared.prepare();
    overlapping.prepare();
    c.onDestroy.add(() => {
      overlapping.prepare();
      expect(overlapping.layers).toHaveLength(0);
      root.addChild(b);
      prepared.prepare();
      expectReference(root, prepared);
      overlapping.prepare();
      expectReference(b, overlapping);
    });
    dying.destroy();
    prepared.prepare();
    expect(prepared.layers).toHaveLength(0);
    expect(b.destroyed).toBe(true);
    prepared.release();
    overlapping.release();
    root.destroy();
    geometry.destroy();
  });

  test('mixed edits and independently delayed views match the matrix and content oracle', () => {
    const root = new Node3D();
    const branches = [new Node3D(), new Node3D().setPosition(20, 0, 0), new Node3D().setPosition(40, 0, 0)];
    const geometries = [createBox3D(), createQuad3D()];
    const materials = [new Material3D(), new Material3D({ color: 0x1265ab }), new Material3D({ opacity: 0.4 })];
    const meshes = Array.from({ length: 36 }, (_value, index) => {
      const mesh = new Mesh3D(geometries[index % 2]!, materials[index % 3]!).setPosition(index, index % 5, index % 7);
      branches[index % 3]!.addChild(mesh);

      return mesh;
    });
    root.addChild(...branches);
    const views = [SpatialPreparation.acquire(root), ...branches.map(branch => SpatialPreparation.acquire(branch))];
    let state = 0x243f6a88;

    const next = (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

      return state;
    };

    for (let frame = 0; frame < 120; frame++) {
      for (let edit = 0; edit < 5; edit++) {
        const mesh = meshes[next() % meshes.length]!;
        const branch = branches[next() % branches.length]!;

        switch ((frame * 5 + edit) % 8) {
          case 0:
            mesh.position.set(next() % 17, next() % 11, next() % 7);
            break;
          case 1:
            branch.rotation.set(0.1, (next() % 5) / 8, -0.2, 0.9);
            break;
          case 2:
            branch.addChild(mesh);
            break;
          case 3:
            mesh.visible = !mesh.visible;
            break;
          case 4:
            materials[next() % materials.length]!.color = next() & 0xffffff;
            break;
          case 5:
            mesh.material = materials[next() % materials.length]!;
            mesh.geometry = geometries[next() % geometries.length]!;
            break;
          case 6:
            branch.removeFromParent();
            mesh.removeFromParent();
            root.addChild(branch, mesh);
            break;
          case 7:
            root.scale.set(1, frame % 3 === 0 ? 0 : -1, 2);
            mesh.getWorldMatrix();
            mesh.transform.origin.set(0.2, -0.1, frame % 4);
            break;
        }
      }

      for (let index = views.length - 1; index >= 0; index--) {
        if (index === 0 || frame % (index + 1) === 0) {
          const prepared = views[index]!;
          prepared.prepare();
          expectReference(prepared.root, prepared);
        }
      }
    }

    for (const prepared of views) {
      prepared.prepare();
      expectReference(prepared.root, prepared);
      prepared.release();
    }

    root.destroy();

    for (const material of materials) {
      material.destroy();
    }

    for (const geometry of geometries) {
      geometry.destroy();
    }
  });

  test('retries every member of a branch whose first preparation failed', () => {
    const root = new Node3D();
    const group = new Node3D();
    root.addChild(group);
    const geometry = createBox3D();
    const material = new Material3D();

    for (let index = 0; index < 3; index++) {
      group.addChild(new Mesh3D(geometry, material).setPosition(index, 0, 0));
    }

    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    group.visible = false;
    prepared.prepare();
    group.visible = true;
    group.setPosition(1e39, 0, 0);
    expect(() => prepared.prepare()).toThrow(RangeError);
    group.setPosition(0, 0, 0);
    prepared.prepare();
    expect(prepared.layers.reduce((sum, layer) => sum + layer.count, 0)).toBe(3);
    prepared.release();
  });
});
