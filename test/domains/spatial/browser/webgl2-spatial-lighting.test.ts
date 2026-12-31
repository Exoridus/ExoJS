import { createWebGl2TestBackend } from '../../../rendering/browser/_backendSetup';
import { lightingContracts } from './_lightingContracts';

lightingContracts('WebGL2', createWebGl2TestBackend);
