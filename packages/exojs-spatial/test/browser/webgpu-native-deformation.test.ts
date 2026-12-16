import { createWebGpuTestBackend, webGpuAvailable } from '../../../../test/rendering/browser/_backendSetup';
import { deformationContracts } from './_deformationContracts';

deformationContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
