import { Color } from '@codexo/exojs';

import { createWebGpuTestBackend, readWebGpuFrame, renderWebGpuEncoded } from './_backendSetup';
import { createLocalCaptureFixture, expectLocalCaptureFrame, localCaptureCases, localCaptureSize } from './_localLayerCapture';

describe('WebGPU application-local capture recipe', () => {
  for (const kind of localCaptureCases) {
    test(`tiled ${kind} matches an independent one-target local capture`, async ctx => {
      const backend = await createWebGpuTestBackend(localCaptureSize);
      const fixture = createLocalCaptureFixture(backend, kind);

      try {
        fixture.prepare();
        await fixture.expectCapturedPixels();

        if (!(await renderWebGpuEncoded(ctx, backend, fixture.reference, Color.transparentBlack))) {
          return;
        }

        const expected = readWebGpuFrame(backend, localCaptureSize);

        if (!(await renderWebGpuEncoded(ctx, backend, fixture.capture.node, Color.transparentBlack))) {
          return;
        }

        expectLocalCaptureFrame(readWebGpuFrame(backend, localCaptureSize), expected);
        fixture.retint(Color.red);
        fixture.capture.invalidate();
        fixture.prepare();
        await fixture.expectCapturedPixels();

        if (!(await renderWebGpuEncoded(ctx, backend, fixture.reference, Color.transparentBlack))) {
          return;
        }

        const changed = readWebGpuFrame(backend, localCaptureSize);

        expect(changed).not.toEqual(expected);

        if (!(await renderWebGpuEncoded(ctx, backend, fixture.capture.node, Color.transparentBlack))) {
          return;
        }

        expectLocalCaptureFrame(readWebGpuFrame(backend, localCaptureSize), changed);
      } finally {
        fixture.destroy();
        backend.destroy();
      }
    });
  }

  test('an actual terminal device loss hides the capture and refuses stale reuse', async ctx => {
    const backend = await createWebGpuTestBackend(localCaptureSize);
    const fixture = createLocalCaptureFixture(backend);
    const lost = backend.onDeviceLost.subscribe(() => fixture.owner.onBackendLost.dispatch());

    try {
      fixture.prepare();
      await fixture.expectCapturedPixels();

      if (!(await renderWebGpuEncoded(ctx, backend, fixture.capture.node, Color.transparentBlack))) {
        return;
      }

      const device = backend.device;

      device.destroy();
      expect((await device.lost).reason).toBe('destroyed');
      await vi.waitFor(() => expect(fixture.capture.ready).toBe(false));
      expect(fixture.capture.node.visible).toBe(false);
      expect(fixture.capture.prepare(fixture.context)).toBe(false);
      // The standard exposes intentional destruction, not a recoverable
      // spontaneous device-loss trigger. Signal-only restoration is covered
      // separately and is not represented as real WebGPU recovery evidence.
    } finally {
      lost.destroy();
      fixture.destroy();
      backend.destroy();
    }
  });
});
