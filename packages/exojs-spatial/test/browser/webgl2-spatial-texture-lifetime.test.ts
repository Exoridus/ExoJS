import { test } from 'vitest';

import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { qualifySpatialTextureLifetime } from './_textureLifetime';

test('spatial scene texture removal and slot reuse preserve remaining WebGL2 pixels', async () => {
  const backend = await createWebGl2TestBackend(48);

  try {
    await qualifySpatialTextureLifetime(backend);
  } finally {
    backend.destroy();
  }
});
