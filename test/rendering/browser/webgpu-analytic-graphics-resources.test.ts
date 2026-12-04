import { analyticGraphicsResourcesSuite } from './_analyticGraphicsResourcesSuite';
import { createWebGpuTestBackend } from './_backendSetup';

describe('WebGPU analytic Graphics resources', () => {
  analyticGraphicsResourcesSuite(createWebGpuTestBackend);
});
