import { gpuSpatialVisibility } from '#gpuSpatialVisibility';

import { createWebGpuTestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { populationMotion } from './_populationMotion';

populationMotion('CPU visibility', createWebGpuTestBackend);
populationMotion('GPU visibility', createWebGpuTestBackend, { gpuVisibility: gpuSpatialVisibility });
