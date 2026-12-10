import { createWebGpuTestBackend } from './_backendSetup';
import { registerVfxFieldTests } from './_vfxFieldSuite';

registerVfxFieldTests('WebGPU', () => createWebGpuTestBackend(64));
