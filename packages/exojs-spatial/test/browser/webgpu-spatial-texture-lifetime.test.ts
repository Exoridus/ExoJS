import { test } from 'vitest';

import { createWebGpuTestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { qualifySpatialTextureLifetime } from './_textureLifetime';

test('spatial scene texture removal and slot reuse preserve remaining WebGPU pixels', async () => {
  const backend = await createWebGpuTestBackend(48);

  try {
    await qualifySpatialTextureLifetime(backend);
  } finally {
    backend.destroy();
  }
});
