import { test } from 'vitest';

import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { qualifySpatialBillboardScales, qualifySpatialNormalScales } from './_shaderNumerics';

test('WebGL2 billboards preserve finite geometry and winding at large and small scales', async () => {
  const backend = await createWebGl2TestBackend(32);

  try {
    await qualifySpatialBillboardScales(backend);
  } finally {
    backend.destroy();
  }
});

test('WebGL2 anisotropic reflected normals match an independent inverse-transpose oracle', async () => {
  const backend = await createWebGl2TestBackend(32);

  try {
    await qualifySpatialNormalScales(backend);
  } finally {
    backend.destroy();
  }
});
