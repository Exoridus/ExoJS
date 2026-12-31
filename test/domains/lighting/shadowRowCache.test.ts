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

import { captureLightingPass, shadowAtlas } from './framePassProbe';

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
    const app = fakeApp();
    const lighting = new LightmapLighting(app);
    let wallX = 12;

    for (const x of [8, 24, 56]) {
      lighting.add(new PointLight({ radius: 10 })).setPosition(x, 32);
    }

    addWall(lighting, () => wallX);
    lighting.update();
    const backend = lighting.backend as FrameLightingBackend;
    const atlas = shadowAtlas(app.framePasses, TextureFormat.Rgba32F);
    const clear = polarRow(atlas, 2).slice();

    for (const x of [20, 12]) {
      wallX = x;
      lighting.update();
      expect(backend.shadowRowsRebuilt).toBe(2);
      expect(backend.shadowBytesUploaded).toBe(2 * clear.byteLength);
      expect(polarRow(atlas, x === 20 ? 0 : 1)).toEqual(clear);
      expect(polarRow(atlas, x === 20 ? 1 : 0)).not.toEqual(clear);
    }

    wallX = 52;
    lighting.update();
    expect(polarRow(atlas, 2)).not.toEqual(clear);
    lighting.destroy();
  });

  test('retries every uncommitted row after an interrupted geometry update', () => {
    const app = fakeApp();
    const lighting = new LightmapLighting(app);
    let wallX = 40;

    lighting.add(new PointLight({ radius: 48 })).setPosition(16, 32);
    const second = lighting.add(new PointLight({ radius: 48 })).setPosition(48, 32);

    addWall(lighting, () => wallX);
    lighting.update();

    const backend = lighting.backend as FrameLightingBackend;
    const atlas = shadowAtlas(app.framePasses, TextureFormat.Rgba32F);
    const before = polarRow(atlas, 1).slice();

    wallX = 44;
    vi.spyOn(second, 'getWorldDirection').mockImplementationOnce(() => {
      throw new Error('interrupted');
    });
    expect(() => lighting.update()).toThrow('interrupted');

    lighting.update();
    expect(polarRow(atlas, 1)).not.toEqual(before);
    expect(backend.shadowBytesUploaded).toBe(2 * before.byteLength);
    lighting.destroy();
  });

  test('resolves the shared plain batch once per publish across cookie changes', () => {
    const app = fakeApp();
    const lighting = new LightmapLighting(app);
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
    const app = fakeApp();
    const lighting = new LightmapLighting(app, { ambient: Color.black });
    const light = lighting.add(new PointLight({ radius: 48 })).setPosition(32, 32);

    addWall(lighting);
    lighting.update();

    const row = polarRow(shadowAtlas(app.framePasses, TextureFormat.Rgba32F), 0);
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
    expect((lighting.backend as FrameLightingBackend).shadowRowsRebuilt).toBe(0);
    expect((lighting.backend as FrameLightingBackend).shadowBytesUploaded).toBe(0);

    lighting.destroy();
    cookie.destroy();
  });

  test('rebuilds only the point row whose position, axis or radius changed', () => {
    const app = fakeApp();
    const lighting = new LightmapLighting(app, { ambient: Color.black });
    const first = lighting.add(new PointLight({ radius: 48 })).setPosition(16, 32);

    lighting.add(new PointLight({ radius: 48 })).setPosition(48, 32);
    addWall(lighting);
    lighting.update();

    const shadowMap = shadowAtlas(app.framePasses, TextureFormat.Rgba32F);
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
      expect((lighting.backend as FrameLightingBackend).shadowRowsRebuilt).toBe(1);
      expect((lighting.backend as FrameLightingBackend).shadowBytesUploaded).toBe(shadowMap.width * 4 * Float32Array.BYTES_PER_ELEMENT);
    }

    lighting.destroy();
  });

  test('reuses the moving light row view until its atlas grows', () => {
    const app = fakeApp();
    const lighting = new LightmapLighting(app);
    const light = lighting.add(new PointLight({ radius: 48 })).setPosition(32, 32);

    addWall(lighting);
    lighting.update();

    const original = shadowAtlas(app.framePasses, TextureFormat.Rgba32F);
    const slice = vi.spyOn(original.buffer, 'subarray');

    light.x++;
    lighting.update();
    expect(slice).not.toHaveBeenCalled();

    lighting.add(new PointLight({ radius: 48 })).setPosition(48, 32);
    lighting.update();

    const grown = shadowAtlas(app.framePasses, TextureFormat.Rgba32F);

    expect(grown).not.toBe(original);
    expect(polarRow(grown, 0).some(value => value > 0 && value < 1)).toBe(true);
    lighting.destroy();
  });

  test('invalidates cached rows when collected segment contents change', () => {
    const app = fakeApp();
    const lighting = new LightmapLighting(app, { ambient: Color.black });
    let wallX = 40;

    lighting.add(new PointLight({ radius: 48 })).setPosition(32, 32);
    addWall(lighting, () => wallX);
    lighting.update();

    const shadowMap = shadowAtlas(app.framePasses, TextureFormat.Rgba32F);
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
    const app = fakeApp();
    const lighting = new LightmapLighting(app, { ambient: Color.black });
    const first = lighting.add(new PointLight({ radius: 48 })).setPosition(16, 32);

    lighting.add(new PointLight({ radius: 48 })).setPosition(48, 32);
    addWall(lighting);
    lighting.update();

    const shadowMap = shadowAtlas(app.framePasses, TextureFormat.Rgba32F);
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

    const shadowMap = shadowAtlas(app.framePasses, TextureFormat.R32F);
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
    const app = fakeApp();
    const lighting = new LightmapLighting(app, { ambient: Color.black });
    const first = Texture.fromColor(Color.white, 1);
    const second = Texture.fromColor(Color.red, 1);
    const light = lighting.add(new PointLight({ cookie: first }));

    lighting.update();

    const [original] = captureLightingPass(app.framePasses, 'accumulate').batches;
    const released = vi.fn();

    expect(original!.material!.textures['u_cookie']).toBe(first);
    original!.material!.onDispose(released);
    light.cookie = second;
    first.destroy();
    lighting.update();

    const { batches } = captureLightingPass(app.framePasses, 'accumulate');

    expect(released).toHaveBeenCalledOnce();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.material!.textures['u_cookie']).toBe(second);

    lighting.destroy();
    second.destroy();
  });

  test('the normals debug view shows the placeholder transparent texture while no surface is registered', () => {
    const app = fakeApp();
    const lighting = new LightmapLighting(app, { ambient: Color.black });
    lighting.add(new PointLight());
    lighting.debug = 'normals';
    lighting.update();

    const [composite] = captureLightingPass(app.framePasses, 'composite').batches;
    const [light] = captureLightingPass(app.framePasses, 'accumulate').batches;
    const placeholder = composite!.material!.textures['u_light'];

    expect(placeholder).toBeInstanceOf(Texture);
    expect(placeholder).not.toBeInstanceOf(RenderTexture);
    expect(placeholder).toBe(light!.material!.textures['u_normal']);

    lighting.destroy();
  });
});
