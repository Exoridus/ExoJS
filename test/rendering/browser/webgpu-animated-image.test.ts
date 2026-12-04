/**
 * WebGPU animated image textures: authored frames reach the screen, shared
 * handles upload once per frame, retained and cached subtrees refresh, and
 * repeated load/switch/destroy releases every decoder and frame.
 *
 * Run via:  pnpm test:browser:webgpu
 */

import type { RenderNode } from '#rendering/RenderNode';

import { describeAnimatedImageRendering } from './_animatedImageScenes';
import { createWebGpuTestBackend, readWebGpuPixels, renderWebGpuOnce } from './_backendSetup';

const canvasSize = 64;

describeAnimatedImageRendering({
  name: 'WebGPU',
  create: async () => {
    const backend = await createWebGpuTestBackend(canvasSize);
    let read: ReturnType<typeof readWebGpuPixels> | null = null;

    return {
      render: async (ctx, root: RenderNode) => {
        const rendered = await renderWebGpuOnce(ctx, backend, root);

        read = rendered ? readWebGpuPixels(backend, canvasSize) : null;

        return rendered;
      },
      pixel: (x, y) => read!(x, y),
      uploadedBytes: () => backend.stats.textureUploadBytes,
      destroy: () => backend.destroy(),
    };
  },
});
