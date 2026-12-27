import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { occlusionPixels } from './_spatialOcclusion';

occlusionPixels(createWebGl2TestBackend);
