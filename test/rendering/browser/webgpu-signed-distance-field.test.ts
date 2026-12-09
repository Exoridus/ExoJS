import { createWebGpuTestBackend } from './_backendSetup';
import { testSignedDistanceField } from './_signedDistanceSuite';

testSignedDistanceField(() => createWebGpuTestBackend(64));
