import { binarySourceCodec } from '#assets/AssetSourceCodec';
import { Loader } from '#assets/Loader';
import { binaryType } from '#assets/types/data';

import { createCacheStoreDouble } from './cache-test-doubles';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('native binary byte admission', () => {
  test.each([undefined, '1'])('cancels a streaming response exceeding maxBytes even with content-length %s', async declared => {
    let pulls = 0;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          controller.enqueue(new Uint8Array(3));
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    const response = new Response(body, declared === undefined ? undefined : { headers: { 'content-length': declared } });
    await expect(binarySourceCodec.fromResponse(response, { locator: 'url:https://assets.test/large.bin', maxBytes: 4 })).rejects.toThrow(
      'maxBytes (4)',
    );
    expect(pulls).toBe(2);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test('rejects a declared oversized body before pulling any bytes', async () => {
    const pull = vi.fn();
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), { headers: { 'content-length': '5' } });
    await expect(binarySourceCodec.fromResponse(response, { locator: 'url:https://assets.test/large.bin', maxBytes: 4 })).rejects.toThrow(
      'maxBytes',
    );
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test('cancellation interrupts a pending body read and releases its reader', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const pending = binarySourceCodec.fromResponse(new Response(body), {
      locator: 'url:https://assets.test/pending.bin',
      maxBytes: 4,
      signal: controller.signal,
    });
    controller.abort(new Error('test abort'));
    await expect(pending).rejects.toThrow('test abort');
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  test('direct, resident and cache-backed requests retain distinct admission identities', async () => {
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4])));
    vi.stubGlobal('fetch', fetch);
    const cache = createCacheStoreDouble();
    const loader = new Loader({ basePath: 'https://assets.test/', cache });
    const a = loader.createScope();
    const b = loader.createScope();

    try {
      const plain = { type: binaryType, source: 'bytes.bin' };
      const bounded = { ...plain, maxBytes: 4 };
      const strict = { ...plain, maxBytes: 3 };
      expect(loader.identify(plain).resourceKey).not.toBe(loader.identify(bounded).resourceKey);
      expect(loader.identify(plain).sourceKey).not.toBe(loader.identify(bounded).sourceKey);
      expect(loader.identify(strict).sourceKey).not.toBe(loader.identify(bounded).sourceKey);
      await a.load(plain);
      const bytes = await a.load(bounded);
      expect(await b.load(bounded)).toBe(bytes);
      await expect(b.load(strict)).rejects.toThrow('maxBytes (3)');
      await expect(b.load({ type: binaryType, source: bytes, maxBytes: 3 })).rejects.toThrow('maxBytes (3)');
      expect(await b.load({ type: binaryType, source: bytes, maxBytes: 4 })).toBe(bytes);
      a.destroy();
      b.destroy();
      const calls = fetch.mock.calls.length;
      expect(await loader.load(bounded)).toEqual(bytes);
      expect(fetch).toHaveBeenCalledTimes(calls);
      // Revalidate stored records too: a malformed/stale store cannot bypass
      // the admission the resource key promises.
      const third = new Loader({ basePath: 'https://assets.test/', cache });

      try {
        for (const [key, value] of cache.records) {
          if (value instanceof ArrayBuffer && value.byteLength === 4) {
            cache.records.set(key, new ArrayBuffer(5));
          }
        }

        await expect(third.load(bounded)).rejects.toThrow('maxBytes (4)');
      } finally {
        third.destroy();
      }
    } finally {
      loader.destroy();
    }
  });

  test('simultaneous different limits cannot adopt the first request admission', async () => {
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4])));
    vi.stubGlobal('fetch', fetch);
    const loader = new Loader({ basePath: 'https://assets.test/', cache: createCacheStoreDouble() });

    try {
      const results = await Promise.allSettled([
        loader.load({ type: binaryType, source: 'same.bin', maxBytes: 3 }),
        loader.load({ type: binaryType, source: 'same.bin', maxBytes: 4 }),
        loader.load({ type: binaryType, source: 'same.bin' }),
      ]);
      expect(results.map(result => result.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    } finally {
      loader.destroy();
    }
  });

  test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'invalid limit %s fails before any acquisition',
    maximum => {
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      const loader = new Loader();

      try {
        expect(() => loader.load({ type: binaryType, source: 'bytes.bin', maxBytes: maximum })).toThrow('safe integer');
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        loader.destroy();
      }
    },
  );

  test('zero and exact limits are inclusive, while omitted limits keep ordinary binary decoding', async () => {
    const context = { locator: 'url:https://assets.test/bytes.bin' };
    expect((await binarySourceCodec.fromResponse(new Response(), { ...context, maxBytes: 0 })).byteLength).toBe(0);
    expect((await binarySourceCodec.fromResponse(new Response(new Uint8Array([1, 2])), { ...context, maxBytes: 2 })).byteLength).toBe(2);
    expect((await binarySourceCodec.fromResponse(new Response(new Uint8Array([1, 2, 3])), context)).byteLength).toBe(3);
    await expect(async () => binarySourceCodec.fromBytes!(new ArrayBuffer(3), { ...context, maxBytes: 2 })).rejects.toThrow('maxBytes');
  });
});
