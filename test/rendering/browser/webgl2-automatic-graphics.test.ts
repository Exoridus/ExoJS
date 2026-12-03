import { automaticGraphicsSuite } from './_automaticGraphicsSuite';
import { createWebGl2TestBackend } from './_backendSetup';

describe('WebGL2 automatic Graphics packing', () => {
  automaticGraphicsSuite(createWebGl2TestBackend);
});
