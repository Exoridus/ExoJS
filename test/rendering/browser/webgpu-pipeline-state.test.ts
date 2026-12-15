import { createWebGpuTestBackend } from './_backendSetup';
import { verifyPipelineStatePixels } from './pipelineStateFixtures';

describe('WebGPU explicit material pipeline state', () => {
  test.each([false, true])('depth, winding and restoration use independent pixels (instanced=%s)', async instanced => {
    const backend = await createWebGpuTestBackend(32);

    try {
      await verifyPipelineStatePixels(backend, instanced);
    } finally {
      backend.destroy();
    }
  });
});
