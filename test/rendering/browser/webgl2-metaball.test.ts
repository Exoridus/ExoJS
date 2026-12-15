import { createWebGl2TestBackend } from './_backendSetup';
import { registerMetaballTests } from './_metaballSuite';

registerMetaballTests(() => createWebGl2TestBackend(64));
