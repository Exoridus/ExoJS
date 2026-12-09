import { createWebGpuTestBackend } from './_backendSetup';
import { visualModulationSuite } from './_visualModulation';

describe('WebGPU inherited modulation and composition', () => {
  visualModulationSuite(() => createWebGpuTestBackend(32));
});
