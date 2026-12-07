import { describe } from 'vitest';

import { createWebGpuTestBackend } from './_backendSetup';
import { reactiveDemandSuite } from './_reactiveDemandSuite';

describe('WebGPU reactive native demand', () => {
  reactiveDemandSuite('webgpu', createWebGpuTestBackend);
});
