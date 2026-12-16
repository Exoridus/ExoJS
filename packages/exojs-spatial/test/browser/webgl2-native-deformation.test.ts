import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { deformationContracts } from './_deformationContracts';

deformationContracts('WebGL2', createWebGl2TestBackend);
