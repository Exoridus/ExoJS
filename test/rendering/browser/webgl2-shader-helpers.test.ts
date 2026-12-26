import { createWebGl2TestBackend, readWebGl2Frame, renderWebGl2Encoded } from './_backendSetup';
import { probeShaderHelpers, probeSize } from './_shaderHelperProbe';

test('native helpers with vertex matrix, fragment struct array and texture after two blocks', async () => {
  const backend = await createWebGl2TestBackend(probeSize);

  try {
    await probeShaderHelpers(async root => {
      renderWebGl2Encoded(backend, root);

      return readWebGl2Frame(backend, probeSize);
    });
  } finally {
    backend.destroy();
  }
});
