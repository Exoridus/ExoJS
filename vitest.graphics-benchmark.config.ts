import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

import { automatedBrowserOptions } from './scripts/ci/browser-profiles.ts';
import { emitGraphicsRecord, getGraphicsBenchmarkOptions, readGraphicsHeapUsage } from './test/perf/graphics/benchmarkCommands.ts';
import { graphicsBrowserArguments, parseGraphicsBrowserProfile } from './test/perf/graphics/browserProfile.ts';
import { startHeapSampling, stopHeapSampling } from './test/perf/webgpu/heapSamplingCommands.ts';
import base from './vitest.config.ts';

const executablePath = process.env['EXOJS_GRAPHICS_BROWSER_EXECUTABLE'];
const browserProfile = parseGraphicsBrowserProfile(process.env['EXOJS_GRAPHICS_BROWSER_PROFILE']);
const commands = { emitGraphicsRecord, getGraphicsBenchmarkOptions, readGraphicsHeapUsage, startHeapSampling, stopHeapSampling };

/** Explicit performance projects; ordinary browser regression lanes never run these cells. */
export default defineConfig({
  ...base,
  define: { ...base.define, __DEV__: 'false' },
  test: {
    maxWorkers: 1,
    fileParallelism: false,
    projects: (['webgl2', 'webgpu'] as const).map(backend => ({
      extends: true,
      test: {
        name: `graphics-perf-${backend}`,
        globals: true,
        maxWorkers: 1,
        fileParallelism: false,
        setupFiles: ['./test/perf/graphics/_setup-production-globals.ts'],
        include: [`test/perf/graphics/${backend}-graphics-benchmark.perf.ts`],
        testTimeout: 600_000,
        hookTimeout: 600_000,
        browser: {
          enabled: true,
          headless: true,
          ui: false,
          trace: 'off',
          commands,
          provider: playwright({
            launchOptions: automatedBrowserOptions('chromium', {
              channel: 'chromium',
              ...(executablePath === undefined ? {} : { executablePath }),
              args: [...graphicsBrowserArguments(backend, browserProfile)],
            }),
          }),
          instances: [{ browser: 'chromium' }],
        },
      },
    })),
  },
});
