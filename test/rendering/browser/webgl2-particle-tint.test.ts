import { createWebGl2TestBackend } from './_backendSetup';
import { particleTintSuite } from './_particleTintSuite';

particleTintSuite('webgl2', () => createWebGl2TestBackend(64));
