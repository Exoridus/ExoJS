import { CompiledGraphics } from '#rendering/primitives/CompiledGraphics';

import { createWebGpuTestBackend, readWebGpuFrame, readWebGpuPixels, renderWebGpuEncoded } from './_backendSetup';
import { compiledGraphicsCases, compiledGraphicsSize, createCompiledGraphicsSource, expectCompiledFrame } from './_compiledGraphicsCases';
import { expectPixelNear } from './_pixels';

describe('WebGPU compiled Graphics', () => {
  for (const kind of compiledGraphicsCases) {
    test(`preserves ${kind} after the source is destroyed`, async ctx => {
      const backend = await createWebGpuTestBackend(compiledGraphicsSize);
      const source = createCompiledGraphicsSource(kind);
      let compiled: CompiledGraphics | undefined;

      try {
        if (!(await renderWebGpuEncoded(ctx, backend, source))) {
          return;
        }

        const expected = readWebGpuFrame(backend, compiledGraphicsSize);

        expect(backend.stats.drawCalls).toBeGreaterThan(0);
        compiled = new CompiledGraphics(source);
        source.destroy();

        for (let frame = 0; frame < 3; frame++) {
          if (!(await renderWebGpuEncoded(ctx, backend, compiled))) {
            return;
          }

          expectCompiledFrame(readWebGpuFrame(backend, compiledGraphicsSize), expected);
        }

        if (kind === 'wide indices') {
          expectPixelNear(readWebGpuPixels(backend, compiledGraphicsSize)(70, 70), [0x28, 0x7a, 0xbe, 255], 1);
        }
      } finally {
        compiled?.destroy();
        source.destroy();
        backend.destroy();
      }
    });
  }

  test('a fresh native device redraws the same snapshot after backend teardown', async ctx => {
    let backend = await createWebGpuTestBackend(compiledGraphicsSize);
    const source = createCompiledGraphicsSource('translucent order');
    const compiled = new CompiledGraphics(source);

    source.destroy();

    try {
      if (!(await renderWebGpuEncoded(ctx, backend, compiled))) {
        return;
      }

      const expected = readWebGpuFrame(backend, compiledGraphicsSize);
      const oldDevice = backend.device;
      const lost = oldDevice.lost;

      backend.destroy();
      expect((await lost).reason).toBe('destroyed');
      backend = await createWebGpuTestBackend(compiledGraphicsSize);
      expect(backend.device).not.toBe(oldDevice);

      if (!(await renderWebGpuEncoded(ctx, backend, compiled))) {
        return;
      }

      expectCompiledFrame(readWebGpuFrame(backend, compiledGraphicsSize), expected);
    } finally {
      compiled.destroy();
      backend.destroy();
    }
  });
});
