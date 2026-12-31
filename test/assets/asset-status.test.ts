import { assertType, describe, expect, it } from 'vitest';

import type { AssetLoadHandle } from '#assets/assetLoadGroup';
import { AssetRef } from '#assets/AssetRef';
import type { AssetStatus } from '#assets/AssetStatus';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { Sound } from '#audio/Sound';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { Texture } from '#rendering/texture/Texture';

describe('AssetStatus is satisfied by every handle/ref', () => {
  it('retains a bare-path ref across owners and reacquires its value after eviction', async () => {
    const loader = new Loader();
    materializeAssetTypes(loader, coreAssetTypes);
    const first = loader.createScope();
    const second = loader.createScope();
    const ref = first.get({ source: 'data:text/plain,level', type: 'text' });
    const bare = first.get('data:text/plain,level.txt');
    await expect(second.load(bare)).resolves.toBe('level.txt');
    expect(loader.inspect().find(row => row.aliases.includes('data:text/plain,level.txt'))?.claims).toBe(2);
    first.destroy();
    expect(bare.ready).toBe(true);
    second.destroy();
    await expect(loader.load([bare, ref])).resolves.toEqual(['level.txt', 'level']);
    loader.destroy();
  });

  it('observes resources and values through the same load contract', async () => {
    const loader = new Loader();
    materializeAssetTypes(loader, coreAssetTypes);
    const texture = new Texture(null);
    const sound = new Sound(null);
    const ref = loader.get({ type: 'text', source: 'data:text/plain,level' });
    const handles: AssetLoadHandle[] = [texture, sound, ref];

    expect(ref.state).toBe('loading');
    expect(ref.ready).toBe(false);
    const results = await Promise.all(handles.map(handle => handle.loaded));
    expect(results[0]).toBe(texture);
    expect(results[1]).toBe(sound);
    expect(results[2]).toBe('level');

    for (const handle of handles) {
      expect(handle.state).toBe('ready');
      expect(handle.ready).toBe(true);
      expect(handle.error).toBeNull();
    }

    const legacy = { loaded: Promise.resolve('legacy') };
    await expect(loader.load(legacy)).resolves.toBe('legacy');
    await expect(loader.load([legacy, ref])).resolves.toEqual(['legacy', 'level']);
    await expect(loader.load({ loaded: legacy })).resolves.toEqual({ loaded: 'legacy' });
    loader.destroy();
    texture.destroy();
    sound.destroy();
  });

  it('AssetRef, Texture, Sound are assignable to AssetStatus', () => {
    assertType<AssetStatus>(new AssetRef<number>());
    assertType<AssetStatus>(new Texture(null));
    assertType<AssetStatus>(new Sound(null));
  });
});
