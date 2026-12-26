import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { deformationContracts } from './_deformationContracts';
import { poseAtlasContracts } from './_poseAtlasContracts';

deformationContracts('WebGL2', createWebGl2TestBackend);
poseAtlasContracts('WebGL2', createWebGl2TestBackend);
