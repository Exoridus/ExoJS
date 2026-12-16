import { test } from 'vitest';

import { createWebGpuTestBackend, readWebGpuPixels, renderWebGpuOnce } from './_backendSetup';
import { PROBE_CLEAR, PROBE_SIZE } from './_transportProbe';
import { runTransportRetention } from './_transportRetentionSuite';

test('WebGPU retained transport uploads changed records and survives a new native backend', async ctx => {
  let backend = await createWebGpuTestBackend(PROBE_SIZE);

  try {
    await runTransportRetention(
      async root => {
        if (!(await renderWebGpuOnce(ctx, backend, root, PROBE_CLEAR))) {
          return null;
        }

        return [...readWebGpuPixels(backend, PROBE_SIZE)(PROBE_SIZE / 2, PROBE_SIZE / 2)];
      },
      async () => {
        backend.destroy();
        backend = await createWebGpuTestBackend(PROBE_SIZE);
      },
    );
  } finally {
    backend.destroy();
  }
});
