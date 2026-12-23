import { createWebGpuTestBackend, webGpuAvailable } from '../../../../test/rendering/browser/_backendSetup';
import { lightAssignmentContracts } from './_lightAssignmentContracts';

lightAssignmentContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
