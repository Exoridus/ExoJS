import { createWebGl2TestBackend } from '../../../../../test/rendering/browser/_backendSetup';
import { pbrContracts } from './_pbrContracts';

pbrContracts('WebGL2', createWebGl2TestBackend);
