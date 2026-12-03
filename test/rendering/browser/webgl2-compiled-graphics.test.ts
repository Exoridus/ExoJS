import { CompiledGraphics } from '#rendering/primitives/CompiledGraphics';

import { createWebGl2TestBackend, readWebGl2Frame, readWebGl2Pixel, renderWebGl2Encoded } from './_backendSetup';
import { compiledGraphicsCases, compiledGraphicsSize, createCompiledGraphicsSource, expectCompiledFrame } from './_compiledGraphicsCases';
import { expectPixelNear } from './_pixels';

describe('WebGL2 compiled Graphics', () => {
  test.each(compiledGraphicsCases)('preserves %s after the source is destroyed', async kind => {
    const backend = await createWebGl2TestBackend(compiledGraphicsSize);
    const source = createCompiledGraphicsSource(kind);
    let compiled: CompiledGraphics | undefined;

    try {
      renderWebGl2Encoded(backend, source);
      const expected = readWebGl2Frame(backend, compiledGraphicsSize);

      expect(backend.stats.drawCalls).toBeGreaterThan(0);
      compiled = new CompiledGraphics(source);
      source.destroy();

      for (let frame = 0; frame < 3; frame++) {
        renderWebGl2Encoded(backend, compiled);
        expectCompiledFrame(readWebGl2Frame(backend, compiledGraphicsSize), expected);
      }

      if (kind === 'wide indices') {
        expectPixelNear(readWebGl2Pixel(backend, 70, 70), [0x28, 0x7a, 0xbe, 255], 1);
      }
    } finally {
      compiled?.destroy();
      source.destroy();
      backend.destroy();
    }
  });

  test('native context restoration rebuilds a source-independent compiled snapshot', async () => {
    const backend = await createWebGl2TestBackend(compiledGraphicsSize);
    const canvas = backend.context.canvas as HTMLCanvasElement;
    const source = createCompiledGraphicsSource('translucent order');
    const compiled = new CompiledGraphics(source);

    document.body.appendChild(canvas);
    source.destroy();

    try {
      renderWebGl2Encoded(backend, compiled);
      const expected = readWebGl2Frame(backend, compiledGraphicsSize);
      const extension = backend.context.getExtension('WEBGL_lose_context');

      expect(extension).not.toBeNull();

      const restored = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Compiled Graphics context restoration timed out.')), 5000);

        backend.onContextRestored.once(() => {
          clearTimeout(timer);
          resolve();
        });
      });

      extension!.loseContext();
      await restored;
      renderWebGl2Encoded(backend, compiled);
      expectCompiledFrame(readWebGl2Frame(backend, compiledGraphicsSize), expected);
      expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    } finally {
      compiled.destroy();
      backend.destroy();
      canvas.remove();
    }
  });
});
