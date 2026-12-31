import { createWebGl2TestBackend } from '../../../rendering/browser/_backendSetup';
import { populationMotion } from './_populationMotion';

populationMotion('CPU visibility', createWebGl2TestBackend);
