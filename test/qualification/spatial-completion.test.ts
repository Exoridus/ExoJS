import type { RenderBackend } from '@codexo/exojs/rendering/sdk';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { finishMeasuredFrames } from '../../scripts/qualification/spatial/completion';
import type { BrowserObservation } from '../../scripts/qualification/spatial/contracts';

const deferred = (): { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } => {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });

  return { promise, resolve, reject };
};

const state = (): Pick<BrowserObservation, 'status' | 'queueDrainWallMs'> => ({ status: 'running', queueDrainWallMs: null });
const gpu = (capture: () => Promise<void>): RenderBackend =>
  ({ backendType: 'webgpu', device: { queue: { onSubmittedWorkDone: capture } } }) as unknown as RenderBackend;
const gl = (context: object): RenderBackend => ({ backendType: 'webgl2', context }) as unknown as RenderBackend;
const constants = { SYNC_GPU_COMMANDS_COMPLETE: 1, ALREADY_SIGNALED: 2, CONDITION_SATISFIED: 3, WAIT_FAILED: 4, TIMEOUT_EXPIRED: 5 };

const failure =
  (target: ReturnType<typeof state>, errors: unknown[]) =>
  (error: unknown): void => {
    target.status = 'failed';
    errors.push(error);
  };

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('spatial benchmark completion boundary', () => {
  test('inserts and flushes the GL fence before stop can enqueue resource teardown', async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const fence = {};
    const context = {
      ...constants,
      fenceSync: vi.fn(() => {
        events.push('fence');

        return fence;
      }),
      flush: vi.fn(() => {
        events.push('flush');
      }),
      clientWaitSync: vi.fn().mockReturnValueOnce(constants.TIMEOUT_EXPIRED).mockReturnValue(constants.CONDITION_SATISFIED),
      deleteSync: vi.fn(),
    };
    const target = state();
    const errors: unknown[] = [];
    const finished = finishMeasuredFrames(
      gl(context),
      () => {
        events.push('stop');
      },
      target,
      failure(target, errors),
    );
    await vi.advanceTimersByTimeAsync(1);
    await finished;
    expect(events).toEqual(['fence', 'flush', 'stop']);
    expect(context.fenceSync).toHaveBeenCalledWith(constants.SYNC_GPU_COMMANDS_COMPLETE, 0);
    expect(context.clientWaitSync).toHaveBeenCalledWith(fence, 0, 0);
    expect(context.deleteSync).toHaveBeenCalledExactlyOnceWith(fence);
    expect(errors).toEqual([]);
    expect(target.status).toBe('complete');
  });

  test('captures the WebGPU submitted-work promise before stop adds later work', async () => {
    const frame = deferred();
    const teardown = deferred();
    const events: string[] = [];
    let stopped = false;
    const target = state();
    const errors: unknown[] = [];
    const backend = gpu(() => {
      events.push(stopped ? 'teardown-boundary' : 'frame-boundary');

      return stopped ? teardown.promise : frame.promise;
    });
    const finished = finishMeasuredFrames(
      backend,
      () => {
        stopped = true;
        events.push('stop');
      },
      target,
      failure(target, errors),
    );
    await Promise.resolve();
    expect(target.status).toBe('running');
    frame.resolve();
    await finished;
    teardown.resolve();
    expect(events).toEqual(['frame-boundary', 'stop']);
    expect(target.status).toBe('complete');
    expect(errors).toEqual([]);
  });

  test.each(['during stop', 'after stop'])('does not replace a lifecycle failure %s with completion', async when => {
    const frame = deferred();
    const target = state();
    const errors: unknown[] = [];
    const fail = failure(target, errors);
    const error = new Error('device or scene lifetime failure');
    const finished = finishMeasuredFrames(
      gpu(() => frame.promise),
      () => {
        if (when === 'during stop') {
          fail(error);
        }
      },
      target,
      fail,
    );

    if (when === 'after stop') {
      fail(error);
    }

    frame.resolve();
    await finished;
    expect(target.status).toBe('failed');
    expect(errors).toEqual([error]);
    expect(target.queueDrainWallMs).not.toBeNull();
  });

  test.each(['synchronous', 'rejected promise'])('keeps stopping and records a %s queue error', async mode => {
    const error = new Error('queue snapshot failed');
    const target = state();
    const errors: unknown[] = [];
    const stop = vi.fn();
    await finishMeasuredFrames(
      gpu(() => {
        if (mode === 'synchronous') {
          throw error;
        }

        return Promise.reject(error);
      }),
      stop,
      target,
      failure(target, errors),
    );
    expect(stop).toHaveBeenCalledOnce();
    expect(target.status).toBe('failed');
    expect(errors).toEqual([error]);
  });

  test('retains both a synchronous stop error and a later queue rejection', async () => {
    const frame = deferred();
    const target = state();
    const errors: unknown[] = [];
    const stopError = new Error('stop failed');
    const queueError = new Error('queue later failed');
    const finished = finishMeasuredFrames(
      gpu(() => frame.promise),
      () => {
        throw stopError;
      },
      target,
      failure(target, errors),
    );
    frame.reject(queueError);
    await finished;
    expect(target.status).toBe('failed');
    expect(errors).toEqual([stopError, queueError]);
  });

  test('records an unavailable fence and still stops', async () => {
    const target = state();
    const errors: unknown[] = [];
    const stop = vi.fn();
    const context = { ...constants, fenceSync: vi.fn(() => null) };
    await finishMeasuredFrames(gl(context), stop, target, failure(target, errors));
    expect(stop).toHaveBeenCalledOnce();
    expect(target.status).toBe('failed');
    expect(String(errors[0])).toContain('Cannot create a completion fence');
  });

  test('releases an admitted fence if flush throws and still stops', async () => {
    const fence = {};
    const error = new Error('flush failed');
    const context = {
      ...constants,
      fenceSync: vi.fn(() => fence),
      flush: vi.fn(() => {
        throw error;
      }),
      deleteSync: vi.fn(),
    };
    const target = state();
    const errors: unknown[] = [];
    const stop = vi.fn();
    await finishMeasuredFrames(gl(context), stop, target, failure(target, errors));
    expect(stop).toHaveBeenCalledOnce();
    expect(context.deleteSync).toHaveBeenCalledExactlyOnceWith(fence);
    expect(errors).toEqual([error]);
    expect(target.status).toBe('failed');
  });

  test.each(['failed', 'timeout'])('releases the fence when its wait is %s without relaxing the deadline', async mode => {
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const fence = {};
    const context = {
      ...constants,
      fenceSync: vi.fn(() => fence),
      flush: vi.fn(),
      clientWaitSync: vi.fn(() => (mode === 'failed' ? constants.WAIT_FAILED : constants.TIMEOUT_EXPIRED)),
      deleteSync: vi.fn(),
    };
    const target = state();
    const errors: unknown[] = [];
    const finished = finishMeasuredFrames(
      gl(context),
      () => {
        now = 30_001;
      },
      target,
      failure(target, errors),
    );
    await vi.advanceTimersByTimeAsync(1);
    await finished;
    expect(context.deleteSync).toHaveBeenCalledExactlyOnceWith(fence);
    expect(target.status).toBe('failed');
    expect(String(errors[0])).toContain('GPU completion fence failed or timed out');
  });
});
