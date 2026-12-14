import { createWebGpuTestBackend, webGpuAvailable } from '../../../../test/rendering/browser/_backendSetup';
import { rendererContracts } from './_rendererContracts';

rendererContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
