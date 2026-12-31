import type { RenderBackend, WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';

import type { BrowserObservation } from './contracts.ts';

/** One pre-teardown completion snapshot; elapsed wall time still includes scheduling and stop overlap. */
const captureCompletion = async (backend: RenderBackend): Promise<number> => {
  const started = performance.now();

  if (backend.backendType === 'webgpu') {
    await (backend as WebGpuBackend).device.queue.onSubmittedWorkDone();
  } else {
    const gl = (backend as WebGl2Backend).context;
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);

    if (fence === null) {
      throw new Error('Cannot create a completion fence.');
    }

    try {
      gl.flush();

      while (true) {
        const result = gl.clientWaitSync(fence, 0, 0);

        if (result === gl.ALREADY_SIGNALED || result === gl.CONDITION_SATISFIED) {
          break;
        }

        if (result === gl.WAIT_FAILED || performance.now() - started > 30_000) {
          throw new Error('GPU completion fence failed or timed out.');
        }

        await new Promise<void>(resolve => setTimeout(resolve, 1));
      }
    } finally {
      gl.deleteSync(fence);
    }
  }

  return performance.now() - started;
};

/** Capture the last frame boundary and preserve errors reported while its scene stops. */
export const finishMeasuredFrames = (
  backend: RenderBackend,
  stop: () => void,
  state: Pick<BrowserObservation, 'status' | 'queueDrainWallMs'>,
  failed: (error: unknown) => void,
): Promise<void> => {
  // The async probe executes through its first await now: fence/flush or queue snapshot
  // must be admitted before stop can submit or release scene resources.
  const completion = captureCompletion(backend);

  try {
    stop();
  } catch (error) {
    failed(error);
  }

  return completion.then(value => {
    state.queueDrainWallMs = value;

    if (state.status !== 'failed') {
      state.status = 'complete';
    }
  }, failed);
};
