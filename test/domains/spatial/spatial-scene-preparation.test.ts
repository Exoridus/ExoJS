import { AnimationClip, AnimationController } from '@codexo/exojs/animation';
import { Rectangle } from '@codexo/exojs/math';
import { Ray3 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { Texture, TextureRegion } from '@codexo/exojs/rendering';
import { describe, expect, test, vi } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { createBox3D, createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { SpatialRaycaster } from '#rendering/3d/SpatialRaycaster';
import { InstanceFlag } from '#rendering/3d/spatialTypes';
import { Sprite3D } from '#rendering/3d/Sprite3D';

const texture = (width = 16, height = 16): Texture => new Texture().setSize(width, height);

describe('camera-independent graph preparation', () => {
  test('two views share preparation and camera motion does not reupload instances', () => {
    const root = new Node3D();
    const mesh = new Mesh3D(createBox3D());
    root.addChild(mesh);
    const a = SpatialPreparation.acquire(root);
    const b = SpatialPreparation.acquire(root);
    expect(a).toBe(b);
    a.prepare();
    b.prepare();
    expect(a.prepareCount).toBe(1);
    expect(a.layers.length).toBe(1);
    const layer = a.layers[0]!;
    layer.dirtyTracker.consume(layer.count);
    const version = layer.dataVersion;
    const camera = new Camera3D();
    camera.position.set(1, 2, 8);
    camera.setTarget(0, 0, 0);
    camera.sync();
    a.prepare();
    b.prepare();
    expect(layer.dataVersion).toBe(version);
    expect(layer.dirtyTracker.hasDirty).toBe(false);
    expect(a.prepareCount).toBe(1);
    root.position.x = 2;
    b.prepare();
    expect(a.prepareCount).toBe(2);
    expect(layer.instanceData[3]).toBe(2);
    a.release();
    b.prepare();
    b.release();
    expect(layer.destroyed).toBe(true);
    expect(root.destroyed).toBe(false);
  });

  test('native texture-table groups batch materials and split after twelve textures', () => {
    const root = new Node3D();
    const geometry = createQuad3D();
    const textures: Texture[] = [];

    for (let index = 0; index < 25; index++) {
      const image = texture();
      textures.push(image);
      root.addChild(new Mesh3D(geometry, new Material3D({ texture: image })));
    }

    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    expect(prepared.layers).toHaveLength(3);
    expect(prepared.layers.map(layer => layer.activeCount).sort((a, b) => a - b)).toEqual([1, 12, 12]);
    expect(prepared.layers.every(layer => layer.textureBindings.textures.length <= 12)).toBe(true);
    prepared.release();
    expect(textures.every(image => !image.destroyed)).toBe(true);
  });

  test('parent visibility and removal release stale generated populations', () => {
    const root = new Node3D();
    const parent = new Node3D();
    const mesh = new Mesh3D(createBox3D());
    root.addChild(parent);
    parent.addChild(mesh);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const old = prepared.layers[0]!;
    parent.visible = false;
    prepared.prepare();
    expect(prepared.layers).toHaveLength(0);
    expect(old.destroyed).toBe(true);
    parent.visible = true;
    prepared.prepare();
    expect(prepared.layers).toHaveLength(1);
    mesh.removeFromParent();
    prepared.prepare();
    expect(prepared.layers).toHaveLength(0);
    prepared.release();
  });

  test('material pipeline changes move a mesh without retaining empty groups', () => {
    const root = new Node3D();
    const material = new Material3D();
    const mesh = new Mesh3D(createBox3D(), material);
    root.addChild(mesh);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const old = prepared.layers[0]!;
    material.transparency = 'sorted';
    material.opacity = 0.5;
    prepared.prepare();
    expect(prepared.layers).toHaveLength(1);
    expect(old.destroyed).toBe(true);
    expect(prepared.layers[0]!.transparencyMode).toBe('sorted');
    expect(prepared.layers[0]!.instanceData[15]).toBe(0.5);
    prepared.release();
  });

  test('geometry and material replacement regroup a mesh while unchanged siblings keep their slots', () => {
    const root = new Node3D();
    const material = new Material3D();
    const box = createBox3D();
    const moving = new Mesh3D(box, material);
    const sibling = new Mesh3D(box, material);
    root.addChild(moving, sibling);
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const shared = prepared.layers[0]!;
    expect(shared.activeCount).toBe(2);

    moving.geometry = createQuad3D();
    prepared.prepare();
    expect(prepared.layers).toHaveLength(2);
    expect(shared.destroyed).toBe(false);
    expect(shared.activeCount).toBe(1);

    moving.material = new Material3D({ texture: texture() });
    moving.geometry = box;
    prepared.prepare();
    expect(shared.activeCount).toBe(2);
    expect(prepared.layers.filter(layer => !layer.destroyed)).toHaveLength(1);

    moving.removeFromParent();
    prepared.prepare();
    expect(shared.activeCount).toBe(1);
    prepared.release();
  });

  test('root destruction releases generated layers but preserves shared assets', () => {
    const root = new Node3D();
    const geometry = createBox3D();
    const material = new Material3D();
    root.addChild(new Mesh3D(geometry, material));
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const layer = prepared.layers[0]!;
    root.destroy();
    expect(layer.destroyed).toBe(true);
    expect(geometry.destroyed).toBe(false);
    expect(material.destroyed).toBe(false);
    expect(() => prepared.prepare()).toThrow();
    prepared.release();
  });
});

describe('native spritesheet frame and UV resources', () => {
  test('frame animation keeps world-unit dimensions and all three scale components', () => {
    const image = texture(32, 16);
    const sprite = new Sprite3D(image, { width: 2, height: 3 });
    sprite.scale.set(2, 3, 4);
    const clip = AnimationClip.frames([new Rectangle(0, 0, 16, 16), new Rectangle(16, 0, 16, 16)], { fps: 2 });
    const controller = new AnimationController({ target: sprite, states: { walk: clip } });
    controller.update(0.6);
    expect(sprite.region!.u0).toBe(0.5);
    expect(sprite.width).toBe(2);
    expect(sprite.height).toBe(3);
    expect([sprite.scale.x, sprite.scale.y, sprite.scale.z]).toEqual([2, 3, 4]);
    controller.destroy();
    sprite.destroy();
    expect(image.destroyed).toBe(false);
  });

  test('texture-region UVs refresh when the borrowed native source grows', () => {
    const image = texture(32, 16);
    const region = new TextureRegion(image, { x: 16, y: 0, width: 16, height: 16 });
    const sprite = new Sprite3D(region);
    const material = new Material3D({ texture: region });
    expect(sprite.region!.u0).toBe(0.5);
    image.setSize(64, 32);
    expect(sprite.region!.u0).toBe(0.25);
    expect(sprite.region!.v1).toBe(0.5);
    expect(material.region!.u1).toBe(0.5);
    sprite.destroy();
    material.destroy();
  });

  test('UV offset/scale combines within an atlas region and supports mirroring', () => {
    const image = texture(64, 32);
    const material = new Material3D({ texture: new TextureRegion(image, { x: 16, y: 8, width: 16, height: 8 }) });
    material.setUvTransform(1, 0, -1, 1);
    const uv = new Float32Array(4);
    material.writeUvRect(uv, 0);
    expect(Array.from(uv)).toEqual([0.5, 0.25, -0.25, 0.25]);
  });

  test('assigning the current default material does not destroy it', () => {
    const mesh = new Mesh3D(createBox3D());
    const material = mesh.material;
    mesh.material = material;
    expect(material.destroyed).toBe(false);
    mesh.destroy();
    expect(material.destroyed).toBe(true);
  });

  test('replacing a sprite material preserves borrowed ownership and releases its original default', () => {
    const sprite = new Sprite3D(texture());
    const owned = sprite.material;
    const borrowed = new Material3D();
    sprite.material = borrowed;
    sprite.destroy();
    expect(owned.destroyed).toBe(true);
    expect(borrowed.destroyed).toBe(false);
    borrowed.destroy();
  });

  test('destroyed material setters reject before changing shared state', () => {
    const material = new Material3D({ color: 0x123456, opacity: 0.6 });
    material.destroy();
    expect(() => {
      material.color = 0xff0000;
    }).toThrow();
    expect(() => {
      material.opacity = 0.2;
    }).toThrow();
    expect(() => material.setUvTransform(1, 0, -1, 1)).toThrow();
    expect(material.color).toBe(0x123456);
    expect(material.opacity).toBe(0.6);
    expect(material.uvRect).toEqual([0, 0, 1, 1]);
  });

  test('failed material and sprite construction leaves borrowed resource subscriptions unchanged', () => {
    const image = texture();
    const subscribe = vi.spyOn(image, '_addUpdateListener');
    const material = new Material3D();
    const baseline = material.onChanged.count;
    expect(() => new Material3D({ texture: image, emissive: -1 })).toThrow();
    expect(() => new Sprite3D(image, { material, width: -1 })).toThrow();
    expect(() => new Sprite3D(image, { material, billboardRoll: NaN })).toThrow();
    expect(() => new Sprite3D(image, { material, billboard: 'unknown' as never })).toThrow();
    expect(material.onChanged.count).toBe(baseline);
    expect(subscribe).not.toHaveBeenCalled();
    image.destroy();
    expect(() => new Sprite3D(image, { material })).toThrow();
    expect(material.onChanged.count).toBe(baseline);
  });
});

describe('spatial picking', () => {
  test('exact triangles identify the nearest node and distance independently of insertion order', () => {
    const root = new Node3D();
    const near = new Mesh3D(createBox3D(2, 2, 2));
    const far = new Mesh3D(createBox3D(2, 2, 2));
    far.position.z = -5;
    root.addChild(far, near);
    const hit = new SpatialRaycaster().cast(root, new Ray3(new Vector3(0, 0, 5), new Vector3(0, 0, -1)));
    expect(hit!.node).toBe(near);
    expect(hit!.distance).toBeCloseTo(4);
    expect(hit!.kind).toBe('triangle');
    expect(hit!.point.z).toBeCloseTo(1);
  });

  test('bounds are explicitly approximate and holes preserve stable instance IDs', () => {
    const root = new Node3D();
    const population = new InstancedMesh3D(createBox3D());
    root.addChild(population);
    const removed = population.add({ position: { x: 3, y: 0, z: 0 }, userId: 77 });
    const slot = population.add({ position: { x: 0, y: 0, z: 0 }, userId: 98 });
    population.remove(removed);
    const ray = new Ray3(new Vector3(0, 0, 5), new Vector3(0, 0, -1));
    const picker = new SpatialRaycaster();
    expect(picker.cast(root, ray, { mode: 'bounds' })!.kind).toBe('bounds');
    const exact = picker.cast(root, ray)!;
    expect(exact.instanceSlot).toBe(slot);
    expect(exact.instanceId).toBe(98);
    expect(exact.distance).toBeCloseTo(4.5);
  });

  test('billboard exact picking uses the active camera and rejects a missing camera', () => {
    const root = new Node3D();
    const sprite = new Sprite3D(texture(), { billboard: 'spherical', width: 2, height: 2, anchorY: 0.5 });
    root.addChild(sprite);
    const camera = new Camera3D();
    camera.position.set(5, 0, 0);
    camera.setTarget(0, 0, 0);
    camera.sync();
    const ray = new Ray3(new Vector3(5, 0, 0), new Vector3(-1, 0, 0));
    const picker = new SpatialRaycaster();
    expect(() => picker.cast(root, ray)).toThrow('camera');
    expect(picker.cast(root, ray, { camera })!.node).toBe(sprite);
  });

  test('hidden nodes, singular geometry and maximum distance are deterministic', () => {
    const root = new Node3D();
    const mesh = new Mesh3D(createBox3D());
    root.addChild(mesh);
    const ray = new Ray3(new Vector3(0, 0, 5), new Vector3(0, 0, -1));
    const picker = new SpatialRaycaster();
    expect(picker.cast(root, ray, { maxDistance: 1 })).toBe(null);
    mesh.visible = false;
    expect(picker.cast(root, ray)).toBe(null);
    mesh.visible = true;
    mesh.scale.set(0, 0, 0);
    expect(picker.cast(root, ray)).toBe(null);
  });

  test('billboard triangle picking follows quantized roll for sprites and stable instances', () => {
    const camera = new Camera3D();
    camera.position.set(0, 0, 5);
    camera.setTarget(0, 0, 0);
    camera.sync();
    const root = new Node3D();
    const sprite = new Sprite3D(texture(), { billboard: 'spherical', width: 4, height: 1, anchorY: 0.5 });
    sprite.scale.x = -1;
    root.addChild(sprite);
    const picker = new SpatialRaycaster();
    const vertical = new Ray3(new Vector3(0, 1.5, 5), new Vector3(0, 0, -1));
    const horizontal = new Ray3(new Vector3(1.5, 0, 5), new Vector3(0, 0, -1));
    expect(picker.cast(root, horizontal, { camera })!.node).toBe(sprite);
    expect(picker.cast(root, vertical, { camera })).toBe(null);
    sprite.billboardRoll = Math.PI / 2;
    expect(picker.cast(root, vertical, { camera })!.node).toBe(sprite);
    expect(picker.cast(root, horizontal, { camera })).toBe(null);
    sprite.removeFromParent();
    const instances = new InstancedMesh3D(createQuad3D(4, 1, { centeredY: true }));
    const slot = instances.add({ position: { x: 0, y: 0, z: 0 }, flags: InstanceFlag.BillboardSpherical, billboardRoll: Math.PI / 2 });
    root.addChild(instances);
    expect(picker.cast(root, vertical, { camera })!.instanceSlot).toBe(slot);
    expect(picker.cast(root, horizontal, { camera })).toBe(null);
  });
});
