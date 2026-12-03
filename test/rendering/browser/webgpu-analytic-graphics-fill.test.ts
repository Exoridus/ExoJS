import { analyticGraphicsFillSuite } from './_analyticGraphicsFillSuite';
import { createWebGpuTestBackend, drawWebGpuEncoded, readWebGpuPixels, renderWebGpuEncoded } from './_backendSetup';

describe('WebGPU analytic Graphics fills', () => {
  analyticGraphicsFillSuite({
    create: createWebGpuTestBackend,
    render: renderWebGpuEncoded,
    draw: drawWebGpuEncoded,
    pixels: readWebGpuPixels,
  });
});
