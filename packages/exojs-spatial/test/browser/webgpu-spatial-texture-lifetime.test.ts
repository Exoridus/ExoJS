import { test } from 'vitest';

import { createWebGpuTestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { qualifyGltfBasisChannels } from './_gltfBasisChannels';
import { qualifyGltfScene } from './_gltfScene';
import { qualifyGltfTextureLifetime } from './_gltfTextureLifetime';
import { qualifySpatialTextureLifetime } from './_textureLifetime';

test('glTF Basis channel layouts sample and retire on WebGPU', async () => {
  const backend = await createWebGpuTestBackend(16);

  try {
    await qualifyGltfBasisChannels(backend);
  } finally {
    backend.destroy();
  }
}, 30000);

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
test('glTF mirrored instances switch materials and release WebGPU resources after the last instance', async () => {
  const backend = await createWebGpuTestBackend(128);

  try {
    await qualifyGltfScene(backend);
  } finally {
    backend.destroy();
  }
});
