import { test } from 'vitest';

import { createWebGpuTestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { qualifyGltfTextureLifetime } from './_gltfTextureLifetime';
import { qualifySpatialTextureLifetime } from './_textureLifetime';

test('spatial scene texture removal and slot reuse preserve remaining WebGPU pixels', async () => {
  const backend = await createWebGpuTestBackend(48);

  try {
    await qualifySpatialTextureLifetime(backend);
  } finally {
    backend.destroy();
  }
});

test('glTF image formats render and release shared WebGPU resources after the last instance', async () => {
  const backend = await createWebGpuTestBackend(128);

  try {
    await qualifyGltfTextureLifetime(backend);
  } finally {
    backend.destroy();
  }
});
