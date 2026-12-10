import { createWebGpuTestBackend } from './_backendSetup';
import { particleTintSuite } from './_particleTintSuite';

particleTintSuite('webgpu', () => createWebGpuTestBackend(64));
