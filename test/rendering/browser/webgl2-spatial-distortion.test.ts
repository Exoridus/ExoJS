import { createWebGl2TestBackend } from './_backendSetup';
import { spatialDistortionContracts } from './_spatialDistortion';

spatialDistortionContracts('WebGL2', createWebGl2TestBackend);
