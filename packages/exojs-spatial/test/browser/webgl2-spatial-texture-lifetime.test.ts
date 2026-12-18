import { test } from 'vitest';

import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { qualifyGltfTextureLifetime } from './_gltfTextureLifetime';
import { qualifySpatialTextureLifetime } from './_textureLifetime';

test('spatial scene texture removal and slot reuse preserve remaining WebGL2 pixels', async () => {
  const backend = await createWebGl2TestBackend(48);

  try {
    await qualifySpatialTextureLifetime(backend);
  } finally {
    backend.destroy();
  }
});

test('glTF image formats render and release shared WebGL2 resources after the last instance', async () => {
  const backend = await createWebGl2TestBackend(128);

  try {
    await qualifyGltfTextureLifetime(backend);
  } finally {
    backend.destroy();
  }
});
