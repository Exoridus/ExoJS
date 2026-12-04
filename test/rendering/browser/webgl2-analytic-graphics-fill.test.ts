import { analyticGraphicsFillSuite } from './_analyticGraphicsFillSuite';
import { createWebGl2TestBackend, readWebGl2Frame, renderWebGl2Encoded, useEncodedFrameTarget } from './_backendSetup';
import { pixelAt } from './_pixels';

describe('WebGL2 analytic Graphics fills', () => {
  analyticGraphicsFillSuite({
    create: createWebGl2TestBackend,
    render: async (_ctx, backend, node, clear) => {
      renderWebGl2Encoded(backend, node, clear);

      return true;
    },
    draw: async (_ctx, backend, draw, clear) => {
      backend.resetStats();
      useEncodedFrameTarget(backend);
      backend.clear(clear);
      draw();
      backend.flush();

      return true;
    },
    pixels: (backend, size) => {
      const frame = readWebGl2Frame(backend, size);

      return (x, y) => pixelAt(frame, size, x, y);
    },
  });
});
