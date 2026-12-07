import { Application, Color } from '@codexo/exojs';

import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { createWebGl2TestBackend, readWebGl2Frame, renderWebGl2Encoded } from './_backendSetup';
import { createLocalCaptureFixture, expectLocalCaptureFrame, localCaptureCases, localCaptureSize } from './_localLayerCapture';

describe('WebGL2 application-local capture recipe', () => {
  test.each(localCaptureCases)('tiled %s matches an independent one-target local capture', async kind => {
    const backend = await createWebGl2TestBackend(localCaptureSize);
    const fixture = createLocalCaptureFixture(backend, kind);

    try {
      fixture.prepare();
      await fixture.expectCapturedPixels();
      renderWebGl2Encoded(backend, fixture.reference, Color.transparentBlack);
      const expected = readWebGl2Frame(backend, localCaptureSize);

      renderWebGl2Encoded(backend, fixture.capture.node, Color.transparentBlack);
      expectLocalCaptureFrame(readWebGl2Frame(backend, localCaptureSize), expected);
      fixture.retint(Color.red);
      fixture.capture.invalidate();
      expect(fixture.capture.ready).toBe(false);
      fixture.prepare();
      await fixture.expectCapturedPixels();
      renderWebGl2Encoded(backend, fixture.reference, Color.transparentBlack);
      const changed = readWebGl2Frame(backend, localCaptureSize);

      expect(changed).not.toEqual(expected);
      renderWebGl2Encoded(backend, fixture.capture.node, Color.transparentBlack);
      expectLocalCaptureFrame(readWebGl2Frame(backend, localCaptureSize), changed);
      expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    } finally {
      fixture.destroy();
      backend.destroy();
    }
  });

  test('real context loss invalidates retained color and recaptures through the application lifecycle', async () => {
    const app = new Application({
      backend: { type: 'webgl2' },
      hello: false,
      canvas: { width: localCaptureSize, height: localCaptureSize },
    });
    const backend = app.backend as WebGl2Backend;
    const canvas = backend.context.canvas as HTMLCanvasElement;
    const fixture = createLocalCaptureFixture(backend, 'translucent order', app);

    document.body.appendChild(canvas);

    try {
      fixture.prepare();
      await fixture.expectCapturedPixels();
      renderWebGl2Encoded(backend, fixture.capture.node, Color.transparentBlack);
      const expected = readWebGl2Frame(backend, localCaptureSize);
      const extension = backend.context.getExtension('WEBGL_lose_context');

      expect(extension).not.toBeNull();
      const lost = app.onBackendLost.subscribe(
        () => {
          expect(fixture.capture.ready).toBe(false);
          expect(fixture.capture.node.visible).toBe(false);
          expect(fixture.capture.prepare(fixture.context)).toBe(false);
        },
        { once: true },
      );
      const restored = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Local capture context restoration timed out.')), 5000);

        app.onBackendRestored.once(() => {
          clearTimeout(timer);
          resolve();
        });
      });

      extension!.loseContext();
      await restored;
      lost.destroy();
      expect(fixture.capture.ready).toBe(false);
      expect(fixture.capture.prepare(fixture.context)).toBe(true);
      renderWebGl2Encoded(backend, fixture.capture.node, Color.transparentBlack);
      expectLocalCaptureFrame(readWebGl2Frame(backend, localCaptureSize), expected);
      expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    } finally {
      fixture.destroy();
      await app.destroy();
      canvas.remove();
    }
  });
});
