import { createWebGl2TestBackend } from '../../../rendering/browser/_backendSetup';
import { sparseUploads } from './_sparseUploads';

sparseUploads(createWebGl2TestBackend);
