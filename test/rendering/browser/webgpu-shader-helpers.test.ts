import { createWebGpuTestBackend, readWebGpuFrame, renderWebGpuEncoded } from './_backendSetup';
import { probeShaderHelpers, probeSize } from './_shaderHelperProbe';

test('native helpers with vertex matrix, fragment struct array and texture after two blocks', async ctx => {
  const backend = await createWebGpuTestBackend(probeSize);

  try {
    await probeShaderHelpers(async root => ((await renderWebGpuEncoded(ctx, backend, root)) ? readWebGpuFrame(backend, probeSize) : null));
  } finally {
    backend.destroy();
  }
});
