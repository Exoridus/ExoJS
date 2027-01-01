import { createWebGl2TestBackend } from '../../../../rendering/browser/_backendSetup';
import { fbxBrowserContracts } from './_fbxContracts';

fbxBrowserContracts('WebGL2', createWebGl2TestBackend);
