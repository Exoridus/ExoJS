import { Signal } from '@codexo/exojs';
import { Vector } from '@codexo/exojs/math';
import { type RenderTexture } from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { type RenderBackend, type RenderPassDescriptor } from '@codexo/exojs/rendering/sdk';
import { GpuField } from '@codexo/exojs/vfx';
import { describe, expect, test } from 'vitest';

import { SpatialFieldBinding } from '#rendering/3d/integration/SpatialFieldBinding';
import { SpatialPlane } from '#rendering/3d/integration/SpatialPlane';
import { Material3D } from '#rendering/3d/Material3D';

const backendFixture = (backendType: RenderBackendType) => {
  const surfaces: RenderTexture[] = [];
  const lost = new Signal();
  const restored = new Signal();
  const backend = {
    backendType,
    maxTextureSize: 4096,
    deviceLost: false,
    context: { isContextLost: () => false },
    onContextLost: lost,
    onContextRestored: restored,
    onDeviceLost: lost,
    onDeviceRestored: restored,
    getColorFormatCapabilities: () => ({ renderable: true, blendable: true, filterable: true, sampleCounts: [1] }),
    passCoordinator: {
      withChildPass: (descriptor: RenderPassDescriptor, body: () => void) => {
        surfaces.push(descriptor.target as RenderTexture);
        body();
      },
    },
  } as unknown as RenderBackend;

  return { backend, surfaces };
};

describe('borrowed native GPU field spatial presentation', () => {
  test.each([RenderBackendType.WebGl2, RenderBackendType.WebGpu])('follows ping-pong and native UV orientation on %s', type => {
    const { backend, surfaces } = backendFixture(type);
    const field = new GpuField({ width: 16, height: 16, bounds: { x: 10, y: 20, width: 40, height: 80 } });
    const material = new Material3D();
    const binding = new SpatialFieldBinding(field, material);
    const first = field.texture;
    const second = field.writeTexture;
    expect(binding.update(backend)).toBe(first);
    expect(material.sampleTexture).toBe(first);
    expect(surfaces).toEqual([first, second]);
    const version = material.version;
    binding.update(backend);
    expect(material.version).toBe(version);
    expect(surfaces).toHaveLength(2);
    field.swap();
    expect(binding.update(backend)).toBe(second);
    expect(material.sampleTexture).toBe(second);
    expect(surfaces).toHaveLength(2);
    const plane = new SpatialPlane('xz', 0.1);
    const point = plane.toSpatial({ x: 30, y: 40 });
    const uv = new Vector();
    expect(binding.toUv(point, plane, uv)).toBe(uv);
    expect(uv.x).toBe(0.5);
    expect(uv.y).toBe(type === RenderBackendType.WebGl2 ? 0.75 : 0.25);
    const source = { x: 0, y: 0, radius: 5 };
    binding.positionSource(point, plane, source);
    expect(source).toEqual({ x: 30, y: 40, radius: 5 });
    binding.destroy();
    expect(field.destroyed).toBe(false);
    expect(material.destroyed).toBe(false);
    expect(() => binding.update(backend)).toThrow('live');
    expect(() => binding.positionSource(point, plane, source)).toThrow('destroyed');
    material.destroy();
    expect(first.destroyed).toBe(false);
    field.destroy();
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(true);
  });

  test('rejects destroyed borrowed resources before material mutation', () => {
    const { backend } = backendFixture(RenderBackendType.WebGl2);
    const field = new GpuField({ width: 16, height: 16 });
    const material = new Material3D();
    const binding = new SpatialFieldBinding(field, material);
    field.destroy();
    const previous = material.sampleTexture;
    expect(() => binding.update(backend)).toThrow('live');
    expect(material.sampleTexture).toBe(previous);
    material.destroy();
  });
});
