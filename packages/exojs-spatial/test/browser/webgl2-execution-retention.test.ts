import { createWebGl2TestBackend } from '../../../../test/rendering/browser/_backendSetup';
import { executionRetention } from './_executionRetention';

executionRetention(createWebGl2TestBackend);
