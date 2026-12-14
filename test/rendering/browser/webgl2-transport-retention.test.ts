import { test } from 'vitest';

import { createWebGl2TestBackend, readWebGl2Pixel, renderWebGl2Once } from './_backendSetup';
import { PROBE_CLEAR, PROBE_SIZE } from './_transportProbe';
import { runTransportRetention } from './_transportRetentionSuite';

test('WebGL2 retained transport uploads changed records and survives a new native backend', async () => {
  let backend = await createWebGl2TestBackend(PROBE_SIZE);

  try {
    await runTransportRetention(
      async root => {
        renderWebGl2Once(backend, root, PROBE_CLEAR);

        return [...readWebGl2Pixel(backend, PROBE_SIZE / 2, PROBE_SIZE / 2)];
      },
      async () => {
        backend.destroy();
        backend = await createWebGl2TestBackend(PROBE_SIZE);
      },
    );
  } finally {
    backend.destroy();
  }
});
