// Installed per frame before any page script: records uncaught errors, counts
// executed animation frames and watches the GL context. Capture-phase listeners
// on `window` see `webglcontextlost` even though it does not bubble, so the
// engine's own canvas listener stays untouched.
//
// Self-contained: Playwright serialises the function into the page, so it can
// reference nothing outside its own body.
export const captureDiagnostics = (gateFrames: boolean): void => {
  interface SmokeWindow {
    __SMOKE_ERRORS__?: Array<{ message: string }>;
    __SMOKE_FRAMES__?: { animationFrames: number; contextEvents: Array<{ type: string; atMs: number }> };
    __SMOKE_HOLD_FRAMES__?: (hold: boolean) => void;
  }
  const w = window as unknown as SmokeWindow;
  w.__SMOKE_ERRORS__ = [];
  w.__SMOKE_FRAMES__ = { animationFrames: 0, contextEvents: [] };
  window.addEventListener('error', event => {
    const message = event.error?.message ?? event.message ?? String(event);
    w.__SMOKE_ERRORS__!.push({ message });
  });
  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason as { message?: string } | undefined;
    w.__SMOKE_ERRORS__!.push({ message: reason?.message ?? String(event.reason) });
  });

  for (const type of ['webglcontextlost', 'webglcontextrestored']) {
    window.addEventListener(type, () => w.__SMOKE_FRAMES__!.contextEvents.push({ type, atMs: Math.round(performance.now()) }), true);
  }

  const requestFrame = window.requestAnimationFrame.bind(window);

  let lastTime = -1;

  // The only frame is the preview. One inserted anew keeps the window of its blank first document, so its path says nothing yet.
  if (!gateFrames || window === window.top) {
    window.requestAnimationFrame = (callback): number =>
      requestFrame(time => {
        if (time !== lastTime) {
          w.__SMOKE_FRAMES__!.animationFrames += 1;
          lastTime = time;
        }

        callback(time);
      });

    return;
  }

  // The preview shares its main thread with the playground shell, and a software
  // rasteriser shares the CPU with both. An example whose frames follow each
  // other without a gap leaves no room for the round trips of a capture, so the
  // harness holds the frames while it samples. A wall-clock throttle would not
  // do: it opens no gap once a single frame exceeds its interval.
  const cancelFrame = window.cancelAnimationFrame.bind(window);
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  let scheduledFrame: number | null = null;
  let held = false;
  let sampled = false;

  // A named function binding would make tsx emit a helper reference from outside
  // the serialised body.
  const gate = {
    dispatch(time: number): void {
      scheduledFrame = null;

      if (held) {
        return;
      }

      w.__SMOKE_FRAMES__!.animationFrames += 1;

      for (const id of [...callbacks.keys()]) {
        const callback = callbacks.get(id);
        callbacks.delete(id);

        if (callback) {
          try {
            callback(time);
          } catch (error) {
            window.reportError(error);
          }
        }
      }

      // One frame is enough for the first sample. Further ones would only queue
      // rasteriser work that the first capture then has to wait for.
      if (!sampled && document.querySelector('canvas') !== null) {
        held = true;
      }
    },
    schedule(): void {
      if (!held && callbacks.size > 0) {
        scheduledFrame ??= requestFrame(gate.dispatch);
      }
    },
  };

  w.__SMOKE_HOLD_FRAMES__ = (hold): void => {
    sampled = true;
    held = hold;
    gate.schedule();
  };

  window.requestAnimationFrame = (callback): number => {
    const id = ++nextId;
    callbacks.set(id, callback);
    gate.schedule();

    return id;
  };

  window.cancelAnimationFrame = (id): void => {
    callbacks.delete(id);

    if (callbacks.size === 0 && scheduledFrame !== null) {
      cancelFrame(scheduledFrame);
      scheduledFrame = null;
    }
  };
};
