import { createWebGpuTestBackend, webGpuAvailable } from '../../../rendering/browser/_backendSetup';
import { lightAssignmentContracts } from './_lightAssignmentContracts';

lightAssignmentContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
