import { describe, test } from 'vitest';

import { webGpuAvailable } from './_backendSetup';
import { captureLightingShowcase } from './_lightingVisual';

describe.skipIf(!(await webGpuAvailable()))('native WebGPU lighting showcase evidence', { concurrent: false }, () => {
  test.each(['interior', 'hd2d', 'vfx'] as const)(
    'captures %s stills and checks native motion samples',
    async scene => {
      await captureLightingShowcase(scene, 'webgpu');
    },
    300000,
  );
});
