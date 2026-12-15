import { createWebGl2TestBackend } from './_backendSetup';
import { visualModulationSuite } from './_visualModulation';

describe('WebGL2 inherited modulation and composition', () => {
  visualModulationSuite(() => createWebGl2TestBackend(32));
});
