import { createWebGl2TestBackend } from './_backendSetup';
import { verifyPipelineStatePixels } from './pipelineStateFixtures';

describe('WebGL2 explicit material pipeline state', () => {
  test.each([false, true])('depth, winding and restoration use independent pixels (instanced=%s)', async instanced => {
    const backend = await createWebGl2TestBackend(32);

    try {
      await verifyPipelineStatePixels(backend, instanced);
    } finally {
      backend.destroy();
    }
  });
});
