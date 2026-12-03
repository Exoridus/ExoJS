import { createWebGpuTestBackend } from '../../rendering/browser/_backendSetup';
import { runGraphicsBenchmark } from './graphicsBenchmark';

test('records one isolated WebGPU Graphics benchmark cell', async () => {
  await runGraphicsBenchmark('webgpu', () => createWebGpuTestBackend(512));
});
