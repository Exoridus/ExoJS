import { createWebGpuTestBackend, webGpuAvailable } from '../../../../../test/rendering/browser/_backendSetup';
import { pbrContracts } from './_pbrContracts';

pbrContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
