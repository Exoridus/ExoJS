import { Prefab, registerSerializer } from '@codexo/exojs';
import { TileMap, TileMapNode } from '@codexo/exojs/tilemap';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AssetRef } from '#assets/AssetRef';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#core/extensions/materialize';

import { testAssetType } from './test-asset-type';

const format = (id: string, dispose = vi.fn()) =>
  testAssetType<string, TileMap>({
    id,
    token: TileMap,
    extensions: [id],
    async create(source, context) {
      await context.dependencies.load({ type: 'text', source: 'shared.txt' });

      return new TileMap({ name: id + source, width: 2, height: 2, tileWidth: 16, tileHeight: 16 });
    },
    dispose,
  });

const createLoader = () => {
  const loader = new Loader();
  const dispose = vi.fn();
  const a = format('alpha', dispose);
  const b = format('beta', dispose);
  materializeAssetTypes(loader, [...coreAssetTypes, a, b]);

  return { loader, dispose, a, b };
};

afterEach(() => vi.unstubAllGlobals());

describe('formats sharing a resource class', () => {
  it('shares the first default request when two formats install on demand', async () => {
    const loader = new Loader();
    materializeAssetTypes(loader, coreAssetTypes);
    const fetch = vi.fn(async () => new Response('body'));
    vi.stubGlobal('fetch', fetch);
    const source = 'same.alpha';
    const a = loader.load({ type: format('alpha'), source });
    const b = loader.load({ type: format('beta'), source });
    await Promise.all([a, b]);
    expect(fetch).toHaveBeenCalledTimes(2);
    loader.destroy();
  });

  it('defines, replaces and seals each format independently', async () => {
    class Level {
      public constructor(public readonly name: string) {}
    }
    const loader = new Loader();
    vi.stubGlobal('fetch', async () => new Response('body'));
    loader._assetTypes.define(Level, { type: 'first', extensions: ['one'], decode: () => new Level('one') });
    const first = await loader.load({ type: Level, source: 'level.one' });
    loader._assetTypes.define(Level, { type: 'second', extensions: ['two'], decode: () => new Level('two') });
    loader._assetTypes.define(Level, { type: 'second', decode: () => new Level('replaced') });
    expect((await loader.load({ type: Level, source: 'level.two' })).name).toBe('replaced');
    expect(loader.peek({ type: Level, source: 'level.one' })).toBe(first);
    expect(() => loader._assetTypes.define(Level, { type: 'second', decode: () => first })).toThrow(/already in use/);
    loader.destroy();
  });

  it('shares a transfer but keeps values, dependencies, releases and retries scoped by format', async () => {
    const fetch = vi.fn(async () => new Response('body'));
    vi.stubGlobal('fetch', fetch);
    const { loader, dispose, a, b } = createLoader();
    const first = loader.createScope();
    const second = loader.createScope();
    const source = 'same.alpha';
    const one = { type: a, source };
    const two = { type: b, source };
    const alpha = loader.identify(one);
    const beta = loader.identify(two);

    expect(alpha.sourceKey).toBe(beta.sourceKey);
    expect(alpha.resourceKey).not.toBe(beta.resourceKey);
    const ref = first.get({ type: TileMap, source });
    expect(ref).toBeInstanceOf(AssetRef);
    const [left, right] = await Promise.all([first.load(one), second.load(two)]);
    expect(await ref.loaded).toBe(left);
    expect(left).not.toBe(right);
    expect(loader.peek({ type: 'beta', source })).toBe(right);
    expect(loader.inspect().find(row => row.canonicalKey === beta.resourceKey)).toMatchObject({ type: TileMap, typeId: 'beta' });
    expect(loader.keyFor(right)).toEqual({ type: TileMap, source });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(loader.inspect().find(row => row.aliases.includes('shared.txt'))?.claims).toBe(2);

    first.destroy();
    expect(dispose).toHaveBeenCalledExactlyOnceWith(left);
    expect(loader.peek(one)).toBeUndefined();
    expect(loader.peek(two)).toBe(right);
    expect(loader.inspect().find(row => row.aliases.includes('shared.txt'))?.claims).toBe(1);
    expect(await second.load(one)).not.toBe(left);
    second.destroy();
    expect(dispose).toHaveBeenCalledTimes(3);
    expect(loader.inspect()).toEqual([]);
    loader.destroy();
  });

  it('cancels just one consumer, then retries a failed acquisition on the same live ref', async () => {
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => {
      finish = resolve;
    });
    const fetch = vi
      .fn()
      .mockReturnValueOnce(delayed)
      .mockImplementation(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetch);
    const { loader, a, b } = createLoader();
    const source = 'same.alpha';
    const cancelled = loader.load({ type: a, source });
    const live = loader.load({ type: b, source });
    cancelled.cancel();
    finish(new Response('shared'));
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect((await live).name).toBe('betashared');
    expect(fetch).toHaveBeenCalledTimes(2);
    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const ref = loader.get({ type: a, source });
    await expect(ref.loaded).rejects.toThrow('404');
    expect(ref.error).toBeInstanceOf(Error);
    expect(loader.get(ref)).toBe(ref);
    await expect(ref.loaded).resolves.toMatchObject({ name: 'alphaok' });
    expect(ref.error).toBeNull();
    loader.destroy();
  });

  it('preserves the typed format even when the path points to another one and still reads legacy paths', async () => {
    registerSerializer('TileMapNode', TileMapNode, TileMapNode.serializerBinding.serializer);
    vi.stubGlobal('fetch', async () => new Response('body'));
    const { loader, a, b } = createLoader();
    const source = 'same.alpha';
    const other = await loader.load({ type: a, source });
    const map = await loader.load({ type: b, source });
    const node = new TileMapNode(map);
    const data = Prefab.from(node, loader).toJSON();
    expect(data.root.map).toEqual({ $type: 'beta', source });
    const typed = Prefab.fromJSON(data).instantiate(loader) as TileMapNode;
    expect(typed.map).toBe(map);
    const legacy = Prefab.fromJSON({ ...data, root: { ...data.root, map: source } }).instantiate(loader) as TileMapNode;
    expect(legacy.map).toBe(other);
    node.destroy();
    typed.destroy();
    legacy.destroy();
    loader.destroy();
  });
});
