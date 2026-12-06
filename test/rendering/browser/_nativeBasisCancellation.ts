import { describe, expect, onTestFinished, test } from 'vitest';

import { BasisKtx2Runtime } from '#assets/factories/BasisKtx2Runtime';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';

const fixtures = import.meta.glob<string>('../../fixtures/basis-native/corpus/*.ktx2', { query: '?url', import: 'default', eager: true });
const fixturePath = '../../fixtures/basis-native/corpus/detail-64x64-uastc.ktx2';
const clock = (): number => performance.timeOrigin + performance.now();

interface Reply {
  readonly kind: string;
  readonly id?: number;
  readonly qualification?: {
    readonly completedBlocks: number;
    readonly startedAt?: number;
    readonly cancelReceivedAt?: number;
    readonly completedAt?: number;
  };
}

interface Received {
  readonly reply: Reply;
  readonly arrivedAt: number;
}

/** A valid single-mip UASTC image, with one authored block repeated without recompression. */
const repeatedBlockImage = (template: ArrayBuffer, side: number): ArrayBuffer => {
  const original = new DataView(template);
  const descriptor = parseKtx2Descriptor(template, 'browser cancellation template');
  const dfdOffset = original.getUint32(48, true);
  const dfdLength = original.getUint32(52, true);
  const dataOffset = Math.ceil((104 + dfdLength) / 16) * 16;
  const dataLength = side * side;
  const bytes = new Uint8Array(dataOffset + dataLength);
  const view = new DataView(bytes.buffer);
  bytes.set(new Uint8Array(template, 0, 80));
  bytes.set(new Uint8Array(template, dfdOffset, dfdLength), 104);
  view.setUint32(20, side, true);
  view.setUint32(24, side, true);
  view.setUint32(40, 1, true);
  view.setUint32(44, 0, true);
  view.setUint32(48, 104, true);

  for (const offset of [56, 60, 64, 68, 72, 76]) {
    view.setUint32(offset, 0, true);
  }

  view.setBigUint64(80, BigInt(dataOffset), true);
  view.setBigUint64(88, BigInt(dataLength), true);
  view.setBigUint64(96, BigInt(dataLength), true);
  const block = new Uint8Array(template, descriptor.levels[0]!.offset, 16);

  for (let offset = dataOffset; offset < bytes.length; offset += 16) {
    bytes.set(block, offset);
  }

  return bytes.buffer;
};

/** Browser worker CPU scheduling evidence; this case does not claim a GPU or frame-time measurement. */
export const defineNativeBasisCancellationProbe = (backend: string): void => {
  describe(`${backend} native Basis browser cancellation`, () => {
    test('cancels inside one large mip, acknowledges cleanup and reuses the same worker', async () => {
      const url = fixtures[fixturePath];

      if (url === undefined) {
        throw new Error('Browser cancellation fixture is not served.');
      }

      const response = await fetch(url);

      if (!response.ok) {
        throw new Error(`Browser cancellation fixture: HTTP ${response.status}.`);
      }

      const template = await response.arrayBuffer();
      const small = parseKtx2Descriptor(template, fixturePath);
      const received: Received[] = [];
      const listeners = new Set<(value: Received) => void>();
      const cleanups = new Set<() => void>();
      let workersCreated = 0;
      const runtime = new BasisKtx2Runtime(() => {
        workersCreated++;
        const worker = new Worker(new URL('./_nativeBasisCancellation.worker.ts', import.meta.url), {
          type: 'module',
          name: 'ExoJS native Basis browser cancellation observation',
        });
        worker.addEventListener('message', (event: MessageEvent<Reply>) => {
          const value = { reply: event.data, arrivedAt: clock() };
          received.push(value);

          for (const listener of listeners) {
            listener(value);
          }
        });

        return worker;
      });
      onTestFinished(() => {
        runtime.destroy();

        for (const cleanup of cleanups) {
          cleanup();
        }
      });

      const wait = (kind: string, id?: number, first = 0): Promise<Received> => {
        const matches = (value: Received): boolean => value.reply.kind === kind && (id === undefined || value.reply.id === id);
        const existing = received.slice(first).find(matches);

        if (existing !== undefined) {
          return Promise.resolve(existing);
        }

        return new Promise((resolve, reject) => {
          const cleanup = (): void => {
            clearTimeout(timer);
            listeners.delete(listener);
            cleanups.delete(cleanup);
          };

          const timer = setTimeout(() => {
            cleanup();
            reject(new Error(`Browser worker did not send ${kind}; this is a completion watchdog, not a latency threshold.`));
          }, 20000);

          const listener = (value: Received): void => {
            if (matches(value)) {
              cleanup();
              resolve(value);
            }
          };

          cleanups.add(cleanup);
          listeners.add(listener);
        });
      };

      const expected = await runtime.transcode(template, small, { id: 13 });

      for (let warmup = 0; warmup < 2; warmup++) {
        expect(await runtime.transcode(template, small, { id: 13 })).toEqual(expected);
      }

      const side = 4096;
      const large = repeatedBlockImage(template, side);
      const descriptor = parseKtx2Descriptor(large, '4096x4096 repeated authored UASTC block');
      expect(descriptor.levelCount).toBe(1);
      const controller = new AbortController();
      const started = wait('qualification-started', undefined, received.length);
      const pending = runtime.transcode(large, descriptor, { id: 13 }, controller.signal).then(
        () => ({ status: 'completed', at: clock() }),
        (error: unknown) => {
          if (!(error instanceof Error) || error.name !== 'AbortError') {
            throw error;
          }

          return { status: 'aborted', at: clock() };
        },
      );
      const firstBlock = await started;
      expect(firstBlock.reply.id).toBeTypeOf('number');
      expect(firstBlock.reply.qualification?.completedBlocks).toBe(1);
      await new Promise<void>(resolve => setTimeout(resolve, 10));
      const abortedAt = clock();
      controller.abort();
      const outcome = await pending;
      expect(outcome.status).toBe('aborted');
      const terminal = await wait('cancelled', firstBlock.reply.id);
      const cancellation = await wait('qualification-cancel-received', firstBlock.reply.id);
      const progress = terminal.reply.qualification;
      const totalBlocks = (side * side) / 16;
      expect(progress).toBeDefined();
      expect(progress!.completedBlocks, 'at least one block decoded before abort').toBeGreaterThan(0);
      expect(progress!.completedBlocks, 'worker stopped before finishing its only mip').toBeLessThan(totalBlocks);
      expect(Number.isFinite(progress!.startedAt)).toBe(true);
      expect(Number.isFinite(progress!.cancelReceivedAt)).toBe(true);
      expect(Number.isFinite(progress!.completedAt)).toBe(true);
      expect(progress!.completedAt! - progress!.cancelReceivedAt!, 'worker-local cleanup follows receipt').toBeGreaterThanOrEqual(0);
      expect(received.some(value => value.reply.kind === 'result' && value.reply.id === firstBlock.reply.id)).toBe(false);
      expect(cancellation.reply.qualification?.completedBlocks).toBe(progress!.completedBlocks);
      expect(await runtime.transcode(template, small, { id: 13 })).toEqual(expected);
      expect(workersCreated, 'same initialized worker recovered').toBe(1);
      console.info(
        'NATIVE_BASIS_BROWSER_CANCELLATION',
        JSON.stringify({
          backend,
          userAgent: navigator.userAgent,
          source: '4096x4096 single-mip repeated authored UASTC block',
          target: 'RGBA8',
          totalBlocks,
          completedBlocks: progress!.completedBlocks,
          startedAtMs: firstBlock.reply.qualification?.startedAt,
          abortedAtMs: abortedAt,
          abortToRejectMs: outcome.at - abortedAt,
          abortToWorkerCancelReceiptMs: progress!.cancelReceivedAt! - abortedAt,
          cancelReceiptToWorkerCleanupMs: progress!.completedAt! - progress!.cancelReceivedAt!,
          abortToCleanupAcknowledgementMs: terminal.arrivedAt - abortedAt,
          recoveredSameWorker: true,
        }),
      );
    });
  });
};
