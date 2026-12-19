import { test } from 'vitest';

import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { qualifyGltfBasisChannels } from './_gltfBasisChannels';
import { qualifyGltfTextureLifetime } from './_gltfTextureLifetime';
import { qualifySpatialTextureLifetime } from './_textureLifetime';

test('glTF Basis channel layouts sample and retire on WebGL2', async () => {
  const backend = await createWebGl2TestBackend(16);

  try {
    await qualifyGltfBasisChannels(backend);
  } finally {
    backend.destroy();
  }
}, 30000);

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
