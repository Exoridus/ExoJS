import type { BrowserCommandContext } from 'vitest/node';

import { type GraphicsBrowserProfile, parseGraphicsBrowserProfile } from './browserProfile.ts';

export interface GraphicsBenchmarkOptions {
  readonly browserProfile: GraphicsBrowserProfile;
  readonly workload: string;
  readonly mode: 'cpu' | 'alloc' | 'gpu';
  readonly representation: 'ordinary-graphics' | 'compiled-snapshot';
  readonly frames: number;
  readonly warmup: number;
}

export interface GraphicsHeapUsage {
  readonly usedSize: number;
  readonly totalSize: number;
  readonly embedderHeapUsedSize?: number;
  readonly backingStorageSize?: number;
}

const positive = (key: string, fallback: number): number => {
  const value = Number(process.env[key] ?? fallback);

  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${key} must be a positive integer.`);
  }

  return value;
};

export const getGraphicsBenchmarkOptions = (): GraphicsBenchmarkOptions => {
  const mode = process.env['EXOJS_GRAPHICS_BENCH_MODE'] ?? 'cpu';
  const representation = process.env['EXOJS_GRAPHICS_BENCH_REPRESENTATION'] ?? 'ordinary-graphics';

  if (mode !== 'cpu' && mode !== 'alloc' && mode !== 'gpu') {
    throw new Error(`Unknown Graphics benchmark mode: ${mode}`);
  }

  if (representation !== 'ordinary-graphics' && representation !== 'compiled-snapshot') {
    throw new Error(`Unknown Graphics representation: ${representation}`);
  }

  return {
    browserProfile: parseGraphicsBrowserProfile(process.env['EXOJS_GRAPHICS_BROWSER_PROFILE']),
    workload: process.env['EXOJS_GRAPHICS_BENCH_WORKLOAD'] ?? 'small-ui',
    mode,
    representation,
    frames: positive('EXOJS_GRAPHICS_BENCH_FRAMES', 80),
    warmup: positive('EXOJS_GRAPHICS_BENCH_WARMUP', 20),
  };
};

/** A Node sink is necessary: browser console messages are not evidence transport. */
export const emitGraphicsRecord = (_ctx: BrowserCommandContext, record: unknown): number => {
  process.stdout.write(`\n__EXOJS_GRAPHICS_BENCH__${JSON.stringify(record)}\n`);

  return 0;
};

export const readGraphicsHeapUsage = async (ctx: BrowserCommandContext): Promise<GraphicsHeapUsage> => {
  const { context, page } = ctx as BrowserCommandContext & {
    readonly page: object;
    readonly context: {
      newCDPSession(page: object): Promise<{
        send(method: string): Promise<unknown>;
        detach(): Promise<void>;
      }>;
    };
  };
  const session = await context.newCDPSession(page);

  try {
    await session.send('HeapProfiler.collectGarbage');

    return (await session.send('Runtime.getHeapUsage')) as GraphicsHeapUsage;
  } finally {
    await session.detach();
  }
};
