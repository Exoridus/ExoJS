import { createWebGpuTestBackend, webGpuAvailable } from '../../../../test/rendering/browser/_backendSetup';
import { lightingContracts } from './_lightingContracts';

lightingContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
