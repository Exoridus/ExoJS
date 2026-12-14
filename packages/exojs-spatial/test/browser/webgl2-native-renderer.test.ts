import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { rendererContracts } from './_rendererContracts';

rendererContracts('WebGL2', createWebGl2TestBackend);
