import { createWebGpuTestBackend, webGpuAvailable } from '../../../../test/rendering/browser/_backendSetup';
import { deformationContracts } from './_deformationContracts';
import { poseAtlasContracts } from './_poseAtlasContracts';

deformationContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
poseAtlasContracts('WebGPU', createWebGpuTestBackend, await webGpuAvailable());
