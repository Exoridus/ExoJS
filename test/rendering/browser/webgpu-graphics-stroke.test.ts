import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createWebGpuTestBackend, makeTestApp, makeTestCanvas } from './_backendSetup';
import { wireCoreRenderers } from './_coreRenderers';
import { graphicsStrokeSuite } from './_graphicsStrokeSuite';

describe('WebGPU native Graphics strokes', () => {
  graphicsStrokeSuite({
    create: createWebGpuTestBackend,
    createRoot: async (size, pixelRatio) => {
      const backend = new WebGpuBackend(makeTestApp(makeTestCanvas(size * pixelRatio), size, pixelRatio));
      wireCoreRenderers(backend);
      await backend.initialize();

      return backend;
    },
    rootPixels: backend => {
      const source = (backend as WebGpuBackend).context.canvas as HTMLCanvasElement;
      const canvas = makeTestCanvas(source.width);
      const context = canvas.getContext('2d')!;
      context.drawImage(source, 0, 0);

      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    },
  });
});
