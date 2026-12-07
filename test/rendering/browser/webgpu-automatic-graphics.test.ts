import { automaticGraphicsSuite } from './_automaticGraphicsSuite';
import { createWebGpuTestBackend } from './_backendSetup';

describe('WebGPU automatic Graphics packing', () => {
  automaticGraphicsSuite(createWebGpuTestBackend);
});
