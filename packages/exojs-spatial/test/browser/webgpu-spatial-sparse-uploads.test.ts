import { createWebGpuTestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { sparseUploads } from './_sparseUploads';

sparseUploads(createWebGpuTestBackend);
