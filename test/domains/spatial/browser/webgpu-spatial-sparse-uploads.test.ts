import { createWebGpuTestBackend } from '../../../rendering/browser/_backendSetup';
import { sparseUploads } from './_sparseUploads';

sparseUploads(createWebGpuTestBackend);
