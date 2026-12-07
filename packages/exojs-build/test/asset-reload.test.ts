// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AssetReloadHot, connectAssetReload } from '../src/assetReload.ts';

interface Descriptor {
  readonly type: string;
  readonly source: string;
  readonly scale?: number;
}

class HotChannel implements AssetReloadHot {
  readonly listeners = new Set<(data: unknown) => void>();
  cleanup: (() => void) | undefined;

  on(_event: 'exojs:asset-change', listener: (data: unknown) => void): void {
    this.listeners.add(listener);
  }

  off(_event: 'exojs:asset-change', listener: (data: unknown) => void): void {
    this.listeners.delete(listener);
  }

  dispose(cleanup: () => void): void {
    this.cleanup = cleanup;
  }

  send(data: unknown): void {
    for (const listener of this.listeners) {
      listener(data);
    }
  }
}

beforeEach(() => {
  vi.stubGlobal('location', { href: 'http://localhost:5173/game/index.html' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('connectAssetReload', () => {
  it('reloads grouped descriptors through their canonical locator while preserving options', async () => {
    const hero = { type: 'texture', source: 'hero.png', scale: 2 };
    const metadata = { type: 'json', source: 'hero.png', scale: 1 };
    const calls: Descriptor[] = [];
    const hot = new HotChannel();
    const loader = {
      identify: (descriptor: Descriptor) => ({
        resourceKey: `${descriptor.type}:${descriptor.scale}`,
        locator: 'url:/game/assets/hero%20sprite.png?variant=retina',
      }),
      reload: async (descriptor: Descriptor) => {
        calls.push(descriptor);
      },
    };

    connectAssetReload(loader, { sprites: { hero, alias: hero }, metadata }, hot);
    hot.send({ urls: ['/game/assets/hero%20sprite.png'] });

    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]).toBe(hero);
    expect(calls[1]).toBe(metadata);
  });

  it('ignores malformed events, unregistered paths and remote sources', async () => {
    const local = { type: 'texture', source: '/game/hero.png' };
    const remote = { type: 'texture', source: 'https://remote.invalid/game/hero.png' };
    const calls: Descriptor[] = [];
    const hot = new HotChannel();

    connectAssetReload(
      {
        identify: (descriptor: Descriptor) => ({ resourceKey: descriptor.source, locator: `url:${descriptor.source}` }),
        reload: async (descriptor: Descriptor) => {
          calls.push(descriptor);
        },
      },
      { local, remote },
      hot,
    );

    for (const payload of [null, {}, { urls: 'invalid' }, { urls: [42, '//remote.invalid/game/hero.png', '/unregistered.png'] }]) {
      hot.send(payload);
    }

    await Promise.resolve();
    expect(calls).toEqual([]);
    hot.send({ urls: ['/game/hero.png'] });
    await vi.waitFor(() => expect(calls).toEqual([local]));
  });

  it('coalesces rapid edits and performs a trailing reload after an in-flight edit', async () => {
    const descriptor = { type: 'texture', source: '/hero.png' };
    const hot = new HotChannel();
    const pending: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    let calls = 0;

    connectAssetReload(
      {
        identify: () => ({ resourceKey: 'hero', locator: 'url:/hero.png' }),
        reload: async () => {
          calls++;
          active++;
          maxActive = Math.max(active, maxActive);
          await new Promise<void>(resolve => pending.push(resolve));
          active--;
        },
      },
      { descriptor },
      hot,
    );

    hot.send({ urls: ['/hero.png', '/hero.png'] });
    hot.send({ urls: ['/hero.png'] });
    await vi.waitFor(() => expect(calls).toBe(1));
    hot.send({ urls: ['/hero.png'] });
    hot.send({ urls: ['/hero.png'] });
    expect(calls).toBe(1);
    pending.shift()!();
    await vi.waitFor(() => expect(calls).toBe(2));
    pending.shift()!();
    await vi.waitFor(() => expect(active).toBe(0));
    expect(maxActive).toBe(1);
  });

  it('reports a failed reload with its locator and retries on the next change', async () => {
    const hot = new HotChannel();
    const failure = new Error('Invalid replacement image');
    const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => {});
    let attempts = 0;

    connectAssetReload(
      {
        identify: () => ({ resourceKey: 'hero', locator: 'url:/hero.png' }),
        reload: async () => {
          attempts++;

          if (attempts === 1) {
            throw failure;
          }
        },
      },
      { hero: { type: 'texture', source: '/hero.png' } },
      hot,
    );

    hot.send({ urls: ['/hero.png'] });
    await vi.waitFor(() => expect(diagnostics).toHaveBeenCalledWith(expect.stringContaining('/hero.png'), failure));
    hot.send({ urls: ['/hero.png'] });
    await vi.waitFor(() => expect(attempts).toBe(2));
  });

  it('unsubscribes on dispose and discards an edit queued behind an in-flight reload', async () => {
    const hot = new HotChannel();
    let finish: (() => void) | undefined;
    let calls = 0;
    const unsubscribe = connectAssetReload(
      {
        identify: () => ({ resourceKey: 'hero', locator: 'url:/hero.png' }),
        reload: async () => {
          calls++;
          await new Promise<void>(resolve => {
            finish = resolve;
          });
        },
      },
      { hero: { type: 'texture', source: '/hero.png' } },
      hot,
    );

    hot.send({ urls: ['/hero.png'] });
    await vi.waitFor(() => expect(calls).toBe(1));
    hot.send({ urls: ['/hero.png'] });
    hot.cleanup!();
    unsubscribe();
    finish!();
    hot.send({ urls: ['/hero.png'] });
    await Promise.resolve();
    await Promise.resolve();
    expect(hot.listeners.size).toBe(0);
    expect(calls).toBe(1);
  });

  it('does no work without an HMR context', () => {
    const unsubscribe = connectAssetReload(
      {
        identify: () => {
          throw new Error('Production must not identify descriptors');
        },
        reload: async () => {
          throw new Error('Production must not reload descriptors');
        },
      },
      { hero: { type: 'texture', source: '/hero.png' } },
      undefined,
    );

    expect(() => unsubscribe()).not.toThrow();
  });
});
