import { assets } from '@codexo/exojs-assets';
import { ship } from '@codexo/exojs-assets/textures';

import { AssetRef } from '#assets/AssetRef';
import { Assets } from '#assets/Assets';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import type { Application } from '#core/Application';
import { SceneLoader } from '#core/scene/SceneLoader';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { BmFont } from '#rendering/text/BmFont';
import { Texture } from '#rendering/texture/Texture';
import { Video } from '#rendering/video/Video';

const createCoreLoader = (): Loader => {
  const loader = new Loader();
  materializeAssetTypes(loader, coreAssetTypes);

  return loader;
};

const sceneOf = (loader: Loader): SceneLoader => new SceneLoader({ loader } as unknown as Application);

interface FetchCall {
  readonly url: string;
  readonly signal: AbortSignal | undefined;
  settle(): void;
}

interface FetchControl {
  readonly calls: FetchCall[];
  /** URLs answered with HTTP 500 instead of a body, consumed one failure at a time. */
  readonly failures: Map<string, number>;
  /** When set, responses wait for `settle()`. */
  hold: boolean;
}

const FNT_TEXT = [
  'info face="Kenney Blocks" size=32',
  'common lineHeight=32 base=27 scaleW=256 scaleH=256 pages=1 packed=0',
  'page id=0 file="../images/font-kenney-blocks-png.png"',
  'chars count=1',
  'char id=65 x=0 y=0 width=10 height=10 xoffset=0 yoffset=0 xadvance=10 page=0 chnl=15',
].join('\n');

const bodyFor = (url: string): { readonly text: string; readonly bytes: ArrayBuffer } => {
  if (url.endsWith('.fnt')) {
    return { text: FNT_TEXT, bytes: new TextEncoder().encode(FNT_TEXT).buffer };
  }

  if (url.endsWith('.json')) {
    return { text: '{"frames":{},"meta":{}}', bytes: new ArrayBuffer(2) };
  }

  // WebM magic: enough for the media type sniffing to accept the blob.
  return { text: '', bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]).buffer };
};

const installFetch = (): FetchControl => {
  const control: FetchControl = { calls: [], failures: new Map(), hold: false };

  globalThis.fetch = vi.fn(
    async (input: unknown, init?: RequestInit): Promise<Response> =>
      new Promise<Response>((resolve, reject) => {
        const url = String(input);
        const signal = init?.signal ?? undefined;
        const remaining = control.failures.get(url) ?? 0;
        const failing = remaining > 0;

        if (failing) {
          control.failures.set(url, remaining - 1);
        }

        const { text, bytes } = bodyFor(url);
        const response = {
          ok: !failing,
          status: failing ? 500 : 200,
          statusText: failing ? 'Internal Server Error' : 'OK',
          url,
          headers: new Headers(),
          text: async () => text,
          json: async () => JSON.parse(text) as unknown,
          arrayBuffer: async () => bytes,
          blob: async () => new Blob([bytes]),
        } as unknown as Response;

        signal?.addEventListener('abort', () => reject(signal.reason as Error));

        const call = { url, signal, settle: () => resolve(response) };
        control.calls.push(call);

        if (!control.hold) {
          call.settle();
        }
      }),
  ) as unknown as typeof fetch;

  return control;
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
};

const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 16, height: 16, close: () => undefined })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  globalThis.fetch = originalFetch;
});

describe('A01: importing and reading the catalog does no IO', () => {
  test('reading every property fetches, decodes and creates nothing', async () => {
    const fetchSpy = vi.fn();
    const bitmapSpy = vi.fn();
    const audioContextSpy = vi.fn();
    const fontFaceSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('createImageBitmap', bitmapSpy);
    vi.stubGlobal('AudioContext', audioContextSpy);
    vi.stubGlobal('FontFace', fontFaceSpy);
    const createElement = vi.spyOn(document, 'createElement');
    const imageSpy = vi.spyOn(globalThis, 'Image');

    vi.resetModules();
    const fresh = await import('@codexo/exojs-assets');

    const descriptors = Object.values(fresh.assets).flatMap(category => Object.values(category));
    const seen = descriptors.map(descriptor => [descriptor.type, descriptor.source]);
    void { ...fresh.assets };
    void JSON.stringify(Object.keys(fresh.assets));

    expect(seen.length).toBeGreaterThan(100);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(bitmapSpy).not.toHaveBeenCalled();
    expect(audioContextSpy).not.toHaveBeenCalled();
    expect(fontFaceSpy).not.toHaveBeenCalled();
    expect(createElement).not.toHaveBeenCalled();
    expect(imageSpy).not.toHaveBeenCalled();
  });

  test('every value is a descriptor, never a placeholder resource', () => {
    for (const descriptor of Object.values(assets).flatMap(category => Object.values(category))) {
      expect(Object.getPrototypeOf(descriptor)).toBe(Object.prototype);
      expect(typeof descriptor.type).toBe('string');
      expect(typeof descriptor.source).toBe('string');
      expect(descriptor).not.toBeInstanceOf(Texture);
      expect(descriptor).not.toBeInstanceOf(AssetRef);
    }
  });

  test('central and category imports return the same descriptor', () => {
    expect(assets.textures.ship).toBe(ship);
    expect(Reflect.set(assets.textures, 'ship', {})).toBe(false);
  });
});

describe('A02: one get() requests one asset and only its own files', () => {
  test('SceneLoader.get(ship) fetches the ship and nothing else', async () => {
    const control = installFetch();
    const scene = sceneOf(createCoreLoader());

    const texture = scene.get(assets.textures.ship);
    await texture.loaded;

    expect(control.calls.map(call => call.url)).toEqual([assets.textures.ship.source]);
  });

  test('a bitmap font fetches its descriptor plus exactly the page it names', async () => {
    const control = installFetch();
    const scene = sceneOf(createCoreLoader());

    const font = await scene.load(assets.fonts.kenneyBlocks);

    expect(font).toBeInstanceOf(BmFont);
    expect(control.calls.map(call => call.url)).toEqual([assets.fonts.kenneyBlocks.source, assets.textures.kenneyBlocksPage.source]);
  });
});

describe('A03: await load() yields the finished resource and surfaces failures', () => {
  test('load(ship) resolves a ready Texture', async () => {
    installFetch();
    const scene = sceneOf(createCoreLoader());

    const texture = await scene.load(assets.textures.ship);

    expect(texture).toBeInstanceOf(Texture);
    expect(texture.state).toBe('ready');
  });

  test('a failed fetch rejects load() and fails the handle instead of reporting success', async () => {
    const control = installFetch();
    control.failures.set(assets.textures.ship.source, 1);
    const loader = createCoreLoader();
    const errors: Error[] = [];
    loader.onError.add((_type, _alias, error) => errors.push(error));
    const scene = sceneOf(loader);

    await expect(scene.load(assets.textures.ship)).rejects.toThrow();
    expect(errors).toHaveLength(1);
  });

  test('a JSON atlas keeps the AssetRef contract', async () => {
    installFetch();
    const scene = sceneOf(createCoreLoader());

    const ref = scene.get(assets.atlases.platformerCharacters);

    expect(ref).toBeInstanceOf(AssetRef);
    await ref.loaded;
    expect(ref.value).toEqual({ frames: {}, meta: {} });
  });
});

describe('A04: leafless media load explicitly and offer no synchronous handle', () => {
  test.each([
    assets.videos.highRes,
    assets.videos.highFps,
    assets.music.atmosphericSynth,
    assets.fonts.kenneyFuture,
    assets.fonts.kenneyBlocks,
    assets.textures.iconPlay,
  ])('get($type) is rejected with guidance to load() instead', descriptor => {
    const loader = createCoreLoader();

    expect(() => loader.get(descriptor as never)).toThrow(/load/);
  });

  test('await load(videoHighRes) resolves a Video', async () => {
    installFetch();
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      const element = originalCreateElement(tagName, options);

      if (tagName === 'video') {
        queueMicrotask(() => element.dispatchEvent(new Event('canplay')));
      }

      return element;
    }) as typeof document.createElement);
    const scene = sceneOf(createCoreLoader());

    const video = await scene.load(assets.videos.highRes);

    expect(video).toBeInstanceOf(Video);
    video.destroy();
  });

  test('await load(fontKenneyFuture) registers the font under its family', async () => {
    installFetch();
    const families: string[] = [];

    class FontFaceStub {
      public constructor(public readonly family: string) {
        families.push(family);
      }

      public load(): Promise<this> {
        return Promise.resolve(this);
      }
    }

    vi.stubGlobal('FontFace', FontFaceStub);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { add: vi.fn(), delete: vi.fn() } });
    const scene = sceneOf(createCoreLoader());

    await scene.load(assets.fonts.kenneyFuture);

    expect(families).toEqual(['Kenney Future']);
    Reflect.deleteProperty(document, 'fonts');
  });
});

describe('A05: two scenes on one loader share the payload, not the claim', () => {
  test('one fetch, and destroying one scene keeps the other scene resource intact', async () => {
    const control = installFetch();
    const loader = createCoreLoader();
    const sceneA = sceneOf(loader);
    const sceneB = sceneOf(loader);

    const fromA = await sceneA.load(assets.textures.ship);
    const fromB = await sceneB.load(assets.textures.ship);

    expect(control.calls).toHaveLength(1);
    expect(fromB).toBe(fromA);

    sceneA.destroy();

    expect(fromB.state).toBe('ready');
    expect(loader.inspect().some(row => row.aliases.includes(assets.textures.ship.source))).toBe(true);

    sceneB.destroy();

    expect(loader.inspect().some(row => row.aliases.includes(assets.textures.ship.source))).toBe(false);
  });
});

describe('A06: two applications reuse the definitions, never the resources', () => {
  test('each loader claims, fetches and owns its own texture', async () => {
    const control = installFetch();
    const first = sceneOf(createCoreLoader());
    const second = sceneOf(createCoreLoader());

    const a = first.get(assets.textures.ship);
    const b = second.get(assets.textures.ship);
    await Promise.all([a.loaded, b.loaded]);

    expect(a).not.toBe(b);
    expect(control.calls.map(call => call.url)).toEqual([assets.textures.ship.source, assets.textures.ship.source]);
  });
});

describe('A07: destroying a scope mid-fetch, failure and retry keep their contracts', () => {
  test('destroying the only claiming scene aborts its fetch', async () => {
    const control = installFetch();
    control.hold = true;
    const scene = sceneOf(createCoreLoader());

    const queue = scene.load(assets.textures.ship);
    await flush();
    scene.destroy();

    expect(control.calls[0]?.signal?.aborted).toBe(true);
    await expect(queue).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('a failed load is retried by the next load and then heals', async () => {
    const control = installFetch();
    control.failures.set(assets.textures.ship.source, 1);
    const scene = sceneOf(createCoreLoader());

    await expect(scene.load(assets.textures.ship)).rejects.toThrow();
    const texture = await scene.load(assets.textures.ship);

    expect(texture.state).toBe('ready');
    expect(control.calls).toHaveLength(2);
  });
});

describe('A08: a materialized Assets.from() catalog keeps its whole-catalog semantics', () => {
  test('get(catalog) claims and loads every leaf, not only the one read', async () => {
    const control = installFetch();
    const catalog = Assets.from({ ship: assets.textures.ship, flame: assets.textures.particleFlame });
    const loader = createCoreLoader();

    loader.get(catalog);
    await flush();

    expect(control.calls.map(call => call.url).sort()).toEqual([assets.textures.particleFlame.source, assets.textures.ship.source].sort());
  });

  test('its leaves stay bound to the first loader', () => {
    installFetch();
    const catalog = Assets.from({ ship: assets.textures.ship });

    createCoreLoader().get(catalog);

    expect(() => createCoreLoader().get(catalog)).toThrow(/already belongs to another loader/);
  });

  test('a leafless descriptor still cannot be held by a catalog', () => {
    expect(() => Assets.from({ video: assets.videos.highRes as never })).toThrow(/no catalog leaf/);
  });
});
