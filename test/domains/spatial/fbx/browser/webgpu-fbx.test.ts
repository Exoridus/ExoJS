import { createWebGpuTestBackend, webGpuAvailable } from '../../../../rendering/browser/_backendSetup';
import { fbxBrowserContracts } from './_fbxContracts';

fbxBrowserContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
