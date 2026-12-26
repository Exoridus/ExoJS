import type { GpuTimer } from '#rendering/GpuTimer';

/** The surface of `EXT_disjoint_timer_query_webgl2` this timer consumes. */
interface DisjointTimerExtension {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

/**
 * GPU frame timer backed by `EXT_disjoint_timer_query_webgl2`, or `null` when
 * the context does not expose it - browsers gate the extension behind a privacy
 * policy, so its absence is the common case rather than an error.
 *
 * One `TIME_ELAPSED` query brackets the frame's GL command stream, including
 * uploads. CPU work can overlap this interval. Results resolve a frame
 * or more later, so each frame opens a query and publishes whichever earlier
 * queries have since become available.
 *
 * Every GL call is guarded: a failing extension disables the timer for the rest
 * of the session rather than throwing out of the render loop, since a
 * diagnostic instrument must never be able to break the frame it measures.
 * @internal
 */
export const createWebGl2GpuTimer = (gl: WebGL2RenderingContext): GpuTimer | null => {
  let extension: DisjointTimerExtension | null;

  try {
    extension = gl.getExtension('EXT_disjoint_timer_query_webgl2') as DisjointTimerExtension | null;
  } catch {
    extension = null;
  }

  if (extension === null) {
    return null;
  }

  const timeElapsedTarget = extension.TIME_ELAPSED_EXT;
  const disjointParam = extension.GPU_DISJOINT_EXT;
  const pending: Array<{ query: WebGLQuery; frame: number }> = [];
  let frame = 0;
  let sourceFrame: number | null = null;

  let active: WebGLQuery | null = null;
  let lastFrameMs: number | null = null;
  let failed = false;

  const discard = (): void => {
    for (const { query } of pending) {
      gl.deleteQuery(query);
    }

    pending.length = 0;
    active = null;
  };

  const fail = (): void => {
    failed = true;
    lastFrameMs = null;

    try {
      discard();
    } catch {
      pending.length = 0;
      active = null;
    }
  };

  const drain = (): void => {
    while (pending.length > 0) {
      const item = pending[0]!;
      const { query } = item;

      if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) !== true) {
        return;
      }

      // Reading the flag can clear it. Discard the whole outstanding interval.
      if (gl.getParameter(disjointParam) === true) {
        lastFrameMs = null;
        discard();

        return;
      }

      const elapsed = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;

      if (Number.isFinite(elapsed) && elapsed > 0) {
        lastFrameMs = elapsed / 1e6;
        sourceFrame = item.frame;
      }

      pending.shift();
      gl.deleteQuery(query);
    }
  };

  return {
    get lastFrameMs(): number | null {
      return lastFrameMs;
    },
    get scope() {
      return failed ? null : ('gl-stream' as const);
    },
    complete: true,
    get sourceFrame() {
      return lastFrameMs === null ? null : sourceFrame;
    },
    beginFrame(index = frame + 1): void {
      frame = index;

      if (failed) {
        return;
      }

      try {
        // Only one TIME_ELAPSED query may be open; a frame that skipped endFrame
        // would otherwise leak its query and make every later beginQuery fail.
        if (active !== null) {
          gl.endQuery(timeElapsedTarget);
          gl.deleteQuery(active);
          active = null;
        }

        if (pending.length >= 8) {
          drain();

          if (pending.length >= 8) {
            return;
          }
        }

        const query = gl.createQuery();

        if (query === null) {
          return;
        }

        active = query;
        gl.beginQuery(timeElapsedTarget, query);
      } catch {
        fail();
      }
    },
    endFrame(): void {
      if (failed || active === null) {
        return;
      }

      try {
        gl.endQuery(timeElapsedTarget);
        pending.push({ query: active, frame });
        active = null;
        drain();
      } catch {
        fail();
      }
    },
    destroy(): void {
      failed = true;
      lastFrameMs = null;

      try {
        if (active !== null) {
          gl.endQuery(timeElapsedTarget);
          pending.push({ query: active, frame });
        }

        discard();
      } catch {
        pending.length = 0;
        active = null;
      }
    },
  };
};
