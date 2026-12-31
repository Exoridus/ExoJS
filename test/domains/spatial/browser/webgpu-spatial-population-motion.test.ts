import { gpuSpatialVisibility } from '#rendering/3d/gpuSpatialVisibility';

import { createWebGpuTestBackend } from '../../../rendering/browser/_backendSetup';
import { populationMotion } from './_populationMotion';

populationMotion('CPU visibility', createWebGpuTestBackend);
populationMotion('GPU visibility', createWebGpuTestBackend, { gpuVisibility: gpuSpatialVisibility });
