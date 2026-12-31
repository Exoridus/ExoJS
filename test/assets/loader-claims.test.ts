import { expectTypeOf } from 'vitest';

import { Assets } from '#assets/Assets';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader, type LoaderOptions, LoadPriority } from '#assets/Loader';
import { Sound } from '#audio/Sound';
import { materializeAssetTypes } from '#core/extensions/materialize';

/** Loader with all core asset bindings (mirrors createCoreLoader in loader-seamless.test.ts). */
const createCoreLoader = (options?: LoaderOptions): Loader => {
  const loader = new Loader(options);
  const owner = loader.createScope({ name: 'owner' });
  materializeAssetTypes(loader, coreAssetTypes);

  return loader;
};

// SoundFactory.create() decodes bytes via the shared OfflineAudioContext
// (`decodeAudioData` from '#audio/audioContext'). jsdom has no real audio
// decoder, so the module is mocked wholesale - mirroring the `{ duration }`
// AudioBuffer stub used by test/assets/sound-factory.test.ts. `vi.mock`
// factories are hoisted above imports, so the mock function must be created
// via `vi.hoisted()` to be referenced safely inside the factory below.
const { decodeAudioDataMock } = vi.hoisted(() => ({
  decodeAudioDataMock: vi.fn(async (): Promise<AudioBuffer> => ({ duration: 2 }) as AudioBuffer),
}));

vi.mock('#audio/audioContext', () => ({
  decodeAudioData: decodeAudioDataMock,
}));

const originalFetch = global.fetch;

const mockFetchAudio = (): void => {
  global.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    arrayBuffer: async () => new ArrayBuffer(8),
  })) as unknown as typeof fetch;
};

describe('seamless Sound', () => {
  afterEach(() => {
    decodeAudioDataMock.mockClear();
    global.fetch = originalFetch;
  });

  test('get(Sound, src) hands out a deferred, healing Sound', async () => {
    mockFetchAudio();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const handle = owner.get('boom.ogg');

    expect(handle).toBeInstanceOf(Sound);
    expect(handle.loadState).toBe('loading');
    expect(owner.get('boom.ogg')).toBe(handle); // deduped identity

    await handle.loaded;

    expect(handle.loadState).toBe('ready');
    expect(handle.duration).toBe(2);
  });

  test("get('boom.ogg') infers Sound via extension", () => {
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    expectTypeOf(owner.get('boom.ogg')).toEqualTypeOf<Sound>();
    expectTypeOf(owner.get('music/track.mp3')).toEqualTypeOf<Sound>();
  });
});

describe('refcount / claims', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'AudioContext',
      vi.fn(() => ({ decodeAudioData: async () => ({ duration: 2 }) as AudioBuffer })),
    );
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 16, height: 16 })),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  test('app.loader.get claims under app lifetime; release() at refcount 0 evicts the payload', async () => {
    mockFetchAudio();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const handle = owner.get('boom.ogg');
    await handle.loaded;
    expect(handle.audioBuffer).not.toBeNull();

    owner.release(handle); // refcount 0 → evict
    expect(handle.audioBuffer).toBeNull();
    expect(handle.loadState).toBe('loading');
  });

  test('claiming again re-fetches into the SAME handle (in-place heal)', async () => {
    mockFetchAudio();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const handle = owner.get('boom.ogg');
    await handle.loaded;
    owner.release(handle);
    expect(handle.audioBuffer).toBeNull();

    const again = owner.get('boom.ogg');
    expect(again).toBe(handle); // identity preserved
    await handle.loaded;
    expect(handle.audioBuffer).not.toBeNull();
  });

  test('a bare font load preserves its options after the last scope releases it', async () => {
    mockFetchAudio();
    vi.stubGlobal(
      'FontFace',
      class {
        public constructor(
          public readonly family: string,
          _source: BufferSource,
          public readonly descriptors?: FontFaceDescriptors,
        ) {}

        public load(): Promise<this> {
          return Promise.resolve(this);
        }
      },
    );
    const loader = createCoreLoader();
    const asset = {
      type: 'font',
      source: 'heading.woff2',
      family: 'Heading',
      descriptors: { weight: '700' },
      addToDocument: false,
    } as const;
    const firstScope = loader.createScope({ name: 'first scene' });
    const first = await firstScope.load(asset);
    expect(first.family).toBe('Heading');
    firstScope.destroy();

    const secondScope = loader.createScope({ name: 'second scene' });
    const second = await secondScope.load(asset);
    expect(second).not.toBe(first);
    expect(second.family).toBe('Heading');
    expect(second).toMatchObject({ descriptors: { weight: '700' } });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    secondScope.destroy();
    loader.destroy();
  });

  test('a not-yet-started background entry is dropped from the queue at refcount 0', () => {
    // Hanging fetch: 'a.ogg' stays in flight (never settles), so 'b'/'c' remain
    // queued behind the cap - no background fetch settles past the synchronous
    // assertions (avoids an unhandled rejection after the test tears the mock down).
    global.fetch = vi.fn((): Promise<Response> => new Promise<Response>(() => {})) as unknown as typeof fetch;
    // Concurrency 1: only 'a.ogg' goes in flight; 'b'/'c' stay queued so the
    // eviction queue-drop splice is actually exercised (at the default cap of 6
    // all three drain synchronously and the queue is already empty).
    const loader = createCoreLoader({ concurrency: 1 });
    const owner = loader.createScope({ name: 'owner' });
    owner.load(Assets.from({ a: 'a.ogg', b: 'b.ogg', c: 'c.ogg' }), { priority: LoadPriority.Background });

    expect(loader['_residency']['_backgroundQueue'].has(loader['_canonicalize'](Sound, 'c.ogg').key)).toBe(true); // still queued behind the cap
    owner.release({ type: Sound, source: 'c.ogg' });
    expect(loader['_residency']['_backgroundQueue'].has(loader['_canonicalize'](Sound, 'c.ogg').key)).toBe(false); // dropped at refcount 0
  });

  test('two distinct claim scopes keep the payload until both release', async () => {
    mockFetchAudio();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const scopeA = loader.createScope({ name: 'A' });
    const scopeB = loader.createScope({ name: 'B' });
    const handle = loader._getClaimed(scopeA, { type: 'sound', source: 'boom.ogg' }) as Sound;
    loader._getClaimed(scopeB, { type: 'sound', source: 'boom.ogg' });
    await handle.loaded;

    loader._release(loader['_canonicalize'](Sound, 'boom.ogg').key, scopeA);
    expect(handle.audioBuffer).not.toBeNull(); // B still holds it
    loader._release(loader['_canonicalize'](Sound, 'boom.ogg').key, scopeB);
    expect(handle.audioBuffer).toBeNull(); // both gone → evicted
  });

  test('release while the fetch is still in flight rejects the pending handle', async () => {
    mockFetchAudio();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const key = loader['_canonicalize'](Sound, 'boom.ogg').key;

    const handle = owner.get('boom.ogg');
    // Fetch is in flight: the handle is still deferred, not yet in _resources.
    expect(loader['_residency']['_deferred'].has(key)).toBe(true);
    expect(handle.loadState).toBe('loading');

    const captured = handle.loaded;
    const completion = loader['_residency']['_inFlight'].get(key)!.catch((error: unknown) => error);

    owner.release(handle);

    await expect(captured).rejects.toMatchObject({ name: 'AbortError' });
    await expect(completion).resolves.toMatchObject({ name: 'AbortError' });
    expect(handle.audioBuffer).toBeNull();
    expect(handle.loadState).toBe('failed');
    expect(loader['_residency']['_resources'].has(loader['_canonicalize'](Sound, 'boom.ogg').key)).toBe(false);
    expect(loader['_residency']['_deferred'].has(key)).toBe(true);
  });

  test('a concurrent load in the reclaim window does not overwrite the healed handle (identity race)', async () => {
    mockFetchAudio();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    const key = loader['_canonicalize'](Sound, 'boom.ogg').key;

    const handle = owner.get('boom.ogg');
    await handle.loaded;
    expect(loader['_residency']['_resources'].get(loader['_canonicalize'](Sound, 'boom.ogg').key)?.value).toBe(handle);

    // Evict: drops the stale in-flight entry (whose .finally is still pending).
    owner.release(handle);
    expect(handle.audioBuffer).toBeNull();

    // Reclaim kicks a fresh re-fetch into the same handle and registers a new
    // in-flight entry. A microtask hop lets the stale first-load `.finally`
    // fire: without the self-entry guard in _trackInFlight it deletes the
    // reclaim's live entry, so the concurrent load() below is no longer deduped
    // and re-enters _loadSingle → a second _dispatchFetch whose raw donor
    // overwrites the handle in _resources.
    const again = owner.get('boom.ogg');
    expect(again).toBe(handle);
    await Promise.resolve();
    const concurrent = owner.load('boom.ogg');

    await handle.loaded;
    await concurrent;

    // Identity preserved: still the handle, not a raw donor Sound.
    expect(loader['_residency']['_resources'].get(loader['_canonicalize'](Sound, 'boom.ogg').key)?.value).toBe(handle);
    expect(handle.audioBuffer).not.toBeNull();
  });

  test('a decode that completes after release cannot fill the cancelled handle', async () => {
    mockFetchAudio();
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    let enter!: () => void;
    const entered = new Promise<void>(resolve => {
      enter = resolve;
    });
    let finishDecode!: (buffer: AudioBuffer) => void;
    const decoded = new Promise<AudioBuffer>(resolve => {
      finishDecode = resolve;
    });
    decodeAudioDataMock.mockImplementationOnce(() => {
      enter();

      return decoded;
    });
    const handle = owner.get('boom.ogg');
    const captured = handle.loaded;
    const key = loader['_canonicalize'](Sound, 'boom.ogg').key;
    const completion = loader['_residency']['_inFlight'].get(key)!.catch((error: unknown) => error);
    await entered;

    owner.release(handle);
    finishDecode({ duration: 2 } as AudioBuffer);

    await expect(captured).rejects.toMatchObject({ name: 'AbortError' });
    await expect(completion).resolves.toMatchObject({ name: 'AbortError' });
    expect(handle.audioBuffer).toBeNull();
    expect(handle.loadState).toBe('failed');
    expect(loader['_residency']['_resources'].has(key)).toBe(false);
  });

  test('release of an unheld key is a no-op (no throw)', () => {
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });
    expect(() => owner.release({ type: Sound, source: 'never.ogg' })).not.toThrow();
  });

  test('Texture eviction frees the source and heals on re-get', async () => {
    mockFetchAudio(); // arrayBuffer response feeds the stubbed createImageBitmap
    const loader = createCoreLoader();
    const owner = loader.createScope({ name: 'owner' });

    const handle = owner.get('x.png');
    await handle.loaded;
    expect(handle.source).not.toBeNull();

    owner.release(handle); // refcount 0 → evict in place
    expect(handle.source).toBeNull();
    expect(handle.loadState).toBe('loading');

    const again = owner.get('x.png');
    expect(again).toBe(handle); // identity preserved across the heal
    await handle.loaded;
    expect(handle.source).not.toBeNull();
  });
});
