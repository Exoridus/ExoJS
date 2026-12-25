import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { populationMotion } from './_populationMotion';

populationMotion('CPU visibility', createWebGl2TestBackend);
