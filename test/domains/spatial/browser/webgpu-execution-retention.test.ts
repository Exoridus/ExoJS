import { createWebGpuTestBackend } from '../../../rendering/browser/_backendSetup';
import { executionRetention } from './_executionRetention';

executionRetention(createWebGpuTestBackend);
