import { createWebGl2TestBackend } from '../../../rendering/browser/_backendSetup';
import { rendererContracts } from './_rendererContracts';

rendererContracts('WebGL2', createWebGl2TestBackend);
