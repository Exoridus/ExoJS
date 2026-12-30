import { describe, test } from 'vitest';

import { captureLightingShowcase } from './_lightingVisual';

describe('native WebGL2 lighting showcase evidence', { concurrent: false }, () => {
  test.each(['interior', 'hd2d', 'vfx', 'radiance-rooms'] as const)(
    'captures %s stills and checks native motion samples',
    async scene => {
      await captureLightingShowcase(scene, 'webgl2');
    },
    300000,
  );
});
