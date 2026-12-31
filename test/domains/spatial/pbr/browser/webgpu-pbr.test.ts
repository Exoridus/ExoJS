import { createWebGpuTestBackend, webGpuAvailable } from '../../../../rendering/browser/_backendSetup';
import { pbrContracts } from './_pbrContracts';

pbrContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
