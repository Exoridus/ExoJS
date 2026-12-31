import { createWebGl2TestBackend } from '../../../rendering/browser/_backendSetup';
import { executionRetention } from './_executionRetention';

executionRetention(createWebGl2TestBackend);
