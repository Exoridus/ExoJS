import { analyticGraphicsResourcesSuite } from './_analyticGraphicsResourcesSuite';
import { createWebGl2TestBackend } from './_backendSetup';

describe('WebGL2 analytic Graphics resources', () => {
  analyticGraphicsResourcesSuite(createWebGl2TestBackend);
});
