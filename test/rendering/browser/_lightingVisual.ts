/** Actual native Playground scenes, captured before teardown with explicit diagnostic settings. */
import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { expect } from 'vitest';
import { commands, server } from 'vitest/browser';

import { AdvancedLightingScene, type LightingShowcaseKind } from '../../../examples/shared/advanced-lighting.ts';
import { RadianceRoomsNextScene } from '../../../examples/shared/radiance-showcase.ts';
import type {
  LightingVisualFrame,
  LightingVisualObservation,
  LightingVisualPayload,
  LightingVisualPhaseTiming,
  LightingVisualScene,
} from './lightingVisualCommand';
import { lightingMotionFrames } from './lightingVisualFrames';

declare const __EXOJS_LIGHTING_FULL_MOTION__: boolean;

const width = 480;
const height = 270;
const warmup = 16;
const motionFrames = lightingMotionFrames(__EXOJS_LIGHTING_FULL_MOTION__);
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
  observations: LightingVisualObservation[],
  adapters: Record<string, unknown>,
  checkpoint: () => Promise<void>,
): Promise<void> => {
  let frame = 0;
  let simulationFrame = 0;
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
    console.info('[lighting-visual phase]', JSON.stringify({ scene: kind, ...phaseTimings.at(-1) }));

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

  const fail = (error: unknown): void => {
    recordPhase('failed');
    const detail = error instanceof Error ? error.message : String(error);
    errors.push(detail);
    finished = true;
    app.stop();
    rejectFrames(new Error(detail));
  };

  const beginPhase = (next: LightingVisualPhaseTiming['phase']): void => {
    phase = next;
    phaseStartFrame = frame;
    phaseStarted = performance.now();
    console.info(
      '[lighting-visual phase start]',
      JSON.stringify({ scene: kind, comparison: indirect ? 'indirect' : 'direct', phase, frame }),
    );
    deadline = setTimeout(() => {
      recordPhase('timed-out');
      fail(`Native lighting visual ${phase} phase exceeded 120 seconds.`);
    }, phaseBudgetMs);
  };

  const beginObservation = (
    stage: LightingVisualObservation['stage'],
    simulationFrame: number | null = null,
  ): LightingVisualObservation => {
    const observation: LightingVisualObservation = {
      comparison: indirect ? 'indirect' : 'direct',
      stage,
      simulationFrame,
      startedAtMs: performance.now(),
      durationMs: null,
      outcome: 'running',
    };
    observations.push(observation);

    if (stage !== 'native-png-readback') {
      console.info('[lighting-visual cleanup start]', JSON.stringify({ scene: kind, ...observation }));
    }

    return observation;
  };

  const finishObservation = (observation: LightingVisualObservation, success: boolean): void => {
    observation.durationMs = performance.now() - observation.startedAtMs;
    observation.outcome = success ? 'completed' : 'failed';

    if (observation.stage !== 'native-png-readback') {
      console.info('[lighting-visual cleanup end]', JSON.stringify({ scene: kind, ...observation }));
    }
  };

  const motionIndexForFrame = (): number | undefined => motionFrames[frame - warmup - 2];

  const pose = (scene: Showcase): void => {
    const index = motionIndexForFrame();

    if (index === undefined) {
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
        const motionIndex = motionIndexForFrame();
        const target = motionIndex === undefined ? Math.min(frame, warmup) : warmup + 1 + motionIndex;

        // Preserve the fluid's fixed steps between poses without submitting an image for each step.
        for (let step = Math.min(simulationFrame + 1, target); step <= target; step++) {
          scene.setFrame(step);
        }

        simulationFrame = target;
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
          // The original native PNG is captured after Application.flush.
          // No screenshot depends on the compositor retaining a destroyed scene's image.
          const motionIndex = motionIndexForFrame() ?? null;
          const readback = beginObservation('native-png-readback', simulationFrame);
          let png: string;

          try {
            png = canvas.toDataURL('image/png');
            finishObservation(readback, true);
          } catch (error) {
            finishObservation(readback, false);

            throw error;
          }

          frames.push({
            phase: motionIndex === null ? (indirect ? 'indirect' : 'direct') : 'motion',
            simulationFrame,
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
          });

          if (frame === warmup + 1) {
            recordPhase('completed');

            if (indirect) {
              beginPhase('motion');
            }
          }

          if (!indirect || frame === warmup + 1 + motionFrames.length) {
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
  let framesCompleted = false;
  let captureError: Error | null = null;
  const cleanupErrors: Error[] = [];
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
    adapters[indirect ? 'indirect' : 'direct'] = adapter;

    if (native instanceof WebGpuBackend) {
      native.device.pushErrorScope('validation');
      scope = true;
      native.device.addEventListener('uncapturederror', event => fail(event.error.message));
    }

    await complete;
    framesCompleted = true;
  } catch (error) {
    captureError = error instanceof Error ? error : new Error(String(error));

    if (!errors.includes(captureError.message)) {
      errors.push(captureError.message);
    }
  } finally {
    // A watchdog/startup/backend error can arrive outside postFrame. Stop the
    // scheduler before any promise so cleanup cannot keep adding GPU work.
    app.stop();
    recordPhase('failed');
    clearTimeout(deadline);

    const cleanup = async (stage: LightingVisualObservation['stage'], operation: () => Promise<unknown>): Promise<void> => {
      const observation = beginObservation(stage);

      try {
        await operation();
        finishObservation(observation, true);
      } catch (error) {
        const detail = error instanceof Error ? error : new Error(String(error));
        cleanupErrors.push(detail);
        errors.push(detail.message);
        finishObservation(observation, false);
      }
    };

    // Bounded to one checkpoint per direct/indirect run.
    // It is explicitly incomplete and never encodes a clip. A slow native
    // validation/destroy cannot erase the already captured failed evidence.
    await cleanup('checkpoint', checkpoint);

    if (framesCompleted && native instanceof WebGpuBackend) {
      const device = native.device;
      await cleanup('queue-drain', () => device.queue.onSubmittedWorkDone());
    }

    if (scope && native instanceof WebGpuBackend) {
      const device = native.device;
      await cleanup('validation-scope', async () => {
        const error = await device.popErrorScope();

        if (error !== null) {
          throw new Error(error.message);
        }
      });
    }

    await cleanup('application-destroy', () => app.destroy());
    host.remove();
  }

  const failure = captureError ?? cleanupErrors[0];

  if (failure !== undefined) {
    throw failure;
  }
};

export const captureLightingShowcase = async (scene: LightingVisualScene, backend: Backend): Promise<void> => {
  const frames: LightingVisualFrame[] = [];
  const errors: string[] = [];
  const phaseTimings: LightingVisualPhaseTiming[] = [];
  const observations: LightingVisualObservation[] = [];
  const adapter: Record<string, unknown> = {};
  let completed = false;

  const save = async (checkpoint: boolean): Promise<void> => {
    await captureCommands.writeLightingVisualEvidence({
      scene,
      backend,
      browser: server.browser,
      width,
      height,
      settings: {
        source: scene === 'radiance-rooms' ? 'examples/shared/radiance-showcase.ts' : 'examples/shared/advanced-lighting.ts',
        warmupFrames: warmup,
        motionSampling: __EXOJS_LIGHTING_FULL_MOTION__ ? 'consecutive rendering' : 'selected poses with intermediate simulation steps',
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
        nativeReadback: 'One original native canvas PNG readback; decoded pixel checks on Node. Not a performance run.',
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
      observations,
      errors,
      fullMotion: __EXOJS_LIGHTING_FULL_MOTION__,
      completed: checkpoint ? false : completed,
      checkpoint,
    });
  };

  try {
    await captureRun(scene, backend, false, frames, errors, phaseTimings, observations, adapter, () => save(true));
    await captureRun(scene, backend, true, frames, errors, phaseTimings, observations, adapter, () => save(true));
    expect(errors).toEqual([]);
    expect(frames).toHaveLength(2 + motionFrames.length);
    expect(phaseTimings.map(({ comparison, phase, renderedFrames, outcome }) => ({ comparison, phase, renderedFrames, outcome }))).toEqual([
      { comparison: 'direct', phase: 'warmup-and-still', renderedFrames: warmup + 1, outcome: 'completed' },
      { comparison: 'indirect', phase: 'warmup-and-still', renderedFrames: warmup + 1, outcome: 'completed' },
      { comparison: 'indirect', phase: 'motion', renderedFrames: motionFrames.length, outcome: 'completed' },
    ]);

    for (const timing of phaseTimings) {
      expect(timing.durationMs).toBeGreaterThanOrEqual(0);
      expect(timing.durationMs).toBeLessThanOrEqual(timing.budgetMs);
    }

    // Decoded color/foreground/difference gates run in the Node evidence
    // command, against these exact native PNG bytes, before marking success.
    completed = true;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);

    if (!errors.includes(detail)) {
      errors.push(detail);
    }

    throw error;
  } finally {
    await save(false);
  }
};
