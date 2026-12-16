import { describe, test } from 'vitest';

import { webGpuAvailable } from './_backendSetup';
import { captureLightingShowcase } from './_lightingVisual';

describe.skipIf(!(await webGpuAvailable()))('native WebGPU radiance showcase evidence', { concurrent: false }, () => {
  test('captures radiance-rooms stills and checks native motion samples', async () => {
    await captureLightingShowcase('radiance-rooms', 'webgpu');
  }, 300000);
});
