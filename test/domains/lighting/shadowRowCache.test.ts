import { Color, Signal } from '@codexo/exojs';
import { Matrix, Rectangle } from '@codexo/exojs/math';
import { DataTexture, RenderPipeline, RenderTexture, Texture, TextureFormat } from '@codexo/exojs/rendering';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { FrameLightingBackend } from '../../../src/lighting/2d/backends/FrameLightingBackend';
import type { Lighting } from '../../../src/lighting/2d/Lighting';
import type { LightingHost } from '../../../src/lighting/2d/LightingHost';
import { LightmapLighting } from '../../../src/lighting/2d/LightmapLighting';
import { PointLight } from '../../../src/lighting/2d/lights/PointLight';
import { DirectionalLight } from '../../../src/lighting/2d/lights/DirectionalLight';

interface ShadowMaps {
  readonly _shadowMap: DataTexture<TextureFormat.Rgba32F>;
  readonly _sunShadowMap: DataTexture<TextureFormat.R32F>;
  readonly shadowRowsRebuilt: number;
  readonly shadowBytesUploaded: number;
}

const fakeApp = (): LightingHost => {
  const view = {
    center: { x: 32, y: 32 },
    width: 64,
    height: 64,
    rotation: 0,
    getBounds: (): Rectangle => new Rectangle(view.center.x - view.width / 2, view.center.y - view.height / 2, view.width, view.height),
    getTransform: (): Matrix => new Matrix(),
    getInverseTransform: (): Matrix => new Matrix(),
  };

  return {
    framePasses: new RenderPipeline(),
    frameTexture: new RenderTexture(64, 64),
    onResize: new Signal(),
    rendering: {
      supportsColorFormat: (format: TextureFormat): boolean => format === TextureFormat.Rgba8 || format === TextureFormat.Rgba16F,
      view,
    },
    width: 64,
    height: 64,
  } as unknown as LightingHost;
};

/** One light's whole polar row: four floats per texel. */
const polarRow = (map: DataTexture<TextureFormat.Rgba32F>, row: number): Float32Array =>
  map.buffer.subarray(row * map.width * 4, (row + 1) * map.width * 4);

const mapsOf = (lighting: Lighting): ShadowMaps => lighting.backend as FrameLightingBackend as unknown as ShadowMaps;

const addWall = (lighting: Lighting, x: () => number = () => 40): void => {
  lighting.occludeFrom({
    collect(_bounds, out): void {
      out.addSegment(x(), 0, x(), 64);
    },
  });
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('lightmap shadow row cache', () => {
  test('only rebuilds rows in reach of the old or new wall, including consecutive edits', () => {
    const lighting = new LightmapLighting(fakeApp());
    let wallX = 12;

    for (const x of [8, 24, 56]) {
      lighting.add(new PointLight({ radius: 10 })).setPosition(x, 32);
    }

    addWall(lighting, () => wallX);
    lighting.update();
    const maps = mapsOf(lighting);
    const clear = polarRow(maps._shadowMap, 2).slice();

    for (const x of [20, 12]) {
      wallX = x;
      lighting.update();
      expect(maps.shadowRowsRebuilt).toBe(2);
      expect(maps.shadowBytesUploaded).toBe(2 * clear.byteLength);
      expect(polarRow(maps._shadowMap, x === 20 ? 0 : 1)).toEqual(clear);
      expect(polarRow(maps._shadowMap, x === 20 ? 1 : 0)).not.toEqual(clear);
    }

    wallX = 52;
    lighting.update();
    expect(polarRow(maps._shadowMap, 2)).not.toEqual(clear);
    lighting.destroy();
  });

  test('retries every uncommitted row after an interrupted geometry update', () => {
    const lighting = new LightmapLighting(fakeApp());
    let wallX = 40;

    lighting.add(new PointLight({ radius: 48 })).setPosition(16, 32);
    const second = lighting.add(new PointLight({ radius: 48 })).setPosition(48, 32);

    addWall(lighting, () => wallX);
    lighting.update();

    const maps = mapsOf(lighting);
    const before = polarRow(maps._shadowMap, 1).slice();

    wallX = 44;
    vi.spyOn(second, 'getWorldDirection').mockImplementationOnce(() => {
      throw new Error('interrupted');
    });
    expect(() => lighting.update()).toThrow('interrupted');

    lighting.update();
    expect(polarRow(maps._shadowMap, 1)).not.toEqual(before);
    expect(maps.shadowBytesUploaded).toBe(2 * before.byteLength);
    lighting.destroy();
  });

  test('resolves the shared plain batch once per publish across cookie changes', () => {
    const lighting = new LightmapLighting(fakeApp());
    const cookie = Texture.fromColor(Color.white, 1);
    const backend = lighting.backend as unknown as { _lightBatch(cookie: Texture): unknown };
    const batch = vi.spyOn(backend, '_lightBatch');

    lighting.add(new PointLight());
    const middle = lighting.add(new PointLight({ cookie }));
    lighting.add(new PointLight());
    lighting.update();
    expect(batch).toHaveBeenCalledTimes(2);
    batch.mockClear();
    middle.cookie = null;
    lighting.update();
    expect(batch).toHaveBeenCalledTimes(1);
    lighting.destroy();
    cookie.destroy();
  });

  test('reuses a point row when only its shading properties change', () => {
    const lighting = new LightmapLighting(fakeApp(), { ambient: Color.black });
    const light = lighting.add(new PointLight({ radius: 48 })).setPosition(32, 32);

    addWall(lighting);
    lighting.update();

    const row = polarRow(mapsOf(lighting)._shadowMap, 0);
    const cookie = Texture.fromColor(Color.white, 1);
    const commit = vi.spyOn(DataTexture.prototype, 'commit');
    const commitRect = vi.spyOn(DataTexture.prototype, 'commitRect');

    row.fill(-7);
    light.color = Color.red.clone();
    light.intensity = 2;
    light.softness = 0.8;
    light.height = 96;
    light.cookie = cookie;
    lighting.update();

    expect(row.every(value => value === -7)).toBe(true);
    expect(commit).not.toHaveBeenCalled();
    expect(commitRect).not.toHaveBeenCalled();
    expect(mapsOf(lighting).shadowRowsRebuilt).toBe(0);
    expect(mapsOf(lighting).shadowBytesUploaded).toBe(0);

    lighting.destroy();
    cookie.destroy();
  });

  test('rebuilds only the point row whose position, axis or radius changed', () => {
    const lighting = new LightmapLighting(fakeApp(), { ambient: Color.black });
    const first = lighting.add(new PointLight({ radius: 48 })).setPosition(16, 32);

    lighting.add(new PointLight({ radius: 48 })).setPosition(48, 32);
    addWall(lighting);
    lighting.update();

    const shadowMap = mapsOf(lighting)._shadowMap;
    const firstRow = polarRow(shadowMap, 0);
    const secondRow = polarRow(shadowMap, 1);
    const commit = vi.spyOn(DataTexture.prototype, 'commit');
    const commitRect = vi.spyOn(DataTexture.prototype, 'commitRect');

    const mutations = [
      (): void => {
        first.x += 1;
      },
      (): void => {
        first.rotation += 15;
      },
      (): void => {
        first.radius += 1;
      },
    ];

    for (const mutate of mutations) {
      firstRow.fill(-7);
      secondRow.fill(-9);
      commitRect.mockClear();
      mutate();
      lighting.update();

      expect(firstRow.some(value => value !== -7)).toBe(true);
      expect(secondRow.every(value => value === -9)).toBe(true);
      expect(commit).not.toHaveBeenCalled();
      expect(commitRect).toHaveBeenCalledExactlyOnceWith(0, 0, shadowMap.width, 1);
      expect(mapsOf(lighting).shadowRowsRebuilt).toBe(1);
      expect(mapsOf(lighting).shadowBytesUploaded).toBe(shadowMap.width * 4 * Float32Array.BYTES_PER_ELEMENT);
    }

    lighting.destroy();
  });

  test('reuses the moving light row view until its atlas grows', () => {
    const lighting = new LightmapLighting(fakeApp());
    const light = lighting.add(new PointLight({ radius: 48 })).setPosition(32, 32);

    addWall(lighting);
    lighting.update();

    const original = mapsOf(lighting)._shadowMap;
    const slice = vi.spyOn(original.buffer, 'subarray');

    light.x++;
    lighting.update();
    expect(slice).not.toHaveBeenCalled();

    lighting.add(new PointLight({ radius: 48 })).setPosition(48, 32);
    lighting.update();

    const grown = mapsOf(lighting)._shadowMap;

    expect(grown).not.toBe(original);
    expect(polarRow(grown, 0).some(value => value > 0 && value < 1)).toBe(true);
    lighting.destroy();
  });

  test('invalidates cached rows when collected segment contents change', () => {
    const lighting = new LightmapLighting(fakeApp(), { ambient: Color.black });
    let wallX = 40;

    lighting.add(new PointLight({ radius: 48 })).setPosition(32, 32);
    addWall(lighting, () => wallX);
    lighting.update();

    const shadowMap = mapsOf(lighting)._shadowMap;
    const row = polarRow(shadowMap, 0);
    const commitRect = vi.spyOn(DataTexture.prototype, 'commitRect');

    row.fill(-7);
    wallX = 44;
    lighting.update();

    expect(row.some(value => value !== -7)).toBe(true);
    expect(commitRect).toHaveBeenCalledWith(0, 0, shadowMap.width, 1);

    lighting.destroy();
  });

  test('rebuilds a row when disabling another light moves its atlas slot', () => {
    const lighting = new LightmapLighting(fakeApp(), { ambient: Color.black });
    const first = lighting.add(new PointLight({ radius: 48 })).setPosition(16, 32);

    lighting.add(new PointLight({ radius: 48 })).setPosition(48, 32);
    addWall(lighting);
    lighting.update();

    const shadowMap = mapsOf(lighting)._shadowMap;
    const firstRow = polarRow(shadowMap, 0);
    const commitRect = vi.spyOn(DataTexture.prototype, 'commitRect');

    firstRow.fill(-7);
    first.enabled = false;
    lighting.update();

    expect(firstRow.some(value => value !== -7)).toBe(true);
    expect(commitRect).toHaveBeenCalledWith(0, 0, shadowMap.width, 1);

    lighting.destroy();
  });

  test('reuses sun rows until their direction or view geometry changes', () => {
    const app = fakeApp();
    const lighting = new LightmapLighting(app, { ambient: Color.black });
    const sun = lighting.add(new DirectionalLight());

    addWall(lighting);
    lighting.update();

    const shadowMap = mapsOf(lighting)._sunShadowMap;
    const row = shadowMap.buffer.subarray(0, shadowMap.width);

    row.fill(-7);
    lighting.update();
    expect(row.every(value => value === -7)).toBe(true);

    sun.rotation = 15;
    lighting.update();
    expect(row.some(value => value !== -7)).toBe(true);

    row.fill(-9);
    app.rendering.view.center.x += 1;
    lighting.update();
    expect(row.some(value => value !== -9)).toBe(true);

    lighting.destroy();
  });

  test('a destroyed cookie texture no longer pins its light batch', () => {
    const lighting = new LightmapLighting(fakeApp(), { ambient: Color.black });
    const backend = lighting.backend as unknown as {
      _lightBatch: (cookie: Texture) => unknown;
      _lightBatches: Map<Texture, unknown>;
    };
    const first = Texture.fromColor(Color.white, 1);
    const second = Texture.fromColor(Color.red, 1);

    backend._lightBatch(first);
    first.destroy();
    backend._lightBatch(second);

    expect([...backend._lightBatches.keys()]).toEqual([second]);

    lighting.destroy();
    second.destroy();
  });

  test('the normals debug view shows the placeholder transparent texture while no surface is registered', () => {
    const lighting = new LightmapLighting(fakeApp(), { ambient: Color.black });
    const backend = lighting.backend as unknown as {
      _compositeMaterial: { setTexture: (name: string, texture: Texture) => void };
      _normalTarget: Texture;
    };
    const setTexture = vi.spyOn(backend._compositeMaterial, 'setTexture');

    lighting.debug = 'normals';
    lighting.update();

    const lightBindings = setTexture.mock.calls.filter(([name]) => name === 'u_light').map(([, texture]) => texture);

    expect(lightBindings.length).toBeGreaterThan(0);
    expect(lightBindings.every(texture => texture !== backend._normalTarget)).toBe(true);

    lighting.destroy();
  });
});
