import { createWebGl2TestBackend } from '../../../../rendering/browser/_backendSetup';
import { pbrContracts } from './_pbrContracts';

pbrContracts('WebGL2', createWebGl2TestBackend);
