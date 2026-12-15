import { createWebGl2TestBackend } from './_backendSetup';
import { testSignedDistanceField } from './_signedDistanceSuite';

testSignedDistanceField(() => createWebGl2TestBackend(64));
