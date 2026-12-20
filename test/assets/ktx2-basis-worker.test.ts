import { afterEach, describe, expect, test, vi } from 'vitest';

import { BasisKtx2Runtime } from '#assets/factories/BasisKtx2Runtime';

class FakeWorker {
  public static instances: FakeWorker[] = [];
  public onmessage: ((event: MessageEvent) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public onmessageerror: (() => void) | null = null;
  public messages: Array<{ kind: string; id?: number; buffer?: ArrayBuffer }> = [];
  public terminated = false;

  public constructor(public readonly url?: URL) {
    FakeWorker.instances.push(this);
  }

  public postMessage(message: { kind: string; id?: number; buffer?: ArrayBuffer }): void {
    this.messages.push(message);
  }

  public terminate(): void {
    this.terminated = true;
  }

  public reply(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}
const descriptor = {
  pixelWidth: 4,
  pixelHeight: 4,
  levelCount: 1,
  dfd: { hasAlpha: true, colorPrimaries: 1, transferFunction: 1, flags: 0 },
  universal: 'uastc',
} as const;
const run = (runtime: BasisKtx2Runtime, signal?: AbortSignal) => runtime.transcode(new ArrayBuffer(16), descriptor, { id: 13 }, signal);

const ready = async (): Promise<FakeWorker> => {
  const worker = FakeWorker.instances[0]!;
  worker.reply({ kind: 'ready' });
  await Promise.resolve();

  return worker;
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeWorker.instances = [];
});

describe('Basis worker lifecycle', () => {
  test('the capability probe waits for the same worker that handles transcoding', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const controller = new AbortController();
    const cancelled = runtime.supportsTranscoding(controller.signal);
    const supported = runtime.supportsTranscoding();
    const request = run(runtime);

    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    const worker = await ready();
    expect(await supported).toBe(true);
    expect(FakeWorker.instances).toHaveLength(1);
    worker.reply({ kind: 'result', id: worker.messages.at(-1)!.id, levels: [] });
    expect(await request).toEqual([]);
    runtime.destroy();
  });

  test('worker construction policy denial is unavailable and broken worker startup is an error', async () => {
    const blocked = new BasisKtx2Runtime(() => {
      throw new DOMException('The page policy prohibits module workers.', 'SecurityError');
    });
    expect(await blocked.supportsTranscoding()).toBe(false);
    blocked.destroy();

    vi.stubGlobal('Worker', FakeWorker);
    const broken = new BasisKtx2Runtime();
    const supported = broken.supportsTranscoding();
    FakeWorker.instances[0]!.reply({ kind: 'fatal', message: 'worker module failed' });
    await expect(supported).rejects.toThrow('worker module failed');
    broken.destroy();
  });

  test.each([
    { realm: 'document', policyFirst: true },
    { realm: 'document', policyFirst: false },
    { realm: 'worker', policyFirst: true },
    { realm: 'worker', policyFirst: false },
  ])('correlates a denial in the $realm realm with policy event first=$policyFirst', async ({ realm, policyFirst }) => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const target = realm === 'worker' ? new EventTarget() : document;
    const add = vi.spyOn(target, 'addEventListener');
    const remove = vi.spyOn(target, 'removeEventListener');

    if (realm === 'worker') {
      vi.stubGlobal('document', undefined);
      vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
      vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
    }

    const runtime = new BasisKtx2Runtime();

    try {
      const supported = runtime.supportsTranscoding();
      const worker = FakeWorker.instances[0]!;
      const listener = add.mock.calls.find(([type]) => type === 'securitypolicyviolation')?.[1] as EventListener;
      const policy = { isTrusted: true, disposition: 'enforce', effectiveDirective: 'worker-src', blockedURI: worker.url!.href };
      const error = (): void => worker.onerror?.({ preventDefault() {} } as ErrorEvent);
      (policyFirst ? () => listener(policy as SecurityPolicyViolationEvent) : error)();
      await vi.advanceTimersByTimeAsync(25);
      (policyFirst ? error : () => listener(policy as SecurityPolicyViolationEvent))();
      expect(await supported).toBe(false);
      expect(remove).toHaveBeenCalledWith('securitypolicyviolation', listener);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      runtime.destroy();
      add.mockRestore();
      remove.mockRestore();
    }
  });

  test('lazy initialization is shared and concurrent requests are processed in bounded order', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    expect(FakeWorker.instances).toHaveLength(0);
    const first = run(runtime),
      second = run(runtime);
    const worker = await ready();
    expect(worker.messages.filter(message => message.kind === 'init')).toHaveLength(1);
    expect(worker.messages.filter(message => message.kind === 'transcode')).toHaveLength(1);
    const firstId = worker.messages.at(-1)!.id;
    worker.reply({ kind: 'result', id: firstId, levels: [new Uint8Array([1])] });
    const secondId = worker.messages.at(-1)!.id;
    expect(firstId).not.toBe(secondId);
    expect(worker.messages.filter(message => message.kind === 'transcode')).toHaveLength(2);
    worker.reply({ kind: 'result', id: secondId, levels: [new Uint8Array([2])] });
    expect((await first)[0]).toEqual(new Uint8Array([1]));
    expect((await second)[0]).toEqual(new Uint8Array([2]));
    const third = run(runtime);
    await Promise.resolve();
    worker.reply({ kind: 'result', id: worker.messages.at(-1)!.id, levels: [new Uint8Array([3])] });
    expect((await third)[0]).toEqual(new Uint8Array([3]));
    expect(FakeWorker.instances).toHaveLength(1);
    runtime.destroy();
    expect(worker.terminated).toBe(true);
  });

  test.each([false, true])('abort settles while initialization/processing is pending (ready=%s)', async initialized => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime(),
      controller = new AbortController();
    const job = run(runtime, controller.signal);
    const outcome = Promise.allSettled([job]);
    const worker = FakeWorker.instances[0]!;

    if (initialized) {
      await ready();
    }

    controller.abort();
    expect(await outcome).toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);

    expect(worker.messages.filter(message => message.kind === 'transcode')).toHaveLength(initialized ? 1 : 0);

    if (initialized) {
      worker.reply({ kind: 'cancelled', id: worker.messages.find(message => message.kind === 'transcode')!.id });
    }

    const next = run(runtime);
    const active = FakeWorker.instances.at(-1)!;
    expect(worker.terminated).toBe(!initialized);
    active.reply({ kind: 'ready' });
    active.reply({ kind: 'result', id: active.messages.at(-1)!.id, levels: [] });
    expect(await next).toEqual([]);
    runtime.destroy();
  });

  test('bounds a shared startup and discards late notifications before retry', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const outcomes = Promise.allSettled([runtime.supportsTranscoding(), runtime.supportsTranscoding(), run(runtime)]);
    const stalled = FakeWorker.instances[0]!;
    const lateReady = stalled.onmessage!;
    const lateError = stalled.onerror!;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await outcomes).toMatchObject(
      Array.from({ length: 3 }, () => ({
        status: 'rejected',
        reason: { message: expect.stringMatching(/did not acknowledge startup/) },
      })),
    );
    expect(stalled.terminated).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const next = runtime.supportsTranscoding();
    const replacement = FakeWorker.instances[1]!;
    lateReady({ data: { kind: 'ready' } } as MessageEvent);
    lateError({ message: 'stale', preventDefault() {} } as ErrorEvent);
    await vi.advanceTimersByTimeAsync(9999);
    replacement.reply({ kind: 'ready' });
    expect(await next).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    runtime.destroy();
  });

  test('destroy settles a startup probe and clears its deadline', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const result = Promise.allSettled([runtime.supportsTranscoding()]);
    runtime.destroy();
    expect(await result).toMatchObject([{ status: 'rejected', reason: { message: expect.stringMatching(/destroyed/) } }]);
    expect(FakeWorker.instances[0]!.terminated).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(['worker', 'message'])('propagates %s failure to every request and terminates', async mode => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const outcomes = Promise.allSettled([run(runtime), run(runtime)]);
    const worker = FakeWorker.instances[0]!;

    if (mode === 'worker') {
      worker.onerror?.({ message: 'worker failed', preventDefault() {} } as ErrorEvent);
    } else {
      worker.onmessageerror?.();
    }

    expect(await outcomes).toMatchObject([
      { status: 'rejected', reason: { message: expect.stringMatching(/failed/) } },
      { status: 'rejected', reason: { message: expect.stringMatching(/failed/) } },
    ]);
    expect(worker.terminated).toBe(true);
    const recovered = run(runtime);
    const replacement = FakeWorker.instances[1]!;
    replacement.reply({ kind: 'ready' });
    replacement.reply({ kind: 'result', id: replacement.messages.at(-1)!.id, levels: [] });
    expect(await recovered).toEqual([]);
    runtime.destroy();
  });

  test('retries worker initialization after a transient failure', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const first = Promise.allSettled([run(runtime), run(runtime)]);
    FakeWorker.instances[0]!.reply({ kind: 'fatal', message: 'WASM init failed' });
    expect(await first).toMatchObject([
      { status: 'rejected', reason: { message: 'WASM init failed' } },
      { status: 'rejected', reason: { message: 'WASM init failed' } },
    ]);
    const second = run(runtime);
    const worker = FakeWorker.instances[1]!;
    expect(worker).toBeDefined();
    worker.reply({ kind: 'ready' });
    await Promise.resolve();
    worker.reply({ kind: 'result', id: worker.messages.at(-1)!.id, levels: [] });
    expect(await second).toEqual([]);
    runtime.destroy();
  });

  test('request failure does not poison other requests; destroy rejects pending work', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const bad = Promise.allSettled([run(runtime)]);
    const good = run(runtime);
    const worker = await ready();
    worker.reply({ kind: 'error', id: worker.messages.at(-1)!.id, message: 'malformed' });
    worker.reply({ kind: 'result', id: worker.messages.at(-1)!.id, levels: [] });
    expect(await bad).toMatchObject([{ status: 'rejected', reason: { message: 'malformed' } }]);
    expect(await good).toEqual([]);
    const pending = Promise.allSettled([run(runtime)]);
    runtime.destroy();
    expect(await pending).toMatchObject([{ status: 'rejected', reason: { message: expect.stringMatching(/destroyed/) } }]);
    await expect(run(runtime)).rejects.toThrow(/destroyed/);
  });

  test('copies only active input and retains the source-cache buffer', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const source = new Uint8Array([1, 2, 3, 4]).buffer;
    const copy = vi.spyOn(source, 'slice');
    const jobs = Promise.all([runtime.transcode(source, descriptor, { id: 13 }), runtime.transcode(source, descriptor, { id: 13 })]);
    expect(copy).not.toHaveBeenCalled();
    const worker = await ready();
    expect(copy).toHaveBeenCalledTimes(1);
    expect(worker.messages.at(-1)!.buffer).not.toBe(source);
    expect(new Uint8Array(source)).toEqual(new Uint8Array([1, 2, 3, 4]));
    worker.reply({ kind: 'result', id: worker.messages.at(-1)!.id, levels: [] });
    expect(copy).toHaveBeenCalledTimes(2);
    worker.reply({ kind: 'result', id: worker.messages.at(-1)!.id, levels: [] });
    await jobs;
    runtime.destroy();
  });

  test('active cancellation waits for cleanup acknowledgement before allocating the next input', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const controller = new AbortController();
    const aborted = Promise.allSettled([run(runtime, controller.signal)]);
    const next = run(runtime);
    const worker = await ready();
    const first = worker.messages.at(-1)!.id;
    controller.abort();
    expect(await aborted).toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    expect(worker.messages.filter(message => message.kind === 'transcode')).toHaveLength(1);
    worker.reply({ kind: 'cancelled', id: first });
    expect(worker.messages.filter(message => message.kind === 'transcode')).toHaveLength(2);
    worker.reply({ kind: 'result', id: worker.messages.at(-1)!.id, levels: [] });
    expect(await next).toEqual([]);
    runtime.destroy();
  });

  test('bounds pending requests before worker initialization and releases every queued request on destroy', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const queued = Promise.allSettled(Array.from({ length: 32 }, () => run(runtime)));
    await expect(run(runtime)).rejects.toThrow(/32 requests/);
    runtime.destroy();
    expect((await queued).every(result => result.status === 'rejected')).toBe(true);
    expect(FakeWorker.instances[0]!.terminated).toBe(true);
  });

  test('ignores stale worker events after recovering from a worker crash', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const runtime = new BasisKtx2Runtime();
    const old = Promise.allSettled([run(runtime)]);
    const retired = await ready();
    retired.onmessageerror?.();
    await old;
    const next = run(runtime);
    retired.reply({ kind: 'fatal', message: 'late event' });
    const replacement = FakeWorker.instances[1]!;
    replacement.reply({ kind: 'ready' });
    replacement.reply({ kind: 'result', id: replacement.messages.at(-1)!.id, levels: [] });
    expect(await next).toEqual([]);
    runtime.destroy();
  });
});
