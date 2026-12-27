import { createWebGl2TestBackend } from './_backendSetup';
import { clothContracts } from './_clothFracture';

clothContracts('webgl2', createWebGl2TestBackend);
