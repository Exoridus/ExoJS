import { TILE_TRANSFORM_IDENTITY, TileLayer, TileLayerNode, TileSet } from '@codexo/exojs/tilemap';
import { vi } from 'vitest';

import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { Signal } from '#core/Signal';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { Container } from '#rendering/Container';
import { Mesh } from '#rendering/mesh/Mesh';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';
import { ScaleModes } from '#rendering/types';
import { WidgetBackground } from '#ui/WidgetBackground';

import { makeTestCanvas } from './_backendSetup';
import { expectPixelNear, type RgbaTuple } from './_pixels';

export const TEXTURE_RELOAD_SURFACE_SIZE = 96;

/** Pixel-only canvas and frame updates must refresh every rasterized ancestor. */
export const verifyTexturePixelUpdates = async (
  draw: (root: Container) => Promise<((x: number, y: number) => RgbaTuple) | null>,
): Promise<void> => {
  for (const animated of [false, true]) {
    const source = makeTestCanvas(16);
    const context = source.getContext('2d')!;
    const onFrame = new Signal();
    const provider = {
      width: 16,
      height: 16,
      image: source,
      revision: 0,
      onFrame,
      destroy: () => onFrame.destroy(),
    };
    context.fillStyle = '#ff0000';
    context.fillRect(0, 0, 16, 16);
    const texture = animated ? new Texture(null)._attachFrameSource(provider, true) : new Texture(source);
    const root = new Container();
    const outer = new Container();
    const inner = new Container();
    const retained = new RetainedContainer();
    const sprite = new Sprite(texture);
    const nineSlice = new NineSliceSprite(texture, { slices: 4, width: 16, height: 16 });
    const layers: TileLayer[] = [];
    const tileNodes: TileLayerNode[] = [];
    nineSlice.setPosition(24, 0);
    retained.addChild(sprite, nineSlice);

    for (const [tileset, x] of [
      [new TileSet({ name: 'atlas', texture: new TextureRegion(texture), tileWidth: 16, tileHeight: 16, tileCount: 1 }), 48],
      [new TileSet({ name: 'collection', tileImages: [new TextureRegion(texture)], tileWidth: 16, tileHeight: 16 }), 72],
    ] as const) {
      const layer = new TileLayer({
        id: 1,
        name: 'tiles',
        width: 1,
        height: 1,
        tileWidth: 16,
        tileHeight: 16,
        tilesets: [tileset],
        offsetX: x,
      });
      layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
      const node = new TileLayerNode(layer);
      layers.push(layer);
      tileNodes.push(node);
      retained.addChild(node);
    }

    inner.addChild(retained);
    outer.addChild(inner);
    root.addChild(outer);
    outer.cacheAsTexture = true;
    inner.cacheAsTexture = true;

    const assertPixels = async (color: RgbaTuple): Promise<boolean> => {
      const read = await draw(root);

      if (read === null) {
        return false;
      }

      for (const x of [8, 32, 56, 80]) {
        expectPixelNear(read(x, 8), color);
      }

      return true;
    };

    try {
      if (!(await assertPixels([255, 0, 0, 255])) || !(await assertPixels([255, 0, 0, 255]))) {
        return;
      }

      expect(outer._renderPlanGetCacheTexture()).not.toBeNull();
      expect(inner._renderPlanGetCacheTexture()).not.toBeNull();
      const drawables = [sprite, nineSlice, ...tileNodes.map(node => node.chunkNodes[0]!)];
      const revisions = drawables.map(node => node._contentRevision);
      const retainedRevision = retained._contentRevision;
      const pages = tileNodes.map(node => node.chunkNodes[0]!.pages);
      context.fillStyle = '#00ff00';
      context.fillRect(0, 0, 16, 16);

      if (animated) {
        provider.revision++;
        onFrame.dispatch();
      } else {
        texture.updateSource();
      }

      expect(drawables.map(node => node._contentRevision)).toEqual(revisions);
      expect(retained._contentRevision).toBe(retainedRevision);

      for (const [index, node] of tileNodes.entries()) {
        expect(node.chunkNodes[0]!.pages).toBe(pages[index]);
      }

      if (!(await assertPixels([0, 255, 0, 255])) || !(await assertPixels([0, 255, 0, 255]))) {
        return;
      }
    } finally {
      root.destroy();

      for (const layer of layers) {
        layer.destroy();
      }

      texture.destroy();
      onFrame.destroy();
    }
  }
};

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
