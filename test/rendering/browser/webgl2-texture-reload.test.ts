import { createWebGl2TestBackend, readWebGl2Pixel, renderWebGl2Encoded } from './_backendSetup';
import { TEXTURE_RELOAD_SURFACE_SIZE, verifyTexturePixelUpdates, verifyTextureReload } from './_textureReload';
import { wireTilemapRenderers } from './_tilemapScene';

test('WebGL2 reload updates shared sprites, UI, mesh and tileset caches while failed candidates preserve their pixels', async () => {
  const backend = await createWebGl2TestBackend(TEXTURE_RELOAD_SURFACE_SIZE);

  try {
    wireTilemapRenderers(backend);
    await verifyTextureReload(async root => {
      renderWebGl2Encoded(backend, root);

      return (x, y) => readWebGl2Pixel(backend, x, y);
    });
  } finally {
    backend.destroy();
  }
});

test('WebGL2 same-size canvas and frame updates refresh nested texture caches without invalidating drawable geometry', async () => {
  const backend = await createWebGl2TestBackend(TEXTURE_RELOAD_SURFACE_SIZE);

  try {
    wireTilemapRenderers(backend);
    await verifyTexturePixelUpdates(async root => {
      renderWebGl2Encoded(backend, root);

      return (x, y) => readWebGl2Pixel(backend, x, y);
    });
  } finally {
    backend.destroy();
  }
});
