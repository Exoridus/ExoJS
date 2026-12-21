import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { lightAssignmentContracts } from './_lightAssignmentContracts';

lightAssignmentContracts('WebGL2', createWebGl2TestBackend);
