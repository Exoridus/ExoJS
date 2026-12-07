import { describe } from 'vitest';

import { createWebGl2TestBackend } from './_backendSetup';
import { reactiveDemandSuite } from './_reactiveDemandSuite';

describe('WebGL2 reactive native demand', () => {
  reactiveDemandSuite('webgl2', createWebGl2TestBackend);
});
