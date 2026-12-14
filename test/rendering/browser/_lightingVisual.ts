/** Actual native Playground scenes, captured before teardown with explicit diagnostic settings. */
import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { expect } from 'vitest';
import { commands, server } from 'vitest/browser';

import { AdvancedLightingScene, type LightingShowcaseKind } from '../../../examples/shared/advanced-lighting.ts';
import { RadianceRoomsNextScene } from '../../../examples/shared/radiance-showcase.ts';
import type { LightingVisualFrame, LightingVisualPayload, LightingVisualPhaseTiming, LightingVisualScene } from './lightingVisualCommand';

const width = 480;
const height = 270;
const warmup = 16;
const motionFrames = 24;
const phaseBudgetMs = 120000;
const foreground = {
  left: Math.floor(width * 0.28),
  top: Math.floor(height * 0.6),
  right: Math.ceil(width * 0.7),
  bottom: Math.ceil(height * 0.9),
};
const captureCommands = commands as unknown as {
  writeLightingVisualEvidence(
    payload: LightingVisualPayload,
  ): Promise<{ directory: string; clip: string | null; encoderLimitation: string | null }>;
};

type Showcase = AdvancedLightingScene | RadianceRoomsNextScene;
type Backend = 'webgl2' | 'webgpu';

const adapterIdentity = (backend: WebGl2Backend | WebGpuBackend): Record<string, unknown> => {
  if (backend instanceof WebGl2Backend) {
    const gl = backend.context;
    const extension = gl.getExtension('WEBGL_debug_renderer_info');

    return {
      vendor: extension === null ? null : gl.getParameter(extension.UNMASKED_VENDOR_WEBGL),
      renderer: extension === null ? null : gl.getParameter(extension.UNMASKED_RENDERER_WEBGL),
      version: gl.getParameter(gl.VERSION),
    };
  }

  const info = backend.device.adapterInfo;

  return { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description };
};

const captureRun = async (
  kind: LightingVisualScene,
  backendChoice: Backend,
  indirect: boolean,
  frames: LightingVisualFrame[],
  errors: string[],
  phaseTimings: LightingVisualPhaseTiming[],
): Promise<Record<string, unknown>> => {
  let frame = 0;
  let finished = false;
  let phase: LightingVisualPhaseTiming['phase'] = 'warmup-and-still';
  let phaseStarted: number | null = null;
  let phaseStartFrame = 0;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  const recordPhase = (outcome: LightingVisualPhaseTiming['outcome']): void => {
    if (phaseStarted === null) {
      return;
    }

    const durationMs = performance.now() - phaseStarted;
    const overdue = outcome === 'completed' && durationMs > phaseBudgetMs;
    phaseTimings.push({
      comparison: indirect ? 'indirect' : 'direct',
      phase,
      renderedFrames: frame - phaseStartFrame,
      durationMs,
      budgetMs: phaseBudgetMs,
      outcome: overdue ? 'timed-out' : outcome,
    });
    phaseStarted = null;
    clearTimeout(deadline);

    // Synchronous canvas readback can return after an overdue timer was queued.
    // Do not cancel that timer and accept a phase which already exceeded its bound.
    if (overdue) {
      throw new Error(`Native lighting visual ${phase} phase exceeded 120 seconds.`);
    }
  };

  let resolveFrames!: () => void;
  let rejectFrames!: (error: Error) => void;
  const complete = new Promise<void>((resolve, reject) => {
    resolveFrames = resolve;
    rejectFrames = reject;
  });
  // Startup can report a scene error before start() settles; the awaited
  // promise below still rejects, without an unrelated unhandled-rejection race.
  void complete.catch(() => undefined);
  const host = document.createElement('div');
  host.style.cssText = `position: fixed; left: 0; top: 0; width: ${width}px; height: ${height}px;`;
  document.body.append(host);
  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = height;
  const pixels = scratch.getContext('2d', { willReadFrequently: true });

  if (pixels === null) {
    throw new Error('Cannot inspect the captured native frame.');
  }

  const fail = (error: unknown): void => {
    recordPhase('failed');
    const detail = error instanceof Error ? error.message : String(error);
    errors.push(detail);
    finished = true;
    rejectFrames(new Error(detail));
  };

  const beginPhase = (next: LightingVisualPhaseTiming['phase']): void => {
    phase = next;
    phaseStartFrame = frame;
    phaseStarted = performance.now();
    deadline = setTimeout(() => {
      recordPhase('timed-out');
      fail(`Native lighting visual ${phase} phase exceeded 120 seconds.`);
    }, phaseBudgetMs);
  };

  const pose = (scene: Showcase): void => {
    const index = frame - warmup - 2;

    if (index < 0) {
      return;
    }

    if (scene instanceof AdvancedLightingScene) {
      const yaw = 0.32 + index * 0.018 + (index >= 12 ? 0.45 : 0);
      scene.camera.setOrbit(yaw, kind === 'hd2d' ? 0.72 : 0.58, 21, 0, 1.2, 0);
      const light = scene.environment.pointLights[0];

      if (light !== undefined && index >= 16) {
        light.intensity = index < 19 ? 5 : 0;
      }
    } else {
      const view = scene.app.rendering.view;
      view.center.set(width / 2 + index * 1.5 + (index >= 12 ? 18 : 0), height / 2 + Math.sin(index * 0.15) * 8);
      view.rotation = index * 0.2;
    }
  };

  const install = (scene: Showcase): void => {
    if (scene instanceof AdvancedLightingScene) {
      scene.illumination.enabled = indirect;
      scene.illumination.quality = 'balanced';
      scene.illumination.resolutionScale = 0.25;
    }

    scene.systems.add({
      preFrame(): void {
        if (finished) {
          return;
        }

        frame++;
        const moving = frame !== warmup + 1;

        if (scene instanceof AdvancedLightingScene) {
          scene.playing = moving;
        } else {
          scene.moving = moving;
        }

        scene.motion = frame <= warmup + 1 ? 'static' : 'combined';
        scene.setFrame(frame <= warmup ? frame : frame - 1);
      },
      postFrame(): void {
        if (finished || frame <= warmup) {
          return;
        }

        try {
          const backend = scene.app.backend;

          if (backend instanceof WebGl2Backend && backend.context.getError() !== backend.context.NO_ERROR) {
            throw new Error('Native WebGL2 reported an error while capturing lighting.');
          }

          const canvas = scene.app.canvas as HTMLCanvasElement;
          // Both operations occur in the same postFrame callback, after Application.flush.
          // No screenshot depends on the compositor retaining a destroyed scene's image.
          const png = canvas.toDataURL('image/png');
          pixels.drawImage(canvas, 0, 0);
          const data = pixels.getImageData(0, 0, width, height).data;
          let low = 255;
          let high = 0;

          for (let index = 0; index < data.length; index += 4) {
            low = Math.min(low, data[index], data[index + 1], data[index + 2]);
            high = Math.max(high, data[index], data[index + 1], data[index + 2]);
          }

          let warmForegroundPixels: number | null = null;

          if (kind === 'vfx' && frame === warmup + 1) {
            warmForegroundPixels = 0;

            for (let y = foreground.top; y < foreground.bottom; y++) {
              for (let x = foreground.left; x < foreground.right; x++) {
                const index = (y * width + x) * 4;
                const red = data[index];
                const green = data[index + 1];
                const blue = data[index + 2];

                if (red >= 170 && green >= 70 && red >= green && green - blue >= 20) {
                  warmForegroundPixels++;
                }
              }
            }
          }

          const motionIndex = frame > warmup + 1 ? frame - warmup - 2 : null;
          frames.push({
            phase: motionIndex === null ? (indirect ? 'indirect' : 'direct') : 'motion',
            simulationFrame: frame - 1,
            motionIndex,
            event:
              motionIndex === 12
                ? 'camera cut'
                : motionIndex === 16 && kind !== 'radiance-rooms'
                  ? 'point-light flash'
                  : motionIndex === 19 && kind !== 'radiance-rooms'
                    ? 'flash extinguished'
                    : 'native scene motion',
            png,
            colorRange: high - low,
            warmForegroundPixels,
          });

          if (frame === warmup + 1) {
            recordPhase('completed');

            if (indirect) {
              beginPhase('motion');
            }
          }

          if (!indirect || frame === warmup + 1 + motionFrames) {
            recordPhase('completed');
            finished = true;
            resolveFrames();
            scene.app.stop();
          }
        } catch (error) {
          fail(error);
          scene.app.stop();
        }
      },
    });
  };

  class SpatialCapture extends AdvancedLightingScene {
    public constructor() {
      super(kind as LightingShowcaseKind, false);
      this.deterministic = true;
      this.motion = 'static';
    }

    public override init(): void {
      super.init();
      install(this);
    }

    public override update(delta: Seconds): void {
      super.update(delta);
      pose(this);
    }
  }
  class RoomsCapture extends RadianceRoomsNextScene {
    public constructor() {
      super({
        hud: false,
        lights: 8,
        occluders: 24,
        raster: 'mixed',
        normals: true,
        bounce: indirect,
        fields: true,
        medium: true,
        sprites: 64,
        lightResolution: 1,
        probeSpacing: 2,
        motion: 'static',
      });
      this.deterministic = true;
      this.moving = false;
    }

    public override init(): void {
      super.init();
      install(this);
    }

    public override update(delta: Seconds): void {
      super.update(delta);
      pose(this);
    }
  }
  const app = new Application({
    scenes: { SpatialCapture, RoomsCapture },
    canvas: { width, height, pixelRatio: 1, mount: host, sizing: new FixedResolutionCanvasSizing() },
    backend: { type: backendChoice },
    rendering: {
      color: { workingFormat: 'hdr', toneMapping: 'reinhard' },
      webglAttributes: { antialias: false, preserveDrawingBuffer: true },
    },
    clearColor: Color.black,
    hello: false,
  });
  app.onError.add(fail);
  app.onBackendLost.add(() => fail('Native backend was lost during visual capture.'));
  let native: WebGl2Backend | WebGpuBackend | null = null;
  let scope = false;
  // Warmup/still and recording are independently bounded artifact phases.
  // Their wall-clock budgets do not change simulation steps or lighting quality.
  beginPhase('warmup-and-still');

  try {
    await app.start(kind === 'radiance-rooms' ? RoomsCapture : SpatialCapture);
    const backend = app.backend;

    if (!(backend instanceof WebGl2Backend) && !(backend instanceof WebGpuBackend)) {
      throw new Error('A native backend is required for lighting evidence.');
    }

    native = backend;
    const adapter = adapterIdentity(native);

    if (native instanceof WebGpuBackend) {
      native.device.pushErrorScope('validation');
      scope = true;
      native.device.addEventListener('uncapturederror', event => fail(event.error.message));
    }

    await complete;

    if (native instanceof WebGpuBackend) {
      await native.device.queue.onSubmittedWorkDone();
      const error = await native.device.popErrorScope();
      scope = false;

      if (error !== null) {
        throw new Error(error.message);
      }
    }

    return adapter;
  } finally {
    recordPhase('failed');
    clearTimeout(deadline);

    if (scope && native instanceof WebGpuBackend) {
      const error = await native.device.popErrorScope();

      if (error !== null) {
        errors.push(error.message);
      }
    }

    await app.destroy();
    host.remove();
  }
};

export const captureLightingShowcase = async (scene: LightingVisualScene, backend: Backend): Promise<void> => {
  const frames: LightingVisualFrame[] = [];
  const errors: string[] = [];
  const phaseTimings: LightingVisualPhaseTiming[] = [];
  const adapter: Record<string, unknown> = {};
  let completed = false;

  try {
    adapter['direct'] = await captureRun(scene, backend, false, frames, errors, phaseTimings);
    adapter['indirect'] = await captureRun(scene, backend, true, frames, errors, phaseTimings);
    expect(errors).toEqual([]);
    expect(frames).toHaveLength(26);
    expect(frames.every(frame => frame.colorRange > 25)).toBe(true);
    expect(frames[0].png).not.toBe(frames[1].png);
    expect(new Set(frames.filter(frame => frame.phase === 'motion').map(frame => frame.png)).size).toBeGreaterThan(1);
    expect(phaseTimings.map(({ comparison, phase, renderedFrames, outcome }) => ({ comparison, phase, renderedFrames, outcome }))).toEqual([
      { comparison: 'direct', phase: 'warmup-and-still', renderedFrames: warmup + 1, outcome: 'completed' },
      { comparison: 'indirect', phase: 'warmup-and-still', renderedFrames: warmup + 1, outcome: 'completed' },
      { comparison: 'indirect', phase: 'motion', renderedFrames: motionFrames, outcome: 'completed' },
    ]);

    for (const timing of phaseTimings) {
      expect(timing.durationMs).toBeGreaterThanOrEqual(0);
      expect(timing.durationMs).toBeLessThanOrEqual(timing.budgetMs);
    }

    if (scene === 'vfx') {
      for (const still of frames.filter(frame => frame.phase !== 'motion')) {
        expect(still.warmForegroundPixels ?? 0).toBeGreaterThanOrEqual(4);
      }
    }

    completed = true;
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));

    throw error;
  } finally {
    await captureCommands.writeLightingVisualEvidence({
      scene,
      backend,
      browser: server.browser,
      width,
      height,
      settings: {
        source: scene === 'radiance-rooms' ? 'examples/shared/radiance-showcase.ts' : 'examples/shared/advanced-lighting.ts',
        warmupFrames: warmup,
        capturePhaseBudgetsMs: { warmupAndStill: phaseBudgetMs, motion: phaseBudgetMs },
        phaseTimingScope: 'Wall-clock artifact execution including startup/warmup and synchronous native capture, not GPU performance.',
        directComparison: scene === 'radiance-rooms' ? 'Radiance with bounce disabled' : 'Native spatial direct lighting and shadows',
        indirectComparison:
          scene === 'radiance-rooms'
            ? 'Radiance bounce0.7, normals, field emission, density medium'
            : 'Ray DDA balanced24x64, internal120x68, ambient occlusion0.5',
        spatialScale: scene === 'radiance-rooms' ? null : 0.25,
        radianceFieldScale: scene === 'radiance-rooms' ? 1 : null,
        hdr: true,
        toneMapping: 'reinhard',
        timingInstrumentation: false,
        nativeReadback: 'Canvas capture and image-integrity inspection only; not a performance run.',
        cameraCutMotionIndex: 12,
        directLightFlashMotionIndices: scene === 'radiance-rooms' ? null : [16, 19],
        foregroundEmissionAcceptance:
          scene === 'vfx'
            ? {
                rectanglePixels: foreground,
                minimumPixels: 4,
                colorCriteria: ['R >= 170', 'G >= 70', 'R >= G', 'G - B >= 20'],
                scope: 'Visible warm field in the first direct and indirect stills; this does not establish indirect-light quality.',
              }
            : null,
        visualAcceptance: 'pending human review',
      },
      adapter,
      frames,
      phaseTimings,
      errors,
      completed,
    });
  }
};
