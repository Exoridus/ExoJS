import { Color } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { Container, DataTexture, TextureFormat } from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import { TransportCapacityError, TransportGeometry, transportTableWidth } from '../../../src/lighting/2d/backends/transportGeometry';
import { TransportTextures } from '../../../src/lighting/2d/backends/transportTextures';
import type { Light } from '../../../src/lighting/2d/lights/Light';
import { LineLight } from '../../../src/lighting/2d/lights/LineLight';
import { PointLight } from '../../../src/lighting/2d/lights/PointLight';
import { SpotLight } from '../../../src/lighting/2d/lights/SpotLight';

const region = new Rectangle(-20, -20, 200, 160);
const source = (): Float32Array => new Float32Array([0, 0, 100, 0, 80, -40, 80, 160, -10, -10, 140, 120]);
const tables = (transport: TransportTextures) => [transport.segments, transport.emitters, transport.cells, transport.indices] as const;

const consume = (transport: TransportTextures): number => {
  let bytes = 0;

  for (const texture of tables(transport)) {
    const dirty = texture._consumeDirtyRegion();

    if (dirty !== null) {
      bytes += dirty.width * dirty.height * 16;
    }
  }

  return bytes;
};

/** A new owner cannot reuse any table, so its first build is the uncached reference. */
const compareFresh = (
  retained: TransportTextures,
  segments: Float32Array,
  count: number,
  lights: readonly Light[],
  bounds = region,
  cellSize = 10,
): void => {
  const fresh = new TransportTextures();

  try {
    fresh.build(segments, count, lights, bounds, cellSize);
    expect(retained.grid).toEqual(fresh.grid);
    expect(retained.counts).toEqual(fresh.counts);

    for (let index = 0; index < 4; index++) {
      const actual = tables(retained)[index]!;
      const expected = tables(fresh)[index]!;

      expect(actual.width).toBe(expected.width);
      expect(actual.height).toBeGreaterThanOrEqual(expected.height);
      expect(actual.buffer.slice(0, expected.buffer.length)).toEqual(expected.buffer);
    }
  } finally {
    fresh.destroy();
  }
};

describe('retained radiance transport', () => {
  test('exposes complete texture rows for empty, small and resized geometry tables', () => {
    const geometry = new TransportGeometry();
    const light = new PointLight().setPosition(25, 30);

    try {
      for (const count of [0, 1, 256, 257, 0]) {
        const segments = Float32Array.from({ length: count * 4 }, (_, index) => (index % 4 < 2 ? 10 : 20));

        for (const lightCount of [0, 1, 16, 85, 86, 0]) {
          geometry.build(
            segments,
            count,
            Array.from({ length: lightCount }, () => light),
            region,
            10,
          );

          const built = geometry.tables;

          for (const [data, width, height] of [
            [built.segments, transportTableWidth, built.segmentRows],
            [built.emitters, transportTableWidth, built.emitterRows],
            [built.cells, built.gridWidth, built.gridHeight],
            [built.indices, transportTableWidth, built.indexRows],
          ] as const) {
            const texture = new DataTexture({ width, height, format: TextureFormat.Rgba32F, data: data.subarray(0, width * height * 4) });

            expect(texture.buffer.length).toBe(width * height * 4);
            texture.destroy();
          }
        }
      }
    } finally {
      light.destroy();
    }
  });

  test('retains the index and all GPU tables for equal values in new input buffers', () => {
    const transport = new TransportTextures();
    const segments = source();
    const light = new PointLight({ color: new Color(120, 80, 240) }).setPosition(25, 30);

    transport.build(segments, 3, [light], region, 10);

    const identities = tables(transport);
    const versions = identities.map(texture => texture.version);
    const revision = transport.revision;

    expect(transport.indexRebuilt).toBe(true);
    expect(transport.tablesCommitted).toBe(4);
    expect(consume(transport)).toBe(transport.bytesCommitted);

    transport.build(segments.slice(), 3, [light], region.clone(), 10);

    expect(transport.indexRebuilt).toBe(false);
    expect(transport.tablesCommitted).toBe(0);
    expect(transport.bytesCommitted).toBe(0);
    expect(tables(transport)).toEqual(identities);
    expect(tables(transport).map(texture => texture.version)).toEqual(versions);
    expect(transport.revision).toBe(revision);
    expect(consume(transport)).toBe(0);
    compareFresh(transport, segments, 3, [light]);
    transport.destroy();
    light.destroy();
  });

  test('updates only emitter texels for live color, intensity and cone changes', () => {
    const transport = new TransportTextures();
    const segments = source();
    const light = new SpotLight({ color: new Color(120, 80, 240) }).setPosition(25, 30);
    const mutations = [
      (): void => {
        light.color.set(45, 220, 100);
      },
      (): void => {
        light.intensity *= 1.5;
      },
      (): void => {
        light.angle = 12;
        light.coneSoftness = 0.75;
      },
    ];

    transport.build(segments, 3, [light], region, 10);
    consume(transport);

    for (const mutate of mutations) {
      mutate();
      transport.build(segments, 3, [light], region, 10);

      expect(transport.indexRebuilt).toBe(false);
      expect(transport.tablesCommitted).toBe(1);
      expect(transport.bytesCommitted).toBeGreaterThan(0);
      expect(transport.bytesCommitted).toBeLessThanOrEqual(32);
      expect(transport.segments._consumeDirtyRegion()).toBeNull();
      expect(transport.cells._consumeDirtyRegion()).toBeNull();
      expect(transport.indices._consumeDirtyRegion()).toBeNull();
      expect(consume(transport)).toBe(transport.bytesCommitted);
      compareFresh(transport, segments, 3, [light]);
    }

    transport.destroy();
    light.destroy();
  });

  test('invalidates for in-place segments, camera movement, resolution and emitter footprints', () => {
    const transport = new TransportTextures();
    const segments = source();
    const bounds = region.clone();
    const parent = new Container();
    const light = new LineLight({ radius: 140, length: 60, softness: 0.7 }).setPosition(25, 30);
    let cellSize = 10;

    parent.addChild(light);

    const mutations = [
      (): void => {
        segments[0] = 0.0001;
      },
      (): void => {
        segments[4] = -30;
        segments[6] = 170;
      },
      (): void => {
        bounds.x -= 9;
        bounds.y += 15;
      },
      (): void => {
        bounds.width *= 1.4;
        bounds.height *= 0.85;
      },
      (): void => {
        cellSize = 6;
      },
      (): void => {
        parent.position.set(45, 20);
      },
      (): void => {
        parent.rotation = 35;
      },
      (): void => {
        light.length = 100;
        light.softness = 0.4;
      },
      (): void => {
        light.radius = 190;
      },
    ];

    transport.build(segments, 3, [light], bounds, cellSize);
    consume(transport);

    for (const mutate of mutations) {
      mutate();
      transport.build(segments, 3, [light], bounds, cellSize);

      expect(transport.indexRebuilt).toBe(true);
      expect(consume(transport)).toBe(transport.bytesCommitted);
      compareFresh(transport, segments, 3, [light], bounds, cellSize);
      transport.build(segments, 3, [light], bounds, cellSize);
      expect(transport.indexRebuilt).toBe(false);
      expect(transport.bytesCommitted).toBe(0);
    }

    transport.destroy();
    parent.destroy();
  });

  test('tracks light registration, enabled state, reordering and replacement by packed value', () => {
    const transport = new TransportTextures();
    const segments = source();
    const first = new PointLight({ color: Color.red }).setPosition(25, 30);
    const second = new PointLight({ color: Color.blue }).setPosition(90, 50);
    const lights: Light[] = [first, second];
    const mutations = [
      (): void => {
        lights.reverse();
      },
      (): void => {
        second.enabled = false;
      },
      (): void => {
        first.intensity = 0;
      },
      (): void => {
        second.enabled = true;
      },
      (): void => {
        first.intensity = 1;
      },
      (): void => {
        lights.pop();
      },
    ];

    transport.build(segments, 3, lights, region, 10);

    for (const mutate of mutations) {
      consume(transport);
      mutate();
      transport.build(segments, 3, lights, region, 10);

      expect(transport.indexRebuilt).toBe(true);
      expect(consume(transport)).toBe(transport.bytesCommitted);
      compareFresh(transport, segments, 3, lights);
    }

    transport.destroy();
    first.destroy();
    second.destroy();
  });

  test('uploads a row-spanning dirty rectangle and preserves unused retained capacity', () => {
    const transport = new TransportTextures();
    const segments = Float32Array.from({ length: 320 * 4 }, (_, index) => (index % 4 < 2 ? 10 : 20));

    transport.build(segments, 320, [], region, 10);
    consume(transport);
    segments[255 * 4] = 11;
    segments[256 * 4 + 1] = 12;
    transport.build(segments, 320, [], region, 10);

    const dirty = transport.segments._consumeDirtyRegion();

    expect(dirty).toMatchObject({ full: false, x: 0, y: 0, width: 256, height: 2 });
    compareFresh(transport, segments, 320, []);
    consume(transport);
    transport.build(segments, 1, [], region, 10);
    compareFresh(transport, segments, 1, []);
    transport.build(segments, 320, [], region, 10);
    compareFresh(transport, segments, 320, []);
    transport.destroy();
  });

  test('does not reuse partially written records after a failed capacity check', () => {
    const transport = new TransportTextures();
    const segments = source();
    const light = new PointLight({ radius: 100 }).setPosition(25, 30);

    transport.build(segments, 3, [light], region, 10);
    consume(transport);
    segments[0] = 17;

    const excessive = Array.from({ length: Math.floor((256 * 2048) / 3) + 1 }, () => light);

    expect(() => transport.build(segments, 3, excessive, region, 10)).toThrow(TransportCapacityError);
    transport.build(segments, 3, [light], region, 10);
    expect(transport.indexRebuilt).toBe(true);
    expect(consume(transport)).toBe(transport.bytesCommitted);
    compareFresh(transport, segments, 3, [light]);
    transport.destroy();
    light.destroy();
  });

  test('republishes every table after a texture retirement failure', () => {
    const transport = new TransportTextures();
    const segments = source();
    const light = new PointLight({ radius: 100 }).setPosition(25, 30);
    const bounds = region.clone();

    transport.build(segments, 3, [light], bounds, 10);
    consume(transport);

    const retired = transport.cells;

    retired.addDestroyListener(() => {
      throw new Error('Backend flush failed.');
    });
    bounds.width *= 2;
    segments[0] = 17;
    light.intensity = 0.6;
    expect(() => transport.build(segments, 3, [light], bounds, 10)).toThrow('Backend flush failed.');
    expect(retired.destroyed).toBe(true);
    transport.build(segments, 3, [light], bounds, 10);
    expect(transport.indexRebuilt).toBe(false);
    expect(transport.cells).not.toBe(retired);
    expect(tables(transport).every(texture => !texture.destroyed)).toBe(true);
    expect(transport.tablesCommitted).toBe(4);
    expect(consume(transport)).toBe(transport.bytesCommitted);
    compareFresh(transport, segments, 3, [light], bounds, 10);
    transport.build(segments, 3, [light], bounds, 10);
    expect(transport.bytesCommitted).toBe(0);
    transport.destroy();
    light.destroy();
  });

  test('replaces an externally destroyed table even when its packed inputs are unchanged', () => {
    const transport = new TransportTextures();
    const segments = source();

    transport.build(segments, 3, [], region, 10);
    consume(transport);

    for (const texture of tables(transport)) {
      texture.destroy();
      transport.build(segments, 3, [], region, 10);
      expect(transport.indexRebuilt).toBe(false);
      expect(tables(transport).every(held => !held.destroyed)).toBe(true);
      expect(transport.tablesCommitted).toBe(1);
      expect(consume(transport)).toBe(transport.bytesCommitted);
      compareFresh(transport, segments, 3, []);
    }

    transport.destroy();
  });
});
