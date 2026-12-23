import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureDiagnostics } from '../../site/scripts/smoke-page-init.ts';

interface PreviewWindow {
  requestAnimationFrame: (callback: FrameRequestCallback) => number;
  cancelAnimationFrame: (id: number) => void;
  __SMOKE_HOLD_FRAMES__?: (hold: boolean) => void;
  __SMOKE_FRAMES__?: { animationFrames: number };
}

/** A preview realm whose native frames the test presents one at a time. */
const installPreview = (gateFrames: boolean, canvas: object | null = null) => {
  const native = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  const reportError = vi.fn();
  const preview: PreviewWindow & Record<string, unknown> = {
    top: {},
    addEventListener: vi.fn(),
    reportError,
    requestAnimationFrame: callback => {
      native.set(++nextId, callback);

      return nextId;
    },
    cancelAnimationFrame: id => void native.delete(id),
  };

  vi.stubGlobal('window', preview);
  vi.stubGlobal('document', { querySelector: () => canvas });
  vi.stubGlobal('location', { pathname: '/ExoJS/preview.html' });
  captureDiagnostics(gateFrames);

  const present = (): void => {
    const due = [...native.values()];
    native.clear();
    due.forEach(callback => callback(16));
  };

  return { preview, present, reportError };
};

describe('the smoke frame gate', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('presents every frame of a running loop until the harness holds it, and again after', () => {
    const { preview, present } = installPreview(true);
    let frames = 0;

    const loop = (): void => {
      frames += 1;
      preview.requestAnimationFrame(loop);
    };

    preview.requestAnimationFrame(loop);
    present();
    present();
    expect(frames).toBe(2);

    // The next frame is already scheduled natively and must not slip through.
    preview.__SMOKE_HOLD_FRAMES__!(true);
    present();
    present();
    expect(frames).toBe(2);

    preview.__SMOKE_HOLD_FRAMES__!(false);
    present();
    present();
    expect(frames).toBe(4);
    expect(preview.__SMOKE_FRAMES__!.animationFrames).toBe(4);
  });

  it('stops after the first frame with a canvas until the harness has sampled it', () => {
    const { preview, present } = installPreview(true, {});
    let frames = 0;

    const loop = (): void => {
      frames += 1;
      preview.requestAnimationFrame(loop);
    };

    preview.requestAnimationFrame(loop);
    present();
    present();
    expect(frames).toBe(1);

    preview.__SMOKE_HOLD_FRAMES__!(true);
    preview.__SMOKE_HOLD_FRAMES__!(false);
    present();
    present();
    expect(frames).toBe(3);
  });

  it('honours a cancellation made while the frames are held', () => {
    const { preview, present } = installPreview(true);
    const cancelled = vi.fn();
    const kept = vi.fn();

    preview.__SMOKE_HOLD_FRAMES__!(true);
    const id = preview.requestAnimationFrame(cancelled);
    preview.requestAnimationFrame(kept);
    preview.cancelAnimationFrame(id);
    preview.__SMOKE_HOLD_FRAMES__!(false);
    present();

    expect(cancelled).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledTimes(1);
  });

  it('reports a frame that throws and still runs the others', () => {
    const { preview, present, reportError } = installPreview(true);
    const failure = new Error('broken frame');
    const next = vi.fn();

    preview.requestAnimationFrame(() =>
      preview.requestAnimationFrame(() => {
        throw failure;
      }),
    );
    preview.requestAnimationFrame(next);
    present();
    expect(reportError).not.toHaveBeenCalled();
    expect(preview.__SMOKE_FRAMES__!.animationFrames).toBe(1);
    present();

    expect(reportError).toHaveBeenCalledWith(failure);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('leaves the frames alone where the harness does not gate them', () => {
    const { preview } = installPreview(false);

    expect(preview.__SMOKE_HOLD_FRAMES__).toBeUndefined();
  });
});
