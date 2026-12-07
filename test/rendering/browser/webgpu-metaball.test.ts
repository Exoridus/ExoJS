import { createWebGpuTestBackend } from './_backendSetup';
import { registerMetaballTests } from './_metaballSuite';

registerMetaballTests(() => createWebGpuTestBackend(64));
