import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { makeTestApp, makeTestCanvas, readWebGpuPixels, renderWebGpuEncoded } from './_backendSetup';
import { wireCoreRenderers } from './_coreRenderers';
import { TEXTURE_RELOAD_SURFACE_SIZE, verifyTexturePixelUpdates, verifyTextureReload } from './_textureReload';
import { wireTilemapRenderers } from './_tilemapScene';

test('WebGPU reload updates shared sprites, UI, mesh and tileset caches while failed candidates preserve their pixels', async ctx => {
  const backend = new WebGpuBackend(makeTestApp(makeTestCanvas(TEXTURE_RELOAD_SURFACE_SIZE), TEXTURE_RELOAD_SURFACE_SIZE));

  try {
    wireCoreRenderers(backend);
    wireTilemapRenderers(backend);
    await backend.initialize();
    await verifyTextureReload(async root => {
      if (!(await renderWebGpuEncoded(ctx, backend, root))) {
        return null;
      }

      return readWebGpuPixels(backend, TEXTURE_RELOAD_SURFACE_SIZE);
    });
  } finally {
    backend.destroy();
  }
});

test('WebGPU same-size canvas and frame updates refresh nested texture caches without invalidating drawable geometry', async ctx => {
  const backend = new WebGpuBackend(makeTestApp(makeTestCanvas(TEXTURE_RELOAD_SURFACE_SIZE), TEXTURE_RELOAD_SURFACE_SIZE));

  try {
    wireCoreRenderers(backend);
    wireTilemapRenderers(backend);
    await backend.initialize();
    await verifyTexturePixelUpdates(async root => {
      if (!(await renderWebGpuEncoded(ctx, backend, root))) {
        return null;
      }

      return readWebGpuPixels(backend, TEXTURE_RELOAD_SURFACE_SIZE);
    });
  } finally {
    backend.destroy();
  }
});
