/**
 * WebGL2 animated image textures: authored frames reach the screen, shared
 * handles upload once per frame, retained and cached subtrees refresh, and
 * repeated load/switch/destroy releases every decoder and frame.
 *
 * Run via:  pnpm test:browser:webgl
 */

import type { RenderNode } from '#rendering/RenderNode';

import { describeAnimatedImageRendering } from './_animatedImageScenes';
import { createWebGl2TestBackend, readWebGl2Pixel, renderWebGl2Once } from './_backendSetup';

const canvasSize = 64;

describeAnimatedImageRendering({
  name: 'WebGL2',
  create: async () => {
    const backend = await createWebGl2TestBackend(canvasSize);

    return {
      render: async (_ctx, root: RenderNode) => {
        renderWebGl2Once(backend, root);

        return true;
      },
      pixel: (x, y) => readWebGl2Pixel(backend, x, y),
      uploadedBytes: () => backend.stats.textureUploadBytes,
      destroy: () => backend.destroy(),
    };
  },
});
