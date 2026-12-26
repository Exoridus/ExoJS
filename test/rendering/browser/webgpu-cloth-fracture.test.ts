import { createWebGpuTestBackend, webGpuAvailable } from './_backendSetup';
import { clothContracts } from './_clothFracture';

clothContracts('webgpu', createWebGpuTestBackend, await webGpuAvailable());
