// @vitest-environment node
import type { Mock } from 'vitest';

import { BufferAssetPackSource } from '#assets/exopack/BufferAssetPackSource';
import { HttpAssetPackSource } from '#assets/exopack/HttpAssetPackSource';

const bytesAt = (offset: number, length: number): Uint8Array<ArrayBuffer> =>
  Uint8Array.from({ length }, (_value, index) => (offset + index) % 251);

const rangeResponse = (
  first: number,
  last: number,
  total: number,
  etag: string | null = '"v1"',
  body?: Uint8Array<ArrayBuffer>,
): Response => {
  const headers = new Headers({ 'Content-Range': `bytes ${first}-${last}/${total}` });

  if (etag !== null) {
    headers.set('ETag', etag);
  }

  return new Response(body ?? bytesAt(first, last - first + 1), { status: 206, headers });
};

const sourceServer = (
  total = 4096,
): { source: HttpAssetPackSource; fetcher: Mock<(_url: unknown, init?: RequestInit) => Promise<Response>> } => {
  const fetcher = vi.fn(async (_url: unknown, init?: RequestInit): Promise<Response> => {
    const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range')!);

    return rangeResponse(Number(range![1]), Math.min(Number(range![2]), total - 1), total);
  });
  const source = new HttpAssetPackSource('https://content.example/base.exopack', { fetch: fetcher as typeof fetch });

  return { source, fetcher };
};

const observedBody = (
  chunks: ReadonlyArray<Uint8Array<ArrayBuffer>>,
): { body: ReadableStream<Uint8Array<ArrayBuffer>>; pulls: () => number; cancellations: () => number } => {
  let pulled = 0;
  let canceled = 0;
  let next = 0;

  return {
    body: new ReadableStream(
      {
        pull(controller) {
          pulled++;

          if (next === chunks.length) {
            controller.close();
          } else {
            controller.enqueue(chunks[next++]!);
          }
        },
        cancel() {
          canceled++;
        },
      },
      { highWaterMark: 0 },
    ),
    pulls: () => pulled,
    cancellations: () => canceled,
  };
};

describe('ExoPack buffer source', () => {
  test('snapshots only the requested range and preserves the source view offset', async () => {
    const input = bytesAt(0, 100);
    const source = new BufferAssetPackSource(input.subarray(10, 90));
    const read = await source.read(5, 12);

    expect(source.byteLength).toBe(80);
    expect(read).toEqual(input.subarray(15, 27));
    expect(read.buffer).not.toBe(input.buffer);
    expect(read.buffer.byteLength).toBe(12);
    input.fill(0);
    expect(read).toEqual(bytesAt(15, 12));
  });

  test.each([
    [-1, 1],
    [0.5, 1],
    [0, -1],
    [0, 10.5],
    [0, Number.POSITIVE_INFINITY],
    [Number.MAX_SAFE_INTEGER + 1, 0],
    [9, 2],
  ])('rejects invalid extent %s/%s', async (offset, length) => {
    await expect(new BufferAssetPackSource(new ArrayBuffer(10)).read(offset, length)).rejects.toMatchObject({ code: 'source' });
  });

  test('cancellation and close cannot turn into successful empty reads', async () => {
    const source = new BufferAssetPackSource(new ArrayBuffer(10));
    const controller = new AbortController();

    controller.abort();

    await expect(source.read(10, 0, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    source.close();
    await expect(source.read(0, 0)).rejects.toMatchObject({ code: 'state' });
  });
});

describe('ExoPack HTTP source', () => {
  test('opens one fixed prefix and pins later exact ranges with If-Match', async () => {
    const { source, fetcher } = sourceServer();

    await Promise.all([source.open(), source.open()]);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(source.byteLength).toBe(4096);
    expect(await source.read(10, 20)).toEqual(bytesAt(10, 20));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await source.read(200, 19)).toEqual(bytesAt(200, 19));

    const headers = new Headers(fetcher.mock.calls[1]![1]?.headers);

    expect(headers.get('Range')).toBe('bytes=200-218');
    expect(headers.get('If-Match')).toBe('"v1"');
    expect(headers.get('If-Range')).toBeNull();
  });

  test('reads a sparse source above 4 GiB without allocating the gap', async () => {
    const total = 2 ** 32 + 1024;
    const { source, fetcher } = sourceServer(total);

    await source.open();

    expect(source.byteLength).toBe(total);
    expect(await source.read(2 ** 32 + 512, 32)).toEqual(bytesAt(2 ** 32 + 512, 32));
    expect(new Headers(fetcher.mock.calls[1]![1]?.headers).get('Range')).toBe('bytes=4294967808-4294967839');
  });

  test.each([null, 'W/"weak"', 'unquoted'])('rejects an unbound mutable source with ETag %s', async etag => {
    const body = observedBody([new Uint8Array(160)]);
    const headers = new Headers({ 'Content-Range': 'bytes 0-159/4096' });

    if (etag !== null) {
      headers.set('ETag', etag);
    }

    const source = new HttpAssetPackSource('/base.exopack', {
      fetch: vi.fn(async () => new Response(body.body, { status: 206, headers })) as typeof fetch,
    });

    await expect(source.open()).rejects.toMatchObject({ code: 'source' });
    expect(body.pulls()).toBe(0);
    expect(body.cancellations()).toBe(1);
  });

  test('permits an explicitly immutable content URL without an ETag', async () => {
    const source = new HttpAssetPackSource('/sha256.exopack', {
      immutable: true,
      fetch: vi.fn(async () => rangeResponse(0, 159, 4096, null)) as typeof fetch,
    });

    await source.open();

    expect(source.byteLength).toBe(4096);
  });

  test('refuses a huge 200 response before reading any body bytes', async () => {
    const body = observedBody([new Uint8Array(1)]);
    const source = new HttpAssetPackSource('/base.exopack', {
      fetch: vi.fn(async () => new Response(body.body, { headers: { 'Content-Length': String(2 ** 40) } })) as typeof fetch,
    });

    await expect(source.open()).rejects.toMatchObject({ code: 'source' });
    expect(body.pulls()).toBe(0);
    expect(body.cancellations()).toBe(1);
  });

  test('whole-file fallback is explicit and bounded even without Content-Length', async () => {
    const body = observedBody([bytesAt(0, 3), bytesAt(3, 5)]);
    const fetcher = vi.fn(async () => new Response(body.body));
    const source = new HttpAssetPackSource('/small.exopack', { maxFallbackBytes: 8, fetch: fetcher as typeof fetch });

    await source.open();

    expect(source.byteLength).toBe(8);
    expect(await source.read(2, 4)).toEqual(bytesAt(2, 4));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('a dishonest fallback body is stopped at the limit', async () => {
    const body = observedBody([new Uint8Array(4), new Uint8Array(5)]);
    const source = new HttpAssetPackSource('/bad.exopack', {
      maxFallbackBytes: 8,
      fetch: vi.fn(async () => new Response(body.body, { headers: { 'Content-Length': '2' } })) as typeof fetch,
    });

    await expect(source.open()).rejects.toMatchObject({ code: 'limit' });
    expect(body.cancellations()).toBe(1);
  });

  test('an oversized declared fallback is rejected before reading', async () => {
    const body = observedBody([new Uint8Array(9)]);
    const source = new HttpAssetPackSource('/bad.exopack', {
      maxFallbackBytes: 8,
      fetch: vi.fn(async () => new Response(body.body, { headers: { 'Content-Length': '9' } })) as typeof fetch,
    });

    await expect(source.open()).rejects.toMatchObject({ code: 'source' });
    expect(body.pulls()).toBe(0);
  });

  test.each(['bytes 1-160/4096', 'bytes 0-158/4096', 'bytes 0-159/*', 'bytes 0-159/9007199254740992', 'items 0-159/4096'])(
    'rejects malformed or wrong initial Content-Range %s',
    async range => {
      const body = observedBody([new Uint8Array(160)]);
      const source = new HttpAssetPackSource('/bad.exopack', {
        fetch: vi.fn(
          async () => new Response(body.body, { status: 206, headers: { 'Content-Range': range, ETag: '"v1"' } }),
        ) as typeof fetch,
      });

      await expect(source.open()).rejects.toMatchObject({ code: 'source' });
      expect(body.pulls()).toBe(0);
    },
  );

  test.each([159, 161])('rejects a %s-byte body for a 160-byte prefix', async length => {
    const source = new HttpAssetPackSource('/bad.exopack', {
      fetch: vi.fn(async () => rangeResponse(0, 159, 4096, '"v1"', new Uint8Array(length))) as typeof fetch,
    });

    await expect(source.open()).rejects.toBeInstanceOf(Error);
  });

  test.each([
    ['Content-Range', 'bytes 201-220/4096'],
    ['Content-Range', 'bytes 200-219/4097'],
    ['ETag', '"v2"'],
    ['ETag', 'W/"v1"'],
    ['Content-Encoding', 'gzip'],
  ])('refuses mixed or unaddressable later responses: %s=%s', async (name, value) => {
    const { source, fetcher } = sourceServer();

    await source.open();
    fetcher.mockImplementationOnce(async () => {
      const response = rangeResponse(200, 219, 4096);

      response.headers.set(name, value);

      return response;
    });

    await expect(source.read(200, 20)).rejects.toMatchObject({ code: 'source' });
  });

  test('never changes a ranged source into a whole-file download during reading', async () => {
    const { source, fetcher } = sourceServer();
    const body = observedBody([new Uint8Array(1)]);

    await source.open();
    fetcher.mockImplementationOnce(async () => new Response(body.body));

    await expect(source.read(200, 20)).rejects.toMatchObject({ code: 'source' });
    expect(body.pulls()).toBe(0);
    expect(body.cancellations()).toBe(1);
  });

  test('keeps transport failures distinguishable from malformed content', async () => {
    const source = new HttpAssetPackSource('/private.exopack', {
      fetch: vi.fn(async () => new Response(null, { status: 403 })) as typeof fetch,
    });

    await expect(source.open()).rejects.toMatchObject({ name: 'AssetNetworkError', status: 403 });
  });

  test('preserves caller headers and rejects invalid ranges without another request', async () => {
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('X-Content-Access')).toBe('test-token');

      return rangeResponse(0, 159, 4096);
    });
    const source = new HttpAssetPackSource('/base.exopack', {
      fetch: fetcher as typeof fetch,
      headers: new Headers({ 'X-Content-Access': 'test-token' }),
    });

    await source.open();
    await expect(source.read(4095, 2)).rejects.toMatchObject({ code: 'source' });
    await expect(source.read(1.5, 2)).rejects.toMatchObject({ code: 'source' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('cancels a pending body read and does not leave a successful partial result', async () => {
    const { source, fetcher } = sourceServer();

    await source.open();

    const controller = new AbortController();
    const canceled = vi.fn();

    fetcher.mockImplementationOnce(
      async () =>
        new Response(new ReadableStream({ cancel: canceled }, { highWaterMark: 0 }), {
          status: 206,
          headers: { 'Content-Range': 'bytes 200-219/4096', ETag: '"v1"' },
        }),
    );

    const reading = source.read(200, 20, controller.signal);

    await Promise.resolve();
    await Promise.resolve();
    controller.abort();

    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(canceled).toHaveBeenCalledTimes(1);
  });

  test('close cannot be undone by a late open response', async () => {
    let respond!: (response: Response) => void;

    const source = new HttpAssetPackSource('/base.exopack', {
      fetch: vi.fn(
        () =>
          new Promise<Response>(resolve => {
            respond = resolve;
          }),
      ) as typeof fetch,
    });
    const opening = source.open();

    source.close();
    respond(rangeResponse(0, 159, 4096));

    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
    expect(() => source.byteLength).toThrow();
    await expect(source.read(0, 1)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
