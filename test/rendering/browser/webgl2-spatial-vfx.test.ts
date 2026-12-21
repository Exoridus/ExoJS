import { createWebGl2TestBackend } from './_backendSetup';
import { spatialVfxRenderingContracts } from './_spatialVfx';

spatialVfxRenderingContracts('WebGL2', createWebGl2TestBackend);
