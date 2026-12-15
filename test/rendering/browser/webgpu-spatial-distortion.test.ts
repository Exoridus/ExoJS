import { createWebGpuTestBackend } from './_backendSetup';
import { spatialDistortionContracts } from './_spatialDistortion';

spatialDistortionContracts('WebGPU', createWebGpuTestBackend);
