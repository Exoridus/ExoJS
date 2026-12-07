import { createWebGl2TestBackend } from '../../rendering/browser/_backendSetup';
import { runGraphicsBenchmark } from './graphicsBenchmark';

test('records one isolated WebGL2 Graphics benchmark cell', async () => {
  await runGraphicsBenchmark('webgl2', () => createWebGl2TestBackend(512));
});
