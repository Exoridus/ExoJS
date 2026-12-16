import { test } from 'vitest';

import { createWebGpuTestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { qualifySpatialBillboardScales, qualifySpatialNormalScales } from './_shaderNumerics';

test('WebGPU billboards preserve finite geometry and winding at large and small scales', async () => {
  const backend = await createWebGpuTestBackend(32);

  try {
    await qualifySpatialBillboardScales(backend);
  } finally {
    backend.destroy();
  }
});

test('WebGPU anisotropic reflected normals match an independent inverse-transpose oracle', async () => {
  const backend = await createWebGpuTestBackend(32);

  try {
    await qualifySpatialNormalScales(backend);
  } finally {
    backend.destroy();
  }
});
