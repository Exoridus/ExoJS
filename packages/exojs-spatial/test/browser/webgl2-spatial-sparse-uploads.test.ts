import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { sparseUploads } from './_sparseUploads';

sparseUploads(createWebGl2TestBackend);
