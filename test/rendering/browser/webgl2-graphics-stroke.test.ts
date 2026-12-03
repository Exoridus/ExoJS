import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { createWebGl2TestBackend, makeTestApp, makeTestCanvas } from './_backendSetup';
import { wireCoreRenderers } from './_coreRenderers';
import { graphicsStrokeSuite } from './_graphicsStrokeSuite';

describe('WebGL2 native Graphics strokes', () => {
  graphicsStrokeSuite({
    create: createWebGl2TestBackend,
    createRoot: async (size, pixelRatio) => {
      const app = makeTestApp(makeTestCanvas(size * pixelRatio), size, pixelRatio);
      const backend = new WebGl2Backend(app);
      await backend.initialize();
      wireCoreRenderers(backend, app.options.rendering);

      return backend;
    },
    rootPixels: backend => {
      const gl = (backend as WebGl2Backend).context;
      const pixels = new Uint8ClampedArray(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

      // The width probe is symmetric around the middle row, so no vertical flip is needed.
      return pixels;
    },
  });
});
