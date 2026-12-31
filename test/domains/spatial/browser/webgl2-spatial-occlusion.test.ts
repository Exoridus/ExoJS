import { createWebGl2TestBackend } from '../../../rendering/browser/_backendSetup';
import { occlusionPixels } from './_spatialOcclusion';

occlusionPixels(createWebGl2TestBackend);
