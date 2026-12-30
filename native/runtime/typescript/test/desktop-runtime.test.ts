import assert from 'node:assert/strict';
import { test } from 'node:test';

import { connectDesktop } from '../src/connectDesktop.ts';
import { DesktopError } from '../src/DesktopError.ts';
import { DesktopRuntime, readBoundedBody } from '../src/DesktopRuntime.ts';
import type { DesktopEnvironment } from '../src/desktopTypes.ts';

const endpoint = 'https://app.exo.invalid';
const metadata: DesktopEnvironment = {
  protocolVersion: 1,
  host: { name: 'contract-test', version: '1.0', browserVersion: 'recorded-test', platform: 'test', architecture: 'x64' },
  profile: 'release',
  capabilities: {
    files: { content: true, saves: true, config: false, cache: false },
    window: { fullscreen: true },
    shutdown: true,
    cancellation: true,
  },
  limits: { maxReadBytes: 16_777_216, maxWriteBytes: 4_194_304, maxConcurrentRequests: 2 },
  rendering: { configured: 'auto' },
};

const protocolError = (error: unknown): boolean => error instanceof DesktopError && error.code === 'protocol';
const codeError =
  (code: DesktopError['code']) =>
  (error: unknown): boolean =>
    error instanceof DesktopError && error.code === code;

const fixture = (size = 32n) => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = input.toString();
    requests.push({ url, init });

    if (url.endsWith('/__exo/runtime')) {
      return Response.json(metadata);
    }

    if (init.method === 'HEAD') {
      return new Response(null, { headers: { 'Content-Length': size.toString() } });
    }

    if (init.method === 'PUT') {
      return new Response(null, { status: 204 });
    }

    if (init.method === 'POST') {
      return Response.json({ ok: true });
    }

    const range = new Headers(init.headers).get('Range');
    const match = /^bytes=(\d+)-(\d+)$/u.exec(range ?? '');
    assert.ok(match);
    const start = BigInt(match[1]!);
    const end = BigInt(match[2]!);
    const bytes = Uint8Array.from({ length: Number(end - start + 1n) }, (_, index) => Number((start + BigInt(index)) % 251n));

    return new Response(bytes, {
      status: 206,
      headers: { 'Content-Length': bytes.length.toString(), 'Content-Range': `bytes ${start}-${end}/${size}` },
    });
  };

  return { requests, fetcher };
};

test('ordinary browser imports and connection attempts perform no network requests', async () => {
  let called = false;
  const result = await connectDesktop({
    fetch: async () => {
      called = true;
      throw new Error('unexpected network request');
    },
  });
  assert.equal(result, null);
  assert.equal(called, false);
});

test('handshake facts are immutable and hardware features remain dynamic', async () => {
  const transport = fixture();
  const runtime = await connectDesktop({ endpoint, fetch: transport.fetcher });
  assert.ok(runtime);
  assert.equal(runtime.environment.host.browserVersion, 'recorded-test');
  assert.equal(Object.isFrozen(runtime.environment.capabilities.files), true);
  assert.equal('webgpuAdapter' in runtime.environment, false);
  runtime.dispose();
});

test('remote, credential-bearing and path-bearing endpoints are rejected before fetch', async () => {
  for (const address of [
    'https://example.com',
    'https://app.exo.invalid/secret',
    'https://user@app.exo.invalid',
    'http://127.0.0.1.evil:8123',
    'http://localhost',
  ]) {
    await assert.rejects(
      connectDesktop({
        endpoint: address,
        fetch: async () => {
          throw new Error('must not fetch');
        },
      }),
      protocolError,
    );
  }
});

test('protocol version and unsafe host limits are rejected', async () => {
  for (const value of [
    { ...metadata, protocolVersion: 2 },
    { ...metadata, capabilities: { ...metadata.capabilities, files: { content: 'yes' } } },
    { ...metadata, limits: { ...metadata.limits, maxReadBytes: 2 ** 32 } },
    { ...metadata, limits: { ...metadata.limits, maxConcurrentRequests: 0 } },
  ]) {
    await assert.rejects(connectDesktop({ endpoint, fetch: async () => Response.json(value) }), protocolError);
  }
});

test('random access preserves offsets above 4 GiB and Number.MAX_SAFE_INTEGER', async () => {
  const size = 9_007_199_254_741_999n;
  const transport = fixture(size);
  const runtime = await connectDesktop({ endpoint, fetch: transport.fetcher });
  const source = await runtime!.openFile('content', 'world/data.bin');
  assert.equal(source.size, size);

  for (const offset of [4_294_967_301n, 9_007_199_254_741_017n]) {
    const actual = await source.read(offset, 13);
    const expected = Uint8Array.from({ length: 13 }, (_, index) => Number((offset + BigInt(index)) % 251n));
    assert.deepEqual(actual, expected);
    assert.equal(new Headers(transport.requests.at(-1)!.init.headers).get('Range'), `bytes=${offset}-${offset + 12n}`);
  }

  source.close();
  runtime!.dispose();
});

test('zero-byte reads at EOF avoid transport; negative, fractional, overflowing and oversized ranges fail', async () => {
  const transport = fixture();
  const runtime = new DesktopRuntime(metadata, endpoint, transport.fetcher);
  const source = await runtime.openFile('content', 'data.bin');
  assert.deepEqual(await source.read(32n, 0), new Uint8Array());
  assert.equal(transport.requests.length, 1);

  for (const [offset, length] of [
    [-1n, 1],
    [31n, 2],
    [33n, 0],
    [0n, 0.5],
    [0n, -1],
    [0n, 16_777_217],
  ] as const) {
    await assert.rejects(source.read(offset, length), codeError('bounds'));
  }

  runtime.dispose();
});

test('paths reject traversal, alternate streams, encoded separators and Windows aliases', async () => {
  const transport = fixture();
  const runtime = new DesktopRuntime(metadata, endpoint, transport.fetcher);

  for (const path of [
    '../key',
    '/key',
    'a//b',
    './a',
    'a\\b',
    'C:secret',
    'save.json:stream',
    '%2e%2e/a',
    'NUL',
    'com1.txt',
    'COM0',
    'COM¹.txt',
    'CONIN$',
    'CLOCK$',
    'x /b',
    'x./b',
    'a\u0000b',
    'a*b',
    'a|b',
    'a"b',
    '\ud800',
    'é'.repeat(128),
    `${'a/'.repeat(1023)}xyz`,
  ]) {
    await assert.rejects(runtime.openFile('content', path), codeError('invalid-path'));
  }

  assert.equal(transport.requests.length, 0);
  await runtime.openFile('content', 'art/café image.png');
  assert.equal(transport.requests.at(-1)!.url, `${endpoint}/__exo/fs/content/art/caf%C3%A9%20image.png`);
  runtime.dispose();
});

test('missing, malformed and uint64-overflow Content-Length fail before creating a source', async () => {
  for (const value of [null, '-1', '1e6', '1.5', '18446744073709551616']) {
    const runtime = new DesktopRuntime(
      metadata,
      endpoint,
      async () => new Response(null, { headers: value === null ? {} : { 'Content-Length': value } }),
    );
    await assert.rejects(runtime.openFile('content', 'data.bin'), protocolError);
    runtime.dispose();
  }
});

test('an ignored range response cannot silently return an entire file', async () => {
  const runtime = new DesktopRuntime(metadata, endpoint, async (_input, init) =>
    init?.method === 'HEAD' ? new Response(null, { headers: { 'Content-Length': '32' } }) : new Response(new Uint8Array(32)),
  );
  const source = await runtime.openFile('content', 'data.bin');
  await assert.rejects(source.read(4n, 4), codeError('host'));
  runtime.dispose();
});

test('mismatched range, changed size, short body and extra bytes fail', async () => {
  for (const [contentRange, bytes] of [
    ['bytes 1-4/32', 4],
    ['bytes 4-7/33', 4],
    ['bytes 4-7/32', 3],
    ['bytes 4-7/32', 5],
  ] as const) {
    const runtime = new DesktopRuntime(metadata, endpoint, async (_input, init) =>
      init?.method === 'HEAD'
        ? new Response(null, { headers: { 'Content-Length': '32' } })
        : new Response(new Uint8Array(bytes), { status: 206, headers: { 'Content-Range': contentRange } }),
    );
    const source = await runtime.openFile('content', 'data.bin');
    await assert.rejects(source.read(4n, 4), protocolError);
    runtime.dispose();
  }
});

test('unknown-length responses are bounded and cancel excess streams', async () => {
  let canceled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(20));
    },
    cancel() {
      canceled = true;
    },
  });
  await assert.rejects(readBoundedBody(new Response(body), 8), protocolError);
  assert.equal(canceled, true);
});

test('writes send bounded octets, preserve caller bytes and forbid installed content', async () => {
  const transport = fixture();
  const runtime = new DesktopRuntime(metadata, endpoint, transport.fetcher);
  const bytes = new Uint8Array([0, 17, 255]);
  const writing = runtime.writeFile('saves', 'slot/one.bin', bytes);
  bytes[0] = 99;
  await writing;
  const request = transport.requests.at(-1)!;
  assert.deepEqual(request.init.body, new Uint8Array([0, 17, 255]));
  assert.equal(new Headers(request.init.headers).get('Content-Type'), 'application/octet-stream');
  await assert.rejects(runtime.writeFile('content' as 'saves', 'data.bin', bytes), codeError('unsupported'));
  await assert.rejects(runtime.writeFile('cache', 'data.bin', bytes), codeError('unsupported'));
  await assert.rejects(runtime.writeFile('saves', 'data.bin', new Uint8Array(4_194_305)), codeError('bounds'));
  runtime.dispose();
});

test('source close and runtime dispose reject further reads', async () => {
  const runtime = new DesktopRuntime(metadata, endpoint, fixture().fetcher);
  const source = await runtime.openFile('content', 'data.bin');
  source.close();
  source.close();
  await assert.rejects(source.read(0n, 0), codeError('closed'));
  runtime.dispose();
  runtime.dispose();
  await assert.rejects(runtime.openFile('content', 'data.bin'), codeError('closed'));
});

test('pre-aborted operations never reach transport', async () => {
  const transport = fixture();
  const runtime = new DesktopRuntime(metadata, endpoint, transport.fetcher);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(runtime.openFile('content', 'data.bin', controller.signal), { name: 'AbortError' });
  assert.equal(transport.requests.length, 0);
  runtime.dispose();
});

test('negotiated operations have unique bounded identities and completed requests are not canceled', async () => {
  const transport = fixture();
  const controller = new AbortController();
  const runtime = await connectDesktop({ endpoint, fetch: transport.fetcher, signal: controller.signal });
  const source = await runtime!.openFile('content', 'data.bin', controller.signal);
  await source.read(0n, 4, controller.signal);
  await runtime!.writeFile('saves', 'slot.bin', new Uint8Array([42]), controller.signal);
  await runtime!.setFullscreen(true, controller.signal);
  controller.abort();
  source.close();
  runtime!.dispose();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(transport.requests.length, 5);
  assert.equal(new Headers(transport.requests[0]!.init.headers).has('X-Exo-Request-Id'), false);
  const ids = transport.requests.slice(1).map(request => new Headers(request.init.headers).get('X-Exo-Request-Id'));
  assert.equal(new Set(ids).size, ids.length);

  for (const id of ids) {
    assert.match(id!, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u);
  }
});

test('cancel bypasses a saturated request gate with the original identity and independent signal', async () => {
  const operations: Array<{ url: string; init: RequestInit }> = [];
  const runtime = new DesktopRuntime(
    { ...metadata, limits: { ...metadata.limits, maxConcurrentRequests: 1 } },
    endpoint,
    async (input, init = {}) => {
      operations.push({ url: input.toString(), init });

      if (input.toString().endsWith('/__exo/cancel')) {
        assert.equal(init.signal!.aborted, false);

        return Response.json({ ok: true });
      }

      return new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }),
      );
    },
    0,
  );
  const controller = new AbortController();
  const request = runtime.openFile('content', 'data.bin', controller.signal);
  const failed = assert.rejects(request, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await failed;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(operations.length, 2);
  const original = operations[0]!.init;
  const cancel = operations[1]!;
  assert.equal(cancel.url, `${endpoint}/__exo/cancel`);
  assert.equal(cancel.init.method, 'POST');
  assert.equal(cancel.init.body, '{}');
  assert.equal(cancel.init.keepalive, true);
  assert.equal(cancel.init.credentials, 'omit');
  assert.equal(cancel.init.redirect, 'error');
  assert.equal(new Headers(cancel.init.headers).get('Content-Type'), 'application/json');
  assert.equal(new Headers(cancel.init.headers).get('X-Exo-Request-Id'), new Headers(original.headers).get('X-Exo-Request-Id'));
  assert.notEqual(cancel.init.signal, original.signal);
  runtime.dispose();
});

test('handshakes use fetch abort without assuming a negotiated native cancellation service', async () => {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(input.toString());

    if (input.toString().endsWith('/__exo/cancel')) {
      throw new Error('Best-effort native cancellation delivery failed');
    }

    return new Promise((_resolve, reject) =>
      init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }),
    );
  };
  const before = new AbortController();
  before.abort();
  await assert.rejects(connectDesktop({ endpoint, fetch: fetcher, signal: before.signal }), { name: 'AbortError' });
  assert.deepEqual(calls, []);
  const active = new AbortController();
  const connecting = connectDesktop({ endpoint, fetch: fetcher, signal: active.signal });
  const rejected = assert.rejects(connecting, { name: 'AbortError' });
  active.abort();
  await rejected;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [`${endpoint}/__exo/runtime`]);
});

test('unsupported native cancellation leaves no IDs or cancel POST while fetch abort still works', async () => {
  const calls: RequestInit[] = [];
  const runtime = new DesktopRuntime(
    { ...metadata, capabilities: { ...metadata.capabilities, cancellation: false } },
    endpoint,
    async (_input, init = {}) => {
      calls.push(init);

      return new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }),
      );
    },
  );
  const request = runtime.openFile('content', 'data.bin');
  const rejected = assert.rejects(request, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  runtime.dispose();
  await rejected;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(new Headers(calls[0]!.headers).has('X-Exo-Request-Id'), false);
});

test('queue backpressure and active/queued cancellation release all requests', async () => {
  let active = 0;
  let peak = 0;
  let dispatched = 0;
  const cancellations: RequestInit[] = [];
  const runtime = new DesktopRuntime(
    metadata,
    endpoint,
    async (input, init) => {
      if (input.toString().endsWith('/__exo/cancel')) {
        cancellations.push(init!);

        return Response.json({ ok: true });
      }

      active++;
      dispatched++;
      peak = Math.max(peak, active);

      return new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener(
          'abort',
          () => {
            active--;
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      });
    },
    1,
  );
  const controller = new AbortController();
  const first = runtime.openFile('content', 'a.bin');
  const second = runtime.openFile('content', 'b.bin');
  const queued = runtime.openFile('content', 'c.bin', controller.signal);
  const canceledQueued = assert.rejects(queued, { name: 'AbortError' });
  await assert.rejects(runtime.openFile('content', 'd.bin'), codeError('busy'));
  controller.abort();
  await canceledQueued;
  const canceledFirst = assert.rejects(first, { name: 'AbortError' });
  const canceledSecond = assert.rejects(second, { name: 'AbortError' });
  runtime.dispose();
  await Promise.all([canceledFirst, canceledSecond]);
  assert.equal(peak, 2);
  assert.equal(dispatched, 2);
  assert.equal(active, 0);
  assert.equal(cancellations.length, 2);
  assert.equal(new Set(cancellations.map(request => new Headers(request.headers).get('X-Exo-Request-Id'))).size, 2);
});

test('source close cancels active binary transfer without closing other sources', async () => {
  let activeSignal: AbortSignal | undefined;
  const transport = fixture();
  const runtime = new DesktopRuntime(metadata, endpoint, async (input, init) => {
    if (init?.method === 'HEAD' || input.toString().endsWith('other.bin') || input.toString().endsWith('/__exo/cancel')) {
      return transport.fetcher(input, init);
    }

    activeSignal = init?.signal ?? undefined;

    return new Promise<Response>((_resolve, reject) => {
      activeSignal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
  });
  const source = await runtime.openFile('content', 'data.bin');
  const other = await runtime.openFile('content', 'other.bin');
  const read = source.read(0n, 4);
  await new Promise(resolve => setImmediate(resolve));
  const rejected = assert.rejects(read, { name: 'AbortError' });
  source.close();
  await rejected;
  assert.equal(activeSignal?.aborted, true);
  assert.deepEqual(await other.read(0n, 4), new Uint8Array([0, 1, 2, 3]));
  runtime.dispose();
});

test('control requests are explicit and acknowledgement validation is strict', async () => {
  const transport = fixture();
  const runtime = new DesktopRuntime(metadata, endpoint, transport.fetcher);
  await runtime.setFullscreen(true);
  await runtime.quit();
  await runtime.acknowledgeShutdown();
  assert.deepEqual(
    transport.requests.map(request => JSON.parse(request.init.body as string)),
    [{ action: 'window.fullscreen', enabled: true }, { action: 'quit' }, { action: 'shutdown.complete' }],
  );
  const broken = new DesktopRuntime(metadata, endpoint, async () => Response.json({ ok: false }));
  await assert.rejects(broken.quit(), protocolError);
  runtime.dispose();
  broken.dispose();
});

test('cooperative shutdown awaits teardown exactly once before acknowledging', async () => {
  const events = new EventTarget();
  const order: string[] = [];
  const runtime = new DesktopRuntime(metadata, endpoint, async () => {
    order.push('ack');
    return Response.json({ ok: true });
  });
  const remove = runtime.onShutdown(async () => {
    await Promise.resolve();
    order.push('destroy');
  }, events);
  events.dispatchEvent(new Event('exo:shutdown'));
  events.dispatchEvent(new Event('exo:shutdown'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['destroy', 'ack']);
  remove();
  runtime.dispose();
});

test('failed teardown reports an error without claiming successful acknowledgement', async () => {
  const events = new EventTarget();
  let error: unknown;
  events.addEventListener('exo:shutdown-error', event => {
    error = (event as CustomEvent).detail;
  });
  const runtime = new DesktopRuntime(metadata, endpoint, async () => {
    throw new Error('must not acknowledge');
  });
  runtime.onShutdown(() => {
    throw new Error('teardown failed');
  }, events);
  events.dispatchEvent(new Event('exo:shutdown'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((error as Error).message, 'teardown failed');
  runtime.dispose();
});
