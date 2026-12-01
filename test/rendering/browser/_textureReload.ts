import { TILE_TRANSFORM_IDENTITY, TileLayer, TileLayerNode, TileSet } from '@codexo/exojs/tilemap';
import { vi } from 'vitest';

import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#extensions/materialize';
import { Container } from '#rendering/Container';
import { Mesh } from '#rendering/mesh/Mesh';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';
import { ScaleModes } from '#rendering/types';
import { WidgetBackground } from '#ui/WidgetBackground';

import { makeTestCanvas } from './_backendSetup';
import { expectPixelNear, type RgbaTuple } from './_pixels';

export const TEXTURE_RELOAD_SURFACE_SIZE = 96;

const solidPng = async (color: string, size = 16): Promise<Blob> => {
  const canvas = makeTestCanvas(size);
  const context = canvas.getContext('2d')!;

  context.fillStyle = color;
  context.fillRect(0, 0, size, size);

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob === null ? reject(new Error('PNG encoding failed.')) : resolve(blob)), 'image/png');
  });
};

/** Run the same real loader/decode/replacement sequence on each renderer. */
export const verifyTextureReload = async (
  draw: (root: Container) => Promise<((x: number, y: number) => RgbaTuple) | null>,
): Promise<void> => {
  let response = await solidPng('#ff0000');
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(response));
  const loader = new Loader();

  materializeAssetTypes(loader, coreAssetTypes);

  const firstScope = loader.createScope();
  const secondScope = loader.createScope();
  const firstDescriptor = {
    type: Texture,
    source: '/texture-reload.png',
    textureOptions: { scaleMode: ScaleModes.Nearest, generateMipMap: false },
  };
  const secondDescriptor = {
    ...firstDescriptor,
    textureOptions: { scaleMode: ScaleModes.Linear, generateMipMap: false },
  };
  const first = firstScope.get(firstDescriptor);
  const second = secondScope.get(secondDescriptor);
  const root = new Container();
  const layers: TileLayer[] = [];

  const assertFrame = async (color: RgbaTuple): Promise<boolean> => {
    const read = await draw(root);

    if (read === null) {
      return false;
    }

    for (const [x, y] of [
      [12, 12],
      [36, 12],
      [12, 36],
      [36, 36],
      [60, 12],
      [84, 12],
      [60, 36],
      [84, 36],
      [12, 60],
      [36, 60],
    ] as const) {
      expectPixelNear(read(x, y), color);
    }

    expectPixelNear(read(92, 92), [0, 0, 0, 255]);

    return true;
  };

  try {
    await Promise.all([first.loaded, second.loaded]);
    expect(first).not.toBe(second);
    expect(first.source).toBe(second.source);
    expect(fetch).toHaveBeenCalledTimes(1);

    const original = first.source;
    const plainFirst = new Sprite(first).setPosition(4, 4);
    const plainSecond = new Sprite(second).setPosition(28, 4);
    const retained = new RetainedContainer().addChild(new Sprite(first).setPosition(4, 28));
    const cached = new Container().addChild(new Sprite(second).setPosition(28, 28));

    cached.cacheAsTexture = true;
    root.addChild(plainFirst, plainSecond, retained, cached);

    const image = new Container();
    const nineSlice = new Container();
    const region = new TextureRegion(first, { x: 4, y: 4, width: 8, height: 8 });

    new WidgetBackground(image, 0).apply({ kind: 'sprite', texture: second, fit: 'stretch' }, 16, 16);
    new WidgetBackground(nineSlice, 0).apply({ kind: 'nineSlice', texture: region, slices: 2 }, 16, 16);

    const mesh = new Mesh({
      vertices: new Float32Array([0, 0, 16, 0, 16, 16, 0, 16]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
      texture: second,
    });
    const repeating = new RepeatingSprite(region, { width: 16, height: 16, modeX: 'stretch', modeY: 'stretch' });
    const atlas = new TileSet({ name: 'atlas', texture: new TextureRegion(first), tileWidth: 16, tileHeight: 16, tileCount: 1 });
    const collection = new TileSet({ name: 'collection', tileImages: [new TextureRegion(second)], tileWidth: 16, tileHeight: 16 });

    const tileNode = (tileset: TileSet): TileLayerNode => {
      const layer = new TileLayer({ id: 1, name: 'tiles', width: 1, height: 1, tileWidth: 16, tileHeight: 16, tilesets: [tileset] });

      layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
      layers.push(layer);

      return new TileLayerNode(layer);
    };

    const caches = [cached];

    for (const [node, x, y] of [
      [image, 52, 4],
      [nineSlice, 76, 4],
      [mesh, 52, 28],
      [repeating, 76, 28],
      [tileNode(atlas), 4, 52],
      [tileNode(collection), 28, 52],
    ] as const) {
      const cache = new Container().addChild(new RetainedContainer().addChild(node));

      cache.setPosition(x, y);
      cache.cacheAsTexture = true;
      root.addChild(cache);
      caches.push(cache);
    }

    if (!(await assertFrame([255, 0, 0, 255])) || !(await assertFrame([255, 0, 0, 255]))) {
      return;
    }

    for (const cache of caches) {
      expect(cache._renderPlanGetCacheTexture()).not.toBeNull();
    }

    response = await solidPng('#00ff00');
    let finishFetch!: (value: Response) => void;
    const staged = new Promise<Response>(resolve => {
      finishFetch = resolve;
    });

    fetch.mockImplementationOnce(() => staged);
    const pending = loader.reload(firstDescriptor);

    try {
      if (!(await assertFrame([255, 0, 0, 255]))) {
        return;
      }
    } finally {
      finishFetch(new Response(response));
      await pending;
    }

    expect(plainFirst.texture).toBe(first);
    expect(plainSecond.texture).toBe(second);
    expect(first.source).toBe(second.source);
    expect(first.source).not.toBe(original);
    expect([first.scaleMode, second.scaleMode]).toEqual([ScaleModes.Nearest, ScaleModes.Linear]);

    if (!(await assertFrame([0, 255, 0, 255]))) {
      return;
    }

    const lastGood = first.source;

    response = new Blob(['invalid image data'], { type: 'image/png' });
    await expect(loader.reload(firstDescriptor)).rejects.toThrow();
    expect(first.source).toBe(lastGood);
    expect(second.source).toBe(lastGood);
    expect([first.ready, second.ready]).toEqual([true, true]);

    if (!(await assertFrame([0, 255, 0, 255]))) {
      return;
    }

    response = await solidPng('#ffffff', 8);
    await expect(loader.reload(firstDescriptor)).rejects.toThrow(/dimensions/);
    expect(first.source).toBe(lastGood);
    expect(second.source).toBe(lastGood);

    if (!(await assertFrame([0, 255, 0, 255]))) {
      return;
    }

    response = await solidPng('#ffffff');
    const observerFailure = new Error('Texture update observer failed.');

    const failUpdate = (): never => {
      second._removeUpdateListener(failUpdate);

      throw observerFailure;
    };

    second._addUpdateListener(failUpdate);

    try {
      await expect(loader.reload(firstDescriptor)).rejects.toBe(observerFailure);
    } finally {
      second._removeUpdateListener(failUpdate);
    }

    expect(first.source).toBe(lastGood);
    expect(second.source).toBe(lastGood);

    if (!(await assertFrame([0, 255, 0, 255]))) {
      return;
    }

    for (const cancel of [false, true]) {
      const controller = new AbortController();
      const cancellation = new Error('Reload requester cancelled during publication.');
      let acquiredDuringCommit: Texture | undefined;
      let attemptedAcquisition = false;

      const acquireDuringUpdate = (): void => {
        first._removeUpdateListener(acquireDuringUpdate);
        attemptedAcquisition = true;

        if (cancel) {
          controller.abort(cancellation);
        }

        acquiredDuringCommit = loader.get({ ...firstDescriptor });
      };

      first._addUpdateListener(acquireDuringUpdate);

      try {
        const reload = loader.reload(firstDescriptor, { signal: controller.signal });

        if (cancel) {
          await expect(reload).rejects.toBe(cancellation);
        } else {
          await expect(reload).rejects.toThrow(/reload/);
        }

        expect(attemptedAcquisition).toBe(true);
        expect(first.source).toBe(lastGood);
        expect(second.source).toBe(lastGood);

        if (!(await assertFrame([0, 255, 0, 255]))) {
          return;
        }

        expect(acquiredDuringCommit === undefined, 'commit-time acquisition must reject before a cohandle can escape').toBe(true);
      } finally {
        first._removeUpdateListener(acquireDuringUpdate);
        acquiredDuringCommit?.destroy();
      }
    }

    response = await solidPng('#0000ff');
    await secondScope.reload(secondDescriptor);

    if (!(await assertFrame([0, 0, 255, 255]))) {
      return;
    }

    firstScope.destroy();
    expect(second.ready).toBe(true);
    await assertFrame([0, 0, 255, 255]);
    expect(fetch).toHaveBeenCalledTimes(8);
  } finally {
    root.destroy();

    for (const layer of layers) {
      layer.destroy();
    }

    firstScope.destroy();
    secondScope.destroy();
    loader.destroy();
    first.destroy();
    second.destroy();
    fetch.mockRestore();
  }
};
