import { Vector3 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { Geometry3D } from '#rendering/3d/Geometry3D';
import {
  createArchBridge3D,
  createBox3D,
  createCylinder3D,
  createQuad3D,
  createSphere3D,
  createTerrainGrid3D,
  createTorus3D,
} from '#rendering/3d/geometryPrimitives';
import { TextureArray3D } from '#rendering/3d/TextureArray3D';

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

  test('fused validation rejects non-finite attributes across all slots and preserves prior bounds on failed update', () => {
    const base = new Float32Array(3 * 18);
    base.set([1, 2, 3]);
    base.set([-4, 5, -6], 18);
    base.set([0, -2, 1], 36);
    const indices = new Uint16Array([0, 1, 2]);
    const layout = {
      stride: 72,
      attributes: [
        { location: 5, components: 4 as const, offset: 48 },
        { location: 6, components: 2 as const, offset: 64 },
      ],
    };

    for (const badValue of [NaN, Infinity, -Infinity]) {
      for (const badOffset of [0, 1, 2, 3, 17, 18, 35, 36, 53]) {
        const corrupted = base.slice();
        corrupted[badOffset] = badValue;
        expect(() => new Geometry3D(corrupted, indices, 'bad-attr', layout)).toThrow(RangeError);
      }
    }

    const geometry = new Geometry3D(base, indices, 'atomic-bounds', layout);

    try {
      const priorMin = geometry.localBounds.min.clone();
      const priorMax = geometry.localBounds.max.clone();
      const priorRadius = geometry.boundingRadius;
      const priorVersion = geometry.version;
      let changed = 0;
      geometry.onChanged.add(() => {
        changed++;
      });

      const badTail = base.slice();
      badTail[0] = 999;
      badTail[53] = NaN;
      expect(() => geometry.update(badTail, indices)).toThrow(RangeError);
      expect(geometry.vertices).toBe(base);
      expect(geometry.localBounds.min).toEqual(priorMin);
      expect(geometry.localBounds.max).toEqual(priorMax);
      expect(geometry.boundingRadius).toBe(priorRadius);
      expect(geometry.version).toBe(priorVersion);
      expect(changed).toBe(0);

      const shifted = base.slice();
      shifted[0] = 500;
      expect(() => geometry.update(shifted, new Uint16Array([0, 1, 9]))).toThrow(RangeError);
      expect(geometry.vertices).toBe(base);
      expect(geometry.localBounds.max).toEqual(priorMax);
      expect(geometry.boundingRadius).toBe(priorRadius);
      expect(geometry.version).toBe(priorVersion);
      expect(changed).toBe(0);
    } finally {
      geometry.destroy();
    }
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

  test.each([
    [0, 0, 0],
    [1, 1, 1],
    [3, 4, 0],
    [3.4028234663852886e38, 3.4028234663852886e38, 3.4028234663852886e38],
    [2 ** -149, 2 ** -149, 2 ** -149],
    [3.4028234663852886e38, 2 ** -149, -3.4028234663852886e38],
    [1e-30, -1e-30, 1e-30],
    [1e30, -1e30, 1e30],
    [0.33333334, 0.1, -0.7],
  ])('radius encloses the exact squared Float32 position (%s, %s, %s)', (x, y, z) => {
    const vertices = new Float32Array(12);
    vertices.set([x, y, z]);
    const geometry = new Geometry3D(vertices, new Uint16Array());

    try {
      const radius = geometry.boundingRadius;
      const point = [vertices[0]!, vertices[1]!, vertices[2]!];
      const bits = new DataView(new ArrayBuffer(8));
      // Compare exact binary rational squares, independently of floating norm rounding.
      const terms = [radius, ...point].map(value => {
        bits.setFloat64(0, Math.abs(value));
        const encoded = bits.getBigUint64(0);
        const field = Number((encoded >> 52n) & 2047n);
        const significand = (encoded & ((1n << 52n) - 1n)) | (field === 0 ? 0n : 1n << 52n);

        return { square: significand * significand, exponent: 2 * (field === 0 ? -1074 : field - 1075) };
      });
      const exponent = Math.min(...terms.map(term => term.exponent));
      const exact = terms.map(term => term.square << BigInt(term.exponent - exponent));
      expect(Number.isFinite(radius)).toBe(true);
      expect(exact[0]!).toBeGreaterThanOrEqual(exact[1]! + exact[2]! + exact[3]!);
      expect(radius).toBeLessThanOrEqual(Math.hypot(...point) * (1 + 8 * Number.EPSILON));
    } finally {
      geometry.destroy();
    }
  });

  test('custom-stride position edits shrink bounds without treating extra attributes as positions', () => {
    const vertices = new Float32Array(3 * 18);
    vertices.set([3, 4, 0]);
    vertices.set([-4.5, 0, 0], 18);
    vertices.set([1, 1, 1], 36);
    vertices.fill(1e30, 12, 18);
    const geometry = new Geometry3D(vertices, new Uint16Array([0, 1, 2]), 'extended', {
      stride: 72,
      attributes: [
        { location: 5, components: 4, offset: 48 },
        { location: 6, components: 2, offset: 64 },
      ],
    });
    let changed = 0;
    geometry.onChanged.add(() => {
      changed++;
    });

    try {
      expect(geometry.boundingRadius).toBeGreaterThanOrEqual(5);
      expect(geometry.boundingRadius).toBeLessThan(5.000000000001);
      expect(geometry.localBounds.min.x).toBe(-4.5);

      for (let offset = 0; offset < vertices.length; offset += 18) {
        vertices.fill(0, offset, offset + 3);
      }

      geometry.update();
      expect(geometry.vertices).toBe(vertices);
      expect(geometry.boundingRadius).toBe(0);
      expect(geometry.localBounds.min).toEqual(new Vector3());
      expect(geometry.localBounds.max).toEqual(new Vector3());
      expect(geometry.version).toBe(2);
      expect(changed).toBe(1);
    } finally {
      geometry.destroy();
    }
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
