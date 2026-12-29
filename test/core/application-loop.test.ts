import type { MockInstance } from 'vitest';

/**
 * Tests for Application.update() loop timing fixes:
 *   - pauseOnHidden resume delta-spike fix (_frameClock.restart in hidden path)
 *   - internal MAX_DELTA_MS clamp applied to simulation delta
 */
import { Application, ApplicationState } from '#core/Application';
import type { FrameBudget } from '#core/FrameBudget';
import { DirtyChannel } from '#core/nodeDirtyIndex';
import type { SceneNode } from '#core/SceneNode';
import { type Seconds, Time } from '#core/units';

import {
  frameClockOf,
  lastFrameTimestampOf,
  setFrameLoopActive,
  setLastFrameTimestamp,
  tickFrame,
} from '../support/application-frame-loop';

// ---------------------------------------------------------------------------
// Backend stubs - keep WebGL2 / WebGPU out of jsdom.
// The factory functions must be inline because vi.mock() is hoisted before
// any variable declarations in the file.
// ---------------------------------------------------------------------------

vi.mock('#rendering/OutputTransform', async importOriginal => {
  const actual = await importOriginal<typeof import('#rendering/OutputTransform')>();

  // The backends in this suite are hand-written stubs with no GPU device, so the
  // real output pass has nothing to draw with.
  class StubOutputTransform extends actual.OutputTransform {
    public override present(): void {}
  }

  return { ...actual, OutputTransform: StubOutputTransform };
});

vi.mock('#rendering/webgl2/WebGl2Backend', () => ({
  WebGl2Backend: vi.fn().mockImplementation(function () {
    return {
      onContextLost: { add: vi.fn() },
      onContextRestored: { add: vi.fn() },
      onRenderError: { add: vi.fn(), destroy: vi.fn() },
      stats: {
        frameTimeMs: 0,
        drawCalls: 0,
        culledNodes: 0,
        submittedNodes: 0,
        batches: 0,
        renderPasses: 0,
        renderTargetChanges: 0,
        frame: 0,
        rawFrameDeltaMs: 0,
      },
      resetStats: vi.fn().mockReturnThis(),
      flush: vi.fn().mockReturnThis(),
      initialize: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn(),
      resize: vi.fn().mockReturnThis(),
      view: {},
      renderTarget: {},
      // Core renderer bindings key their factory map on backendType, so a stub
      // naming a real backend also has to accept the renderers bound to it.
      rendererRegistry: { bindRenderer: vi.fn() },
      backendType: 'webgl2',
      setView: vi.fn().mockReturnThis(),
      draw: vi.fn().mockReturnThis(),
      // Runs the pass body the way a coordinator-less backend does, so the
      // frame's own clear and draw still happen.
      execute: vi.fn().mockImplementation(function (this: unknown, pass: { execute(backend: unknown): void }) {
        pass.execute(this);

        return this;
      }),
      setRenderTarget: vi.fn().mockReturnThis(),
      resolveRenderTarget: vi.fn(),
      // Stand-in for the backend's live clear colour - identity is all the
      // auto-clear specs below compare, so a plain object is enough.
      clearColor: { red: 100, green: 149, blue: 237, alpha: 1 },
      clear: vi.fn().mockReturnThis(),
      pushScissorRect: vi.fn().mockReturnThis(),
      popScissorRect: vi.fn().mockReturnThis(),
      acquireRenderTexture: vi.fn(),
      releaseRenderTexture: vi.fn().mockReturnThis(),
      composeWithAlphaMask: vi.fn().mockReturnThis(),
    };
  }),
}));

vi.mock('#rendering/webgpu/WebGpuBackend', () => ({
  WebGpuBackend: vi.fn().mockImplementation(function () {
    return {
      onDeviceLost: { add: vi.fn() },
      onDeviceRestored: { add: vi.fn() },
      onRenderError: { add: vi.fn(), destroy: vi.fn() },
      stats: {
        frameTimeMs: 0,
        drawCalls: 0,
        culledNodes: 0,
        submittedNodes: 0,
        batches: 0,
        renderPasses: 0,
        renderTargetChanges: 0,
        frame: 0,
        rawFrameDeltaMs: 0,
      },
      resetStats: vi.fn().mockReturnThis(),
      flush: vi.fn().mockReturnThis(),
      initialize: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn(),
      resize: vi.fn().mockReturnThis(),
      view: {},
      renderTarget: {},
      // Core renderer bindings key their factory map on backendType, so a stub
      // naming a real backend also has to accept the renderers bound to it.
      rendererRegistry: { bindRenderer: vi.fn() },
      backendType: 'webgpu',
      setView: vi.fn().mockReturnThis(),
      draw: vi.fn().mockReturnThis(),
      execute: vi.fn().mockReturnThis(),
      resolveRenderTarget: vi.fn(),
      // Stand-in for the backend's live clear colour - identity is all the
      // auto-clear specs below compare, so a plain object is enough.
      clearColor: { red: 100, green: 149, blue: 237, alpha: 1 },
      clear: vi.fn().mockReturnThis(),
      pushScissorRect: vi.fn().mockReturnThis(),
      popScissorRect: vi.fn().mockReturnThis(),
      acquireRenderTexture: vi.fn(),
      releaseRenderTexture: vi.fn().mockReturnThis(),
      composeWithAlphaMask: vi.fn().mockReturnThis(),
    };
  }),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Force the Application into Running state without calling start(). */
const forceRunning = (app: Application): void => {
  const record = app as unknown as Record<string, unknown>;

  record['_state'] = ApplicationState.Running;
  setFrameLoopActive(app, true);
};

/**
 * Make the next `app.update()` see exactly `ms` of frame-to-frame time: the
 * loop derives its delta from the host frame timestamp, so pinning the host
 * clock one gap ahead of the last frame is all a fixed delta needs.
 */
const mockFrameElapsed = (app: Application, ms: number): MockInstance => {
  const previous = lastFrameTimestampOf(app);

  return vi.spyOn(app.platform, 'now').mockReturnValue(previous + ms);
};

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('Application.update() — loop timing', () => {
  let app: Application;
  let rafSpy: MockInstance;

  beforeEach(() => {
    vi.clearAllMocks();
    rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1 as unknown as ReturnType<typeof requestAnimationFrame>);

    app = new Application({ backend: { type: 'webgl2' } });
    forceRunning(app);

    // Stub out input/interaction so jsdom's missing gamepad API doesn't error.
    // These tests exercise loop timing logic, not the input subsystem.
    vi.spyOn(app.input, 'preFrame').mockImplementation(() => undefined);
    vi.spyOn(app.interaction, 'preFrame').mockImplementation(() => undefined);
  });

  afterEach(() => {
    // Stop before destroy so destroy() doesn't try to unload a scene
    (app as unknown as Record<string, unknown>)['_state'] = ApplicationState.Stopped;
    void app.destroy();
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // pauseOnHidden resume delta-spike prevention
  // -------------------------------------------------------------------------

  describe('native frame-time context', () => {
    test('publishes raw and capped deltas before systems run and keeps one readonly view', () => {
      const view = app.frameTime;
      const observations: number[][] = [];

      app.systems.add({
        preFrame: delta => {
          observations.push([app.frameTime.frameIndex, app.frameTime.rawDelta, app.frameTime.delta, delta, app.frameTime.fixedSteps]);
        },
      });
      setLastFrameTimestamp(app, 0);
      app.update(250);

      expect(app.frameTime).toBe(view);
      expect(observations).toEqual([[1, 0.25, 0.1, 0.1, 0]]);
      expect(app.frameTime.fixedDelta).toBeCloseTo(1 / 60);
      expect(app.frameTime.fixedSteps).toBe(6);
      expect(app.backend.stats.rawFrameDeltaMs).toBe(250);
      app.update(255);
      expect(app.frameTime).toBe(view);
      expect(observations[1]).toEqual([2, 0.005, 0.005, 0.005, 0]);
      expect(app.frameTime.fixedSteps).toBe(0);
    });

    test('counts only completed fixed dispatches while a frame is in progress', () => {
      const counts: number[] = [];

      app.onFixedFrame.add(() => counts.push(app.frameTime.fixedSteps));
      setLastFrameTimestamp(app, 0);
      app.update(50);

      expect(counts).toEqual([0, 1, 2]);
      expect(app.frameTime.fixedSteps).toBe(3);
    });

    test.each(['preFrame', 'fixed'] as const)("keeps nested %s updates from receiving an older frame's completed steps", phase => {
      let nested = false;
      let dispatched = 0;

      const beginNested = (): void => {
        if (!nested) {
          nested = true;
          app.update(50);
        }
      };

      if (phase === 'preFrame') {
        app.systems.add({ preFrame: beginNested });
      }

      app.onFixedFrame.add(() => {
        dispatched++;

        if (phase === 'fixed') {
          beginNested();
        }
      });
      setLastFrameTimestamp(app, 0);
      app.update(50);

      expect(dispatched).toBe(3);
      expect(app.frameTime).toEqual({ frameIndex: 2, rawDelta: 0, delta: 0, fixedDelta: 1 / 60, fixedSteps: 0 });
    });

    test('retains the actual completed count when a fixed listener throws', () => {
      const failure = new Error('fixed dispatch failed');
      let dispatched = 0;
      let reportedCount = -1;

      app.onError.add(() => {
        reportedCount = app.frameTime.fixedSteps;
      });
      app.onFixedFrame.add(() => {
        if (++dispatched === 2) {
          throw failure;
        }
      });
      setLastFrameTimestamp(app, 0);
      app.update(50);

      expect(dispatched).toBe(2);
      expect(app.frameTime.fixedSteps).toBe(1);
      expect(reportedCount).toBe(1);
      expect(app.frameTime.frameIndex).toBe(1);
    });

    test('does not publish a new frame for hidden or inactive updates', () => {
      setLastFrameTimestamp(app, 0);
      app.update(20);
      const previous = { ...app.frameTime };

      app.pauseOnHidden = true;
      (app as unknown as Record<string, unknown>)['_documentVisible'] = false;
      app.update(4000);
      expect(app.frameTime).toEqual(previous);
      (app as unknown as Record<string, unknown>)['_documentVisible'] = true;
      app.update(4010);
      expect(app.frameTime.rawDelta).toBe(0.01);
      expect(app.frameTime.frameIndex).toBe(2);
      const resumed = { ...app.frameTime };

      setFrameLoopActive(app, false);
      app.update(9000);
      expect(app.frameTime).toEqual(resumed);
    });

    test('counts the fixed work that actually ran when stop is requested during a step', () => {
      let dispatched = 0;

      app.onFixedFrame.add(() => {
        dispatched++;

        if (dispatched === 1) {
          app.stop();
        }
      });
      setLastFrameTimestamp(app, 0);
      app.update(50);

      expect(app.state).toBe(ApplicationState.Stopped);
      expect(app.frameTime.fixedSteps).toBe(dispatched);
      expect(app.frameTime.frameIndex).toBe(1);
    });

    test('reports configured fixed duration before the first active frame', () => {
      const configured = new Application({ fixedTimeStep: 0.01 });

      expect(configured.frameTime).toEqual({ frameIndex: 0, rawDelta: 0, delta: 0, fixedDelta: 0.01, fixedSteps: 0 });
      void configured.destroy();
    });
  });

  describe('pauseOnHidden: clock restart in hidden path', () => {
    test('when pauseOnHidden=true and document is hidden, _frameClock.restart() is called', () => {
      app.pauseOnHidden = true;
      (app as unknown as Record<string, unknown>)['_documentVisible'] = false;

      const restartSpy = vi.spyOn(frameClockOf(app), 'restart');

      app.update();

      expect(restartSpy).toHaveBeenCalledTimes(1);
    });

    test('when pauseOnHidden=true and document is hidden, RAF is rescheduled', () => {
      app.pauseOnHidden = true;
      (app as unknown as Record<string, unknown>)['_documentVisible'] = false;

      // Through the scheduled callback, which is what chains the next frame:
      // a hidden frame skips its body but must not let the loop die.
      tickFrame(app);

      expect(rafSpy).toHaveBeenCalledTimes(1);
    });

    test('when pauseOnHidden=true and document is hidden, backend.resetStats is NOT called', () => {
      app.pauseOnHidden = true;
      (app as unknown as Record<string, unknown>)['_documentVisible'] = false;

      app.update();

      expect(app.backend.resetStats).not.toHaveBeenCalled();
    });

    test('when pauseOnHidden=false and document is hidden, normal frame runs (no early return)', () => {
      app.pauseOnHidden = false;
      (app as unknown as Record<string, unknown>)['_documentVisible'] = false;

      mockFrameElapsed(app, 16);
      app.update();

      // Normal path always calls resetStats
      expect(app.backend.resetStats).toHaveBeenCalledTimes(1);
    });

    test('when pauseOnHidden=true and document IS visible, normal frame runs', () => {
      app.pauseOnHidden = true;
      (app as unknown as Record<string, unknown>)['_documentVisible'] = true;

      mockFrameElapsed(app, 16);
      app.update();

      expect(app.backend.resetStats).toHaveBeenCalledTimes(1);
    });

    test('clock restart in hidden path prevents delta accumulation on resume', () => {
      // Simulate: app hidden, update() called once (accumulates no delta due to restart)
      app.pauseOnHidden = true;
      (app as unknown as Record<string, unknown>)['_documentVisible'] = false;

      const restartSpy = vi.spyOn(frameClockOf(app), 'restart');

      app.update();

      // The key invariant: restart was called while hidden, so the clock
      // does not accumulate the hidden duration.
      expect(restartSpy).toHaveBeenCalled();

      // Simulate resume: document becomes visible
      (app as unknown as Record<string, unknown>)['_documentVisible'] = true;

      // On the visible frame, capture what delta tweens receive
      const tweensUpdateSpy = vi.spyOn(app.tweens, 'preFrame');

      // Control the clock to return a small post-resume delta
      mockFrameElapsed(app, 16);

      app.update();

      // Should receive 16ms (≈0.016s), not a huge accumulated spike
      const receivedDelta = tweensUpdateSpy.mock.calls[0][0] as Seconds;
      expect(receivedDelta).toBeCloseTo(0.016, 4);
    });
  });

  // -------------------------------------------------------------------------
  // Internal MAX_DELTA_MS clamp
  // -------------------------------------------------------------------------

  describe('simulation delta clamped to MAX_DELTA_MS (100ms)', () => {
    test('a very large raw delta is clamped before tweens.update receives it', () => {
      mockFrameElapsed(app, 30_000); // 30 seconds — simulates device sleep

      const tweensUpdateSpy = vi.spyOn(app.tweens, 'preFrame');

      app.update();

      expect(tweensUpdateSpy).toHaveBeenCalledTimes(1);
      const receivedDelta = tweensUpdateSpy.mock.calls[0][0] as Seconds;

      // MAX_DELTA_MS = 100 → 0.1 seconds
      expect(receivedDelta).toBeLessThanOrEqual(0.1);
    });

    test('a very large raw delta is clamped before sceneDirector.update receives it', () => {
      mockFrameElapsed(app, 30_000);

      const sceneUpdateSpy = vi.spyOn(app.scenes, 'update');

      app.update();

      expect(sceneUpdateSpy).toHaveBeenCalledTimes(1);
      const receivedDelta = sceneUpdateSpy.mock.calls[0][0] as Seconds;

      expect(receivedDelta * 1000).toBeLessThanOrEqual(100);
    });

    test('a normal frame delta (16ms) passes through unchanged', () => {
      mockFrameElapsed(app, 16);

      const tweensUpdateSpy = vi.spyOn(app.tweens, 'preFrame');

      app.update();

      expect(tweensUpdateSpy).toHaveBeenCalledTimes(1);
      const receivedDelta = tweensUpdateSpy.mock.calls[0][0] as Seconds;

      expect(receivedDelta).toBeCloseTo(0.016, 4);
    });

    test('a delta exactly at the cap boundary (100ms) passes through unchanged', () => {
      mockFrameElapsed(app, 100);

      const tweensUpdateSpy = vi.spyOn(app.tweens, 'preFrame');

      app.update();

      const receivedDelta = tweensUpdateSpy.mock.calls[0][0] as Seconds;

      expect(receivedDelta).toBeCloseTo(0.1, 4);
    });

    test('a delta one millisecond above the cap is clamped to exactly the cap', () => {
      mockFrameElapsed(app, 101);

      const tweensUpdateSpy = vi.spyOn(app.tweens, 'preFrame');

      app.update();

      const receivedDelta = tweensUpdateSpy.mock.calls[0][0] as Seconds;

      // Must be <= 0.1, not 0.101
      expect(receivedDelta).toBeLessThanOrEqual(0.1);
    });

    test('raw delta beyond cap is still recorded in backend.stats.rawFrameDeltaMs', () => {
      mockFrameElapsed(app, 5000);

      app.update();

      expect(app.backend.stats.rawFrameDeltaMs).toBe(5000);
    });

    test('rawFrameDeltaMs equals the unclamped value even when clamped', () => {
      mockFrameElapsed(app, 200);

      const tweensUpdateSpy = vi.spyOn(app.tweens, 'preFrame');

      app.update();

      const receivedDelta = tweensUpdateSpy.mock.calls[0][0] as Seconds;

      // Simulation delta is clamped to 100ms = 0.1s
      expect(receivedDelta).toBeLessThanOrEqual(0.1);
      // Raw stat records the actual 200ms
      expect(app.backend.stats.rawFrameDeltaMs).toBe(200);
    });
  });

  // -------------------------------------------------------------------------
  // Frame delta measures the wall-clock gap between frames
  // -------------------------------------------------------------------------

  describe('frame delta spans the full gap between frames', () => {
    /**
     * Put the application's host clock on a timeline the test moves by hand,
     * so a frame's own processing cost and the wait that follows it can be
     * charged separately.
     */
    const installVirtualHostClock = (target: Application): { advance: (ms: number) => void } => {
      let nowMs = 0;

      vi.spyOn(target.platform, 'now').mockImplementation(() => nowMs);
      setLastFrameTimestamp(target, 0);

      return {
        advance: (ms: number): void => {
          nowMs += ms;
        },
      };
    };

    test('a frame that spends CPU time still reports the full frame-to-frame gap on the next frame', () => {
      const timeline = installVirtualHostClock(app);
      const frameProcessingMs = 12;
      const framePeriodMs = 16;
      const observedDeltas: number[] = [];

      vi.spyOn(app.tweens, 'preFrame').mockImplementation((delta: Seconds) => {
        observedDeltas.push(delta * 1000);
      });

      // Charge the frame's own processing cost to the timeline from inside the
      // frame body, after the delta has been read - this is the cost that must
      // not be subtracted from the next frame's delta.
      app.onFrame.add(() => {
        timeline.advance(frameProcessingMs);
      });

      app.update();

      // The next frame callback lands one frame period after the previous one
      // began, so the remaining wait is the period minus the work already done.
      timeline.advance(framePeriodMs - frameProcessingMs);

      app.update();

      expect(observedDeltas).toHaveLength(2);
      expect(observedDeltas[1]).toBe(framePeriodMs);
    });

    test('the frame delta is the distance between two frame timestamps', () => {
      const observedDeltas: number[] = [];

      vi.spyOn(app.tweens, 'preFrame').mockImplementation((delta: Seconds) => {
        observedDeltas.push(delta * 1000);
      });

      setLastFrameTimestamp(app, 0);

      app.update(16);
      app.update(48);

      expect(observedDeltas).toEqual([16, 32]);
    });

    test('a frame with no timestamp reads the host clock through the platform adapter', () => {
      const observedDeltas: number[] = [];
      const globalNow = vi.spyOn(performance, 'now');

      vi.spyOn(app.platform, 'now').mockReturnValue(25);
      vi.spyOn(app.tweens, 'preFrame').mockImplementation((delta: Seconds) => {
        observedDeltas.push(delta * 1000);
      });

      setLastFrameTimestamp(app, 0);

      app.update();

      expect(observedDeltas).toEqual([25]);
      expect(globalNow).not.toHaveBeenCalled();
    });

    test('the loop runs on the timestamp the adapter hands its frame callback', () => {
      const observedDeltas: number[] = [];
      let scheduled: ((timestamp: number) => void) | null = null;

      vi.spyOn(app.platform, 'now').mockReturnValue(0);
      vi.spyOn(app.platform, 'requestFrame').mockImplementation((callback: (timestamp: number) => void) => {
        scheduled = callback;

        return 1;
      });
      vi.spyOn(app.tweens, 'preFrame').mockImplementation((delta: Seconds) => {
        observedDeltas.push(delta * 1000);
      });

      setFrameLoopActive(app, false);
      (app as unknown as { _startFrameLoop: () => void })._startFrameLoop();

      const runFrame = (timestamp: number): void => {
        const callback = scheduled;

        scheduled = null;
        callback?.(timestamp);
      };

      runFrame(16);
      runFrame(33);

      expect(observedDeltas).toEqual([16, 17]);
    });

    test('rawFrameDeltaMs reports elapsed wall time, not wall time minus the previous frame cost', () => {
      const timeline = installVirtualHostClock(app);

      app.onFrame.add(() => {
        timeline.advance(12);
      });

      app.update();
      timeline.advance(4);
      app.update();

      expect(app.backend.stats.rawFrameDeltaMs).toBe(16);
    });
  });

  // -------------------------------------------------------------------------
  // Regression - existing behavior unaffected
  // -------------------------------------------------------------------------

  describe('Regression — normal frame flow', () => {
    test('update() returns this (fluent)', () => {
      mockFrameElapsed(app, 16);

      expect(app.update()).toBe(app);
    });

    test('backend.flush() is called each normal frame', () => {
      mockFrameElapsed(app, 16);

      app.update();

      expect(app.backend.flush).toHaveBeenCalledTimes(1);
    });

    test('backend.resetStats() is called each normal frame', () => {
      mockFrameElapsed(app, 16);

      app.update();

      expect(app.backend.resetStats).toHaveBeenCalledTimes(1);
    });

    test('onFrame signal is dispatched each normal frame', () => {
      mockFrameElapsed(app, 16);

      const frameHandler = vi.fn();
      app.onFrame.add(frameHandler);

      app.update();

      expect(frameHandler).toHaveBeenCalledTimes(1);
      const dispatchedDelta = frameHandler.mock.calls[0][0] as Seconds;

      expect(dispatchedDelta * 1000).toBeCloseTo(16, 4);
    });

    test('the frame is cleared to clearColor, once, before the scene draws', () => {
      mockFrameElapsed(app, 16);

      const draw = vi.spyOn(app.scenes, '_drawFrame');

      app.update();

      expect(app.backend.clear).toHaveBeenCalledTimes(1);
      expect(app.backend.clear).toHaveBeenCalledWith(app.clearColor);
      // Clearing after the draw would wipe the frame that was just rendered.
      const clearOrder = (app.backend.clear as unknown as MockInstance).mock.invocationCallOrder[0]!;

      expect(clearOrder).toBeLessThan(draw.mock.invocationCallOrder[0]!);
    });

    test('autoClear: false leaves the frame untouched, so the previous one survives', () => {
      const uncleared = new Application({ backend: { type: 'webgl2' }, autoClear: false });

      try {
        forceRunning(uncleared);
        vi.spyOn(uncleared.input, 'preFrame').mockImplementation(() => undefined);
        vi.spyOn(uncleared.interaction, 'preFrame').mockImplementation(() => undefined);
        mockFrameElapsed(uncleared, 16);

        uncleared.update();

        expect(uncleared.backend.clear).not.toHaveBeenCalled();
        // The colour is still resolved and available for a manual clear.
        expect(uncleared.clearColor).toBeDefined();
      } finally {
        (uncleared as unknown as Record<string, unknown>)['_state'] = ApplicationState.Stopped;
        void uncleared.destroy();
      }
    });

    test('update() is a no-op when status is not Running', () => {
      const record = app as unknown as Record<string, unknown>;

      record['_state'] = ApplicationState.Stopped;
      setFrameLoopActive(app, false);
      mockFrameElapsed(app, 16);

      app.update();

      expect(app.backend.resetStats).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Fixed timestep - accumulator-driven fixedUpdate / onFixedFrame / frameAlpha
  // -------------------------------------------------------------------------

  describe('Fixed timestep', () => {
    const STEP_MS = 1000 / 60;

    test('runs one fixed step per single-step frame', () => {
      const fixedSpy = vi.spyOn(app.scenes, 'fixedUpdate');

      mockFrameElapsed(app, STEP_MS);
      app.update();

      expect(fixedSpy).toHaveBeenCalledTimes(1);
    });

    test('runs multiple fixed steps for a multi-step frame', () => {
      const fixedSpy = vi.spyOn(app.scenes, 'fixedUpdate');

      mockFrameElapsed(app, STEP_MS * 3);
      app.update();

      expect(fixedSpy).toHaveBeenCalledTimes(3);
    });

    test('dispatches onFixedFrame once per fixed step', () => {
      let count = 0;
      app.onFixedFrame.add(() => {
        count++;
      });

      mockFrameElapsed(app, STEP_MS * 2);
      app.update();

      expect(count).toBe(2);
    });

    test('frameAlpha reports the leftover sub-step fraction', () => {
      mockFrameElapsed(app, STEP_MS * 1.5);
      app.update();

      expect(app.frameAlpha).toBeCloseTo(0.5, 4);
    });

    test('runs every step the clamped delta allows (spiral-of-death guard tracks the step size)', () => {
      const fixedSpy = vi.spyOn(app.scenes, 'fixedUpdate');

      // The frame delta is clamped to 100 ms first -> exactly 6 steps at the default 1/60 step,
      // which the derived cap now allows in full instead of hard-capping at a fixed count.
      mockFrameElapsed(app, 1000);
      app.update();

      expect(fixedSpy).toHaveBeenCalledTimes(6);
    });

    test('derives the step cap from a small configured step, not a hard-coded count', () => {
      const smallStepApp = new Application({ backend: { type: 'webgl2' }, fixedTimeStep: 0.004 });
      forceRunning(smallStepApp);
      vi.spyOn(smallStepApp.input, 'preFrame').mockImplementation(() => undefined);
      vi.spyOn(smallStepApp.interaction, 'preFrame').mockImplementation(() => undefined);
      const fixedSpy = vi.spyOn(smallStepApp.scenes, 'fixedUpdate');

      // A 4 ms step clamped to a 100 ms frame wants 25 steps; the old hard-coded
      // cap of 5 would have silently run the simulation at a fifth of wall time.
      mockFrameElapsed(smallStepApp, 1000);
      smallStepApp.update();

      expect(fixedSpy).toHaveBeenCalledTimes(25);

      (smallStepApp as unknown as Record<string, unknown>)['_state'] = ApplicationState.Stopped;
      void smallStepApp.destroy();
    });

    // Regression: the fixed step used to be one shared `Time` instance handed
    // to every step for the Application's whole lifetime, so a write from user
    // code corrupted it permanently rather than for the current frame only. It
    // is a number now - a handler receives a copy and has nothing to write to.
    test('every route receives the same fixed-step value, and a handler cannot change it', () => {
      const fixedSpy = vi.spyOn(app.scenes, 'fixedUpdate');
      let receivedViaOnFixedFrame: Seconds | undefined;

      app.onFixedFrame.add(step => {
        receivedViaOnFixedFrame = step;
        // Writing to the parameter cannot reach the engine's own value.
        step = Time.seconds(999);
        void step;
      });

      mockFrameElapsed(app, STEP_MS);
      app.update();

      const stepFromScenes = fixedSpy.mock.calls[0]?.[0];

      expect(stepFromScenes).toBeDefined();
      expect(receivedViaOnFixedFrame).toBe(stepFromScenes);
      expect(stepFromScenes! * 1000).toBeCloseTo(STEP_MS, 4);

      // A second frame still reports the unchanged step.
      mockFrameElapsed(app, STEP_MS);
      app.update();

      expect(receivedViaOnFixedFrame! * 1000).toBeCloseTo(STEP_MS, 4);
    });
  });

  describe('postFrame phase', () => {
    const FRAME_MS = 1000 / 60;

    test('runs after the backend flush and after the frame-time stat is written', () => {
      const callOrder: string[] = [];
      let frameTimeAtDispatch = -1;

      const flushSpy = vi.spyOn(app.backend, 'flush').mockImplementation(() => {
        callOrder.push('flush');

        return app.backend;
      });

      app.systems.add({
        postFrame: () => {
          callOrder.push('postFrame');
          frameTimeAtDispatch = app.backend.stats.frameTimeMs;
        },
      });

      // A system added outside a frame is eligible at once, but `update()`
      // opens the buffering window before it dispatches anything, so the
      // second frame is the first one that can show ordering.
      mockFrameElapsed(app, FRAME_MS);
      app.update();
      mockFrameElapsed(app, FRAME_MS);
      app.update();

      expect(flushSpy).toHaveBeenCalled();
      expect(callOrder).toEqual(['flush', 'postFrame', 'flush', 'postFrame']);
      expect(frameTimeAtDispatch).toBeGreaterThanOrEqual(0);
    });

    test('hands the phase what the frame has left, and zero once the target is spent', () => {
      const targetApp = new Application({ backend: { type: 'webgl2' }, displayFrameTime: 0.016 });

      forceRunning(targetApp);
      vi.spyOn(targetApp.input, 'preFrame').mockImplementation(() => undefined);
      vi.spyOn(targetApp.interaction, 'preFrame').mockImplementation(() => undefined);

      let nowMs = 0;
      let spendMs = 0;
      const remaining: number[] = [];

      vi.spyOn(targetApp.platform, 'now').mockImplementation(() => nowMs);

      targetApp.systems.add({
        postFrame: (_delta, budget) => {
          nowMs += spendMs;
          remaining.push(budget.timeRemaining());
        },
      });

      for (const spend of [0, 4, 40]) {
        spendMs = spend;
        nowMs += FRAME_MS;
        targetApp.update();
      }

      expect(remaining).toHaveLength(3);
      expect(remaining[0]).toBeCloseTo(0.016, 6);
      expect(remaining[1]).toBeCloseTo(0.012, 6);
      expect(remaining[2]).toBe(0);

      (targetApp as unknown as Record<string, unknown>)['_state'] = ApplicationState.Stopped;
      void targetApp.destroy();
    });

    // B11's premise: work in `postFrame` may mutate the scene graph, because a
    // mark made after the flush still lands in the generation this frame's
    // `advance()` opened and is therefore readable by the next frame's
    // consumers.
    describe('scene-graph mutation after the flush', () => {
      /**
       * The index only ever touches a node's mark fields, so a spec about the
       * index itself does not need a real node - and a bulk case needs
       * thousands of them.
       */
      const markable = (): SceneNode =>
        ({
          _dirtyMarkGeneration: -1,
          _dirtyMarkSlot: -1,
          _transformMarkSequence: 0,
          _contentMarkSequence: 0,
          _tintMarkSequence: 0,
          _structureMarkSequence: 0,
          _effectMarkSequence: 0,
        }) as unknown as SceneNode;

      test('a node marked in postFrame is visible to a consumer in the following frame', () => {
        const index = app._dirtyIndex;
        const node = markable();
        const seenPerFrame: boolean[] = [];
        let cursor = index.sequence;

        app.systems.add({
          update: () => {
            let found = false;

            index.readSince(cursor, DirtyChannel.Transform, visited => {
              found ||= visited === node;

              return true;
            });

            seenPerFrame.push(found);
            cursor = index.sequence;
          },
          postFrame: () => {
            index.mark(node, DirtyChannel.Transform);
          },
        });

        for (let frame = 0; frame < 3; frame++) {
          mockFrameElapsed(app, FRAME_MS);
          app.update();
        }

        expect(seenPerFrame).toEqual([false, true, true]);
      });

      test('a bulk postFrame mutation past the generation bound retires through covers rather than answering short', () => {
        const index = app._dirtyIndex;
        // One more than a generation holds, so `mark()` rotates mid-batch.
        const nodes = Array.from({ length: 16_385 }, markable);
        const staleCursor = index.sequence;
        const perFrameCounts: number[] = [];
        let cursor = index.sequence;

        app.systems.add({
          update: () => {
            let count = 0;

            const covered = index.readSince(cursor, DirtyChannel.Transform, () => {
              count++;

              return true;
            });

            if (covered) {
              perFrameCounts.push(count);
            }

            cursor = index.sequence;
          },
          postFrame: () => {
            for (const node of nodes) {
              index.mark(node, DirtyChannel.Transform);
            }
          },
        });

        for (let frame = 0; frame < 10; frame++) {
          mockFrameElapsed(app, FRAME_MS);
          app.update();
        }

        // A consumer that keeps up is answered in full every frame, bulk or not.
        expect(perFrameCounts).toHaveLength(10);
        expect(perFrameCounts[0]).toBe(0);
        expect(perFrameCounts.slice(1)).toEqual(Array.from({ length: 9 }, () => nodes.length));

        // One that does not keep up is told to rebuild, not handed a partial answer.
        expect(index.covers(staleCursor)).toBe(false);
        expect(index.readSince(staleCursor, DirtyChannel.Transform, () => true)).toBe(false);
      });
    });

    test('reports zero outside a frame', () => {
      let captured: FrameBudget | undefined;

      app.systems.add({
        postFrame: (_delta, budget) => {
          captured = budget;
        },
      });

      mockFrameElapsed(app, FRAME_MS);
      app.update();

      expect(captured).toBeDefined();
      expect(captured!.timeRemaining()).toBe(0);
    });
  });
});
