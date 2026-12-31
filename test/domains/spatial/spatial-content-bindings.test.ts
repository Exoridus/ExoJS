import { type Box3 } from '@codexo/exojs/math';
import { Sphere3 } from '@codexo/exojs/math';
import { ScaleModes, Texture, WrapModes } from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { spatialGpuSamplerDescriptor, spatialSamplerKey } from '#rendering/3d/rendering/spatialSamplers';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { SpatialShader } from '#rendering/3d/SpatialShader';
import type { SpatialTextureBindingSet } from '#rendering/3d/spatialTypes';

class BoundMaterial extends Material3D {
  public readonly bindings: SpatialTextureBindingSet = {
    textures: [new Texture().setSize(4, 4), new Texture().setSize(4, 4)],
    samplers: [{ minFilter: ScaleModes.Nearest, magFilter: ScaleModes.Linear, wrapS: WrapModes.Repeat, wrapT: WrapModes.ClampToEdge }],
  };

  public override get textureBindings(): SpatialTextureBindingSet {
    return this.bindings;
  }
}

class ExtendedMesh extends Mesh3D {
  public override get hasDeformedBounds(): boolean {
    return true;
  }

  public override getWorldBounds(out: Box3): Box3 {
    out.min.set(9, -1, -1);
    out.max.set(11, 1, 1);

    return out;
  }
}

describe('optional native content bindings', () => {
  test('all glTF sampler combinations have distinct allocation-free identities and independent axis filters', () => {
    const keys = new Set<number>();
    const minFilters = [
      ScaleModes.Nearest,
      ScaleModes.Linear,
      ScaleModes.NearestMipmapNearest,
      ScaleModes.LinearMipmapNearest,
      ScaleModes.NearestMipmapLinear,
      ScaleModes.LinearMipmapLinear,
    ];

    for (const minFilter of minFilters) {
      for (const magFilter of [ScaleModes.Nearest, ScaleModes.Linear] as const) {
        for (const wrapS of [WrapModes.Repeat, WrapModes.MirroredRepeat, WrapModes.ClampToEdge]) {
          for (const wrapT of [WrapModes.Repeat, WrapModes.MirroredRepeat, WrapModes.ClampToEdge]) {
            const sampler = { minFilter, magFilter, wrapS, wrapT };
            keys.add(spatialSamplerKey(sampler));
            const gpu = spatialGpuSamplerDescriptor(sampler);
            expect(gpu.magFilter).toBe(magFilter === ScaleModes.Nearest ? 'nearest' : 'linear');
            expect(gpu.addressModeU).toBe(
              wrapS === WrapModes.Repeat ? 'repeat' : wrapS === WrapModes.MirroredRepeat ? 'mirror-repeat' : 'clamp-to-edge',
            );
            expect(gpu.addressModeV).toBe(
              wrapT === WrapModes.Repeat ? 'repeat' : wrapT === WrapModes.MirroredRepeat ? 'mirror-repeat' : 'clamp-to-edge',
            );
          }
        }
      }
    }

    expect(keys.size).toBe(108);
  });
  test('retains explicit material tables, sampler identities and borrowed lifetime', () => {
    const root = new Node3D();
    const geometry = createBox3D();
    const a = new BoundMaterial();
    const b = new BoundMaterial();
    root.addChild(new Mesh3D(geometry, a), new Mesh3D(geometry, a), new Mesh3D(geometry, b));
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    expect(prepared.layers).toHaveLength(2);
    const layer = prepared.layers.find(value => value.material === a)!;
    expect(layer.activeCount).toBe(2);
    expect(layer.textureBindings).toBe(a.bindings);
    a.opacity = 0.25;
    prepared.prepare();
    expect(layer.instanceData[15]).toBe(0.25);
    prepared.release();
    expect(a.destroyed).toBe(false);
    expect(b.destroyed).toBe(false);
    expect(a.bindings.textures.every(value => !value.destroyed)).toBe(true);
    root.destroy();
    a.destroy();
    b.destroy();
    geometry.destroy();

    for (const texture of [...a.bindings.textures, ...b.bindings.textures]) {
      texture.destroy();
    }
  });

  test('uses the deformed envelope for native instance visibility', () => {
    const root = new Node3D();
    const geometry = createBox3D();
    root.addChild(new ExtendedMesh(geometry));
    const prepared = SpatialPreparation.acquire(root);
    prepared.prepare();
    const sphere = prepared.layers[0]!.getInstanceWorldSphere(0, new Sphere3());
    expect(sphere.center.x).toBe(10);
    expect(sphere.radius).toBeCloseTo(Math.sqrt(3));
    prepared.release();
    root.destroy();
    geometry.destroy();
  });

  test('copies and validates shader attribute defaults', () => {
    const defaults = [1, 0, 0, 0];
    const shader = new SpatialShader({
      vertex: 'vertex',
      fragment: 'fragment',
      gpu: 'gpu',
      attributes: [{ location: 5, components: 4, defaultValue: defaults }],
    });
    defaults[0] = 9;
    expect(shader.attributes[0]!.defaultValue).toEqual([1, 0, 0, 0]);
    expect(() => new SpatialShader({ vertex: 'v', fragment: 'f', gpu: 'g', attributes: [{ location: 4, components: 4 }] })).toThrow(
      /attributes/,
    );
    shader.destroy();
  });
});
