import { createWebGpuTestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { executionRetention } from './_executionRetention';

executionRetention(createWebGpuTestBackend);
