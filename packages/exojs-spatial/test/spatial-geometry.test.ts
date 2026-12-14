import { describe, expect, test } from 'vitest';

import { Geometry3D } from '#Geometry3D';
import {
  createArchBridge3D,
  createBox3D,
  createCylinder3D,
  createQuad3D,
  createSphere3D,
  createTerrainGrid3D,
  createTorus3D,
} from '#geometryPrimitives';
import { Vector3 } from '#math/Vector3';
import { TextureArray3D } from '#TextureArray3D';

const factories = [
  () => createBox3D(),
  () => createQuad3D(),
  () => createCylinder3D(),
  () => createSphere3D(),
  () => createTorus3D(),
  () => createTerrainGrid3D(4, 4, 3, 3, () => 0),
];

describe('indexed native spatial geometry', () => {
  test.each(factories)('outward winding agrees with independent geometric normals %#', make => {
    const geometry = make();
    const vertices = geometry.vertices;
    const indices = geometry.indices;
    let triangles = 0;

    for (let index = 0; index < indices.length; index += 3) {
      const a = indices[index]! * 12;
      const b = indices[index + 1]! * 12;
      const c = indices[index + 2]! * 12;
      const ab = new Vector3(vertices[b]! - vertices[a]!, vertices[b + 1]! - vertices[a + 1]!, vertices[b + 2]! - vertices[a + 2]!);
      const ac = new Vector3(vertices[c]! - vertices[a]!, vertices[c + 1]! - vertices[a + 1]!, vertices[c + 2]! - vertices[a + 2]!);
      const normal = ab.cross(ac);

      if (normal.length < 1e-8) {
        continue;
      }

      const reference = new Vector3(
        vertices[a + 3]! + vertices[b + 3]! + vertices[c + 3]!,
        vertices[a + 4]! + vertices[b + 4]! + vertices[c + 4]!,
        vertices[a + 5]! + vertices[b + 5]! + vertices[c + 5]!,
      );
      expect(normal.dot(reference), `${geometry.label}, triangle ${index / 3}`).toBeGreaterThan(0);
      triangles++;
    }

    expect(triangles).toBeGreaterThan(0);
    geometry.destroy();
  });

  test('empty geometry is valid and invalid edits fail atomically', () => {
    const empty = new Geometry3D(new Float32Array(), new Uint16Array());
    expect(empty.localBounds.empty).toBe(true);
    expect(empty.boundingRadius).toBe(0);
    const geometry = createQuad3D();
    const previous = geometry.vertices;
    const version = geometry.version;
    expect(() => geometry.update(new Float32Array(2))).toThrow();
    expect(() => geometry.update(previous, new Uint16Array([0, 1, 200]))).toThrow();
    expect(geometry.vertices).toBe(previous);
    expect(geometry.version).toBe(version);
    geometry.destroy();
    expect(() => geometry.update()).toThrow();
  });

  test('dynamic positions refresh bounds, radius and resource observers', () => {
    const geometry = createQuad3D();
    let changed = 0;
    geometry.onChanged.add(() => {
      changed++;
    });
    geometry.vertices[0] = -9;
    geometry.update();
    expect(geometry.localBounds.min.x).toBe(-9);
    expect(geometry.boundingRadius).toBeGreaterThanOrEqual(9);
    expect(changed).toBe(1);
  });

  test('custom attribute layout preserves built-ins and rejects collisions', () => {
    const vertices = new Float32Array(3 * 14);
    const geometry = new Geometry3D(vertices, new Uint16Array([0, 1, 2]), 'custom', {
      stride: 56,
      attributes: [{ location: 5, offset: 48, components: 2 }],
    });
    expect(geometry.vertexCount).toBe(3);
    expect(geometry.stride).toBe(56);
    expect(geometry.attributes[0]!.location).toBe(5);
    expect(
      () => new Geometry3D(vertices, new Uint16Array(), '', { stride: 56, attributes: [{ location: 4, offset: 48, components: 2 }] }),
    ).toThrow();
    expect(
      () => new Geometry3D(vertices, new Uint16Array(), '', { stride: 56, attributes: [{ location: 5, offset: 52, components: 2 }] }),
    ).toThrow();
  });

  test.each([NaN, Infinity, -1, 0])('rejects invalid dimensions before generating vertices %s', value => {
    expect(() => createBox3D(value)).toThrow();
    expect(() => createSphere3D(value)).toThrow();
  });

  test.each([0, 1, 2.5, Infinity, 10_000])('rejects invalid tessellation before loops %s', value => {
    expect(() => createSphere3D(1, value)).toThrow();
    expect(() => createCylinder3D(1, 1, 1, value)).toThrow();
  });

  test('bridge has genuine elevated deck and a traversable opening', () => {
    const bridge = createArchBridge3D();
    expect(bridge.localBounds.max.y).toBeGreaterThan(2);
    expect(bridge.localBounds.min.x).toBeLessThan(-4);
    expect(() => createArchBridge3D(8, 2, 1, 2)).toThrow();
  });

  test('destruction informs every GPU owner despite a throwing subscriber', () => {
    const geometry = createBox3D();
    let second = false;
    geometry.onDestroy.add(() => {
      throw new Error('consumer');
    });
    geometry.onDestroy.add(() => {
      second = true;
    });
    expect(() => geometry.destroy()).toThrow('consumer');
    expect(second).toBe(true);
    expect(geometry.destroyed).toBe(true);
    expect(() => geometry.destroy()).not.toThrow();
  });
});

describe('native texture array interpretation', () => {
  test('converts sRGB straight RGBA to linear premultiplied bytes', () => {
    const array = new TextureArray3D(1, 1, [new Uint8Array([128, 255, 0, 128])]);
    expect(Array.from(array.layers[0]!)).toEqual([28, 128, 0, 128]);
    array.updateLayer(0, new Uint8Array([255, 255, 255, 0]));
    expect(Array.from(array.layers[0]!)).toEqual([0, 0, 0, 0]);
  });
  test('copies caller bytes and supports explicit already-linear payloads', () => {
    const bytes = new Uint8Array([20, 40, 60, 128]);
    const array = new TextureArray3D(1, 1, [bytes], { colorSpace: 'linear', alphaMode: 'premultiplied' });
    bytes.fill(0);
    expect(Array.from(array.layers[0]!)).toEqual([20, 40, 60, 128]);
    expect(() => array.updateLayer(1, bytes)).toThrow();
    array.destroy();
    expect(() => array.updateLayer(0, bytes)).toThrow();
  });
});
