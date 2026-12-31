/// <reference types="@webgpu/types" />

import { Application, Color, Scene, Time } from '@codexo/exojs';
import { PointLight3D, SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { Box3, Vector3 } from '@codexo/exojs/math';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { Graphics, type RenderingContext } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, createTorus3D, Material3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d';
import {
  DistortionSource3D,
  MorphToShape3D,
  ParticleColliders3D,
  type ParticleEmission3D,
  ParticleShape3D,
  ParticleSystem3D,
  type ParticleSystemOptions3D,
  ShapeCorrespondence3D,
  SweptTrail3D,
} from '@codexo/exojs/vfx/3d';

import type { AdapterIdentity } from '../vfx-performance-report.ts';
import type { FrameSample, Observation, QualificationWindow } from './contracts.ts';

const host = window as unknown as QualificationWindow;
const settings = host.__EXO_SPATIAL_VFX_SETTINGS__;
let tearingDown = false;
const observation: Observation = {
  status: 'starting',
  error: null,
  adapter: null,
  gpuTimingEnabled: false,
  startupMs: null,
  sceneCreationMs: null,
  queueCompletionWallMs: null,
  diagnosticReadbackWallMs: null,
  diagnostics: [],
  samples: [],
  initialFrames: [],
  metadata: {},
  gpuErrors: [],
};
host.__EXO_SPATIAL_VFX_OBSERVATION__ = observation;
const step = 1 / 60;

const fail = (error: unknown): void => {
  observation.error ??= error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  observation.status = 'failed';
};

const identify = (backend: WebGl2Backend | WebGpuBackend): AdapterIdentity => {
  if (backend instanceof WebGl2Backend) {
    const gl = backend.context;
    const extension = gl.getExtension('WEBGL_debug_renderer_info');

    return {
      backend: 'webgl2',
      source: extension === null ? 'unavailable' : 'webgl-debug-renderer-info',
      vendor: extension === null ? '' : String(gl.getParameter(extension.UNMASKED_VENDOR_WEBGL)),
      renderer: extension === null ? '' : String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)),
      architecture: '',
      device: '',
      fallback: null,
    };
  }

  const info = backend.device.adapterInfo;

  return {
    backend: 'webgpu',
    source: info === undefined ? 'unavailable' : 'webgpu-device-adapter-info',
    vendor: info?.vendor ?? '',
    renderer: info?.description ?? '',
    architecture: info?.architecture ?? '',
    device: info?.device ?? '',
    fallback: (info as (GPUAdapterInfo & { isFallbackAdapter?: boolean }) | undefined)?.isFallbackAdapter ?? null,
  };
};

/** One completion boundary after measured submissions; never used as a GPU execution timer. */
const completion = async (backend: WebGl2Backend | WebGpuBackend): Promise<number> => {
  const started = performance.now();

  if (backend instanceof WebGpuBackend) {
    await backend.device.queue.onSubmittedWorkDone();
  } else {
    const gl = backend.context;
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);

    if (fence === null) {
      throw new Error('Cannot create a native completion fence.');
    }

    try {
      gl.flush();

      while (true) {
        const status = gl.clientWaitSync(fence, 0, 0);

        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
          break;
        }

        if (status === gl.WAIT_FAILED || performance.now() - started > 30_000) {
          throw new Error('Native completion fence failed or timed out.');
        }

        await new Promise<void>(resolve => setTimeout(resolve, 1));
      }
    } finally {
      gl.deleteSync(fence);
    }
  }

  return performance.now() - started;
};

class SpatialVfxBenchmark extends Scene {
  private readonly _world = this.track(new Node3D());
  private readonly _populationRoot = new Node3D();
  private readonly _environment = new SpatialEnvironment();
  private readonly _systems: ParticleSystem3D[] = [];
  private readonly _views: SpatialView[] = [];
  private readonly _trails: SweptTrail3D[] = [];
  private readonly _distortions: DistortionSource3D[] = [];
  private readonly _emitPosition = new Vector3();
  private readonly _trailBase = new Vector3();
  private readonly _trailTip = new Vector3();
  private _morph: MorphToShape3D | null = null;
  private _frame = 0;
  private _authoringMs = 0;
  private _simulationMs = 0;
  private _drawMs = 0;
  private _finished = false;

  public override init(): void {
    const started = performance.now();
    const backend = this._backend();
    observation.adapter = identify(backend);
    observation.gpuTimingEnabled = settings.gpuTiming && backend.setGpuTimingEnabled(true);

    if (backend instanceof WebGpuBackend) {
      backend.device.addEventListener('uncapturederror', event => {
        observation.gpuErrors.push(event.error.message);
        fail(event.error);
      });
      void backend.device.lost.then(info => {
        if (!tearingDown) {
          observation.metadata['deviceLost'] = { reason: info.reason, message: info.message };
          fail(new Error(`WebGPU device lost: ${info.reason}: ${info.message}`));
        }
      });
    }

    this._world.addChild(this._populationRoot);
    this._environment.shadowEnabled = false;
    this._environment.ambientIntensity = 0.6;
    this._environment.sunIntensity = 0.7;
    this._createOpaqueScene();
    const options = this._populationOptions();
    const populations = settings.scenario === 'independent' ? Math.min(settings.emitters, settings.capacity) : 1;

    for (let index = 0; index < populations; index++) {
      const capacity = Math.floor(settings.capacity / populations) + (index < settings.capacity % populations ? 1 : 0);
      const system = new ParticleSystem3D({ ...options, capacity, seed: index * 4096 });
      this._systems.push(system);
      this._populationRoot.addChild(system);
      system.prepareSpatial(backend);
    }

    if (settings.scenario === 'invisible') {
      this._populationRoot.position.x = 1000;
    }

    this._emit(true);

    for (const system of this._systems) {
      system.update(0);
    }

    this._createViews();
    this._createTrails();
    this._createDistortion();
    this._createHybrid();
    observation.sceneCreationMs = performance.now() - started;
    observation.metadata = {
      ...observation.metadata,
      requestedCapacity: settings.capacity,
      populationCount: populations,
      emitterCount: ['shared', 'independent', 'moving', 'world'].includes(settings.scenario)
        ? Math.min(settings.emitters, settings.capacity)
        : 1,
      simulationStepSeconds: step,
      simulationScheduling: 'One fixed simulation step per native RAF, independent of wall time.',
      execution: this._systems.map(system => (system.activeCount === null ? 'gpu' : 'cpu')),
      particleSize: options.size,
      particleGeometry: options.geometry === null ? 'two-triangle billboard' : '12-triangle box',
      transparency: options.transparency,
      softDistance: options.softDistance ?? 0,
      world: { sphereRadius: 3.5, emitterCenter: [0, 0, 0], camera: [0, 3, 14], target: [0, 0, 0] },
      views: this._views.length,
      trails: this._trails.length,
      distortionSources: this._distortions.length,
      trailHistoryCapacity: this._trails.length > 0 ? 64 : 0,
      simulationSpace: options.simulationSpace,
      depth: 'Native opaque-depth testing; weighted effects borrow one shared depth resource.',
      lifecycle:
        settings.scenario === 'churn'
          ? 'Replace one quarter of capacity each frame; lifetime four simulation steps.'
          : 'See per-population final diagnostics.',
      gpuTimingBoundary:
        'Latest resolved native WebGPU timestamps sum particle compute and coordinated render passes; queue uploads remain excluded. WebGL2 times its GL frame stream.',
      separateSimulationGpuMs: null,
      cpuTimingBoundary: 'Authoring, population.update CPU duration, draw submission and complete native frame are separate.',
      readbackBoundary:
        'No population diagnostics inside measured frames. One asynchronous diagnostic read per population after completion.',
      outputBoundary: 'SpatialView render textures + native 2D composition + Application output transform, pixel ratio 1, no MSAA.',
      presentationLatencyMs: null,
      presentationLatencyReason: 'RAF intervals are scheduling observations, not display presentation latency.',
    };
    observation.status = 'running';
    this.systems.add({ postFrame: () => this._sampleFrame() });
  }

  private _backend(): WebGl2Backend | WebGpuBackend {
    const backend = this.app.backend;

    if (!(backend instanceof WebGl2Backend) && !(backend instanceof WebGpuBackend)) {
      throw new Error('Native spatial VFX requires WebGL2 or WebGPU.');
    }

    return backend;
  }

  private _createOpaqueScene(): void {
    const geometry = this.track(createBox3D(10, 0.2, 10));
    const material = this.track(new Material3D({ color: 0x182838, unlit: false }));
    this._world.addChild(new Mesh3D(geometry, material).setPosition(0, -3.6, 0));
    const occluder = this.track(createBox3D(1.3, 5, 1.3));
    this._world.addChild(new Mesh3D(occluder, material).setPosition(1.5, -1, 1));

    if (settings.scenario === 'atmosphere') {
      this._environment.pointLights.push(
        new PointLight3D({ position: { x: 0, y: -1, z: 0 }, color: [1, 0.2, 0.05], radius: 10, intensity: 3 }),
      );
    }
  }

  private _populationOptions(): Omit<ParticleSystemOptions3D, 'capacity'> {
    const scenario = settings.scenario;
    const weighted = scenario === 'soft' || scenario === 'atmosphere';
    let shape: ParticleShape3D | null = null;

    if (scenario === 'morph' || scenario === 'surface') {
      const started = performance.now();
      const geometry = this.track(createTorus3D(2.5, 0.7, 48, 12));
      shape = ParticleShape3D.fromGeometry(geometry, { count: settings.capacity, seed: 761 });

      if (scenario === 'morph') {
        const target = ParticleShape3D.fromSphere(3, { count: settings.capacity, seed: 762, mode: 'surface' });
        this._morph = new MorphToShape3D(new ShapeCorrespondence3D(shape, target, { strategy: 'spatial' }), { progress: 0, dispersion: 1 });
      }

      observation.metadata['shapePreparationMs'] = performance.now() - started;
    }

    let colliders: ParticleColliders3D | null = null;

    if (scenario === 'collisions' || scenario === 'sub-emission') {
      colliders = new ParticleColliders3D();
      colliders.addPlane({ x: 0, y: 1, z: 0 }, -3.4, { restitution: 0.8, friction: 0.05 });
      colliders.addSphere({ x: 0, y: -1, z: 0 }, 1);
      colliders.addBox({ x: 0.85, y: -3.5, z: 0.35 }, { x: 2.15, y: 1.5, z: 1.65 });
      colliders.addCapsule({ x: -2, y: -2, z: 0 }, { x: -2, y: 1, z: 0 }, 0.4);
    }

    return {
      execution: settings.execution,
      simulationSpace: scenario === 'world' ? 'world' : 'local',
      size: weighted ? 0.7 : settings.particleSize,
      opacity: weighted ? 0.09 : 0.65,
      color: scenario === 'atmosphere' ? 0x968a82 : 0x68cfff,
      lifetime: scenario === 'churn' ? 4 * step : 1000,
      acceleration: colliders === null ? { x: 0, y: 0, z: 0 } : { x: 0, y: -2, z: 0 },
      drag: colliders === null ? 0.02 : 0,
      angularVelocity: 0.2,
      transparency: weighted ? 'weighted' : 'additive',
      softDistance: weighted ? 0.7 : 0,
      fadeOut: 0,
      emissive: scenario === 'atmosphere' ? 0.1 : 0.5,
      lit: scenario === 'atmosphere',
      geometry: scenario === 'mesh' ? this.track(createBox3D(1, 1, 1)) : null,
      shape,
      morph: this._morph,
      colliders,
      collisionRadius: 0.015,
      subEmission:
        scenario === 'sub-emission' ? { trigger: 'collision', count: 2, maxDepth: 1, lifetime: 0.4, speed: 1, size: 0.04 } : null,
      eventCapacity: scenario === 'sub-emission' ? Math.min(settings.capacity, 4096) : 0,
      maxEmittersPerStep: Math.min(settings.emitters, 4096),
      bounds: scenario === 'invisible' ? new Box3(new Vector3(-6, -6, -6), new Vector3(6, 6, 6)) : null,
    };
  }

  private _createViews(): void {
    const count = settings.scenario === 'multi-view' ? 2 : 1;

    for (let index = 0; index < count; index++) {
      const camera = this.track(
        new Camera3D({ position: { x: index * 8, y: 3, z: 14 }, target: { x: 0, y: 0, z: 0 }, near: 0.1, far: 100 }),
      );
      const view = this.track(
        new SpatialView(this._world, camera, {
          width: Math.floor(settings.width / count),
          height: settings.height,
          environment: this._environment,
          clear: new Color(0x030810),
        }),
      );
      view.display.position.x = index * Math.floor(settings.width / count);
      this._views.push(view);
    }
  }

  private _createTrails(): void {
    if (settings.scenario !== 'trails') {
      return;
    }

    for (let index = 0; index < Math.min(settings.emitters, 64); index++) {
      const trail = new SweptTrail3D({ capacity: 64, duration: 0.5, distance: 0.03 });
      this._world.addChild(trail);
      this._trails.push(trail);
    }
  }

  private _createHybrid(): void {
    if (settings.scenario !== 'hybrid') {
      return;
    }

    const overlay = new Graphics();
    overlay.fillColor = new Color(0x65ffe1, 0.5);

    for (let index = 0; index < 128; index++) {
      overlay.drawRectangle((index * 97) % settings.width, (index * 43) % settings.height, 8, 8);
    }

    this.ui.addChild(overlay);
  }

  private _createDistortion(): void {
    if (settings.scenario !== 'distortion') {
      return;
    }

    for (let index = 0; index < Math.min(settings.emitters, 64); index++) {
      const source = new DistortionSource3D({
        mode: index % 2 === 0 ? 'heat' : 'shockwave',
        radius: 1.2,
        strength: 8,
        opacity: 0.4,
        softDistance: 0.2,
      });
      source.setPosition(((index % 8) - 3.5) * 0.7, (Math.floor(index / 8) - 3.5) * 0.7, 1);
      this._distortions.push(source);
      this._world.addChild(source);
    }
  }

  private _emit(initial: boolean): void {
    const scenario = settings.scenario;
    const churn = scenario === 'churn';
    const moving = scenario === 'moving' || scenario === 'world';

    if (!initial && !churn && !moving) {
      return;
    }

    const sparse = scenario === 'sparse' || scenario === 'sub-emission';
    const active = sparse ? Math.max(1, Math.floor(settings.capacity / (scenario === 'sparse' ? 64 : 4))) : settings.capacity;
    const emitters = ['shared', 'independent', 'moving', 'world'].includes(scenario) ? Math.min(settings.emitters, active) : 1;
    const amount = churn || moving ? Math.max(1, Math.floor(active / 4)) : active;

    for (let index = 0; index < emitters; index++) {
      const count = Math.floor(amount / emitters) + (index < amount % emitters ? 1 : 0);

      if (count === 0) {
        continue;
      }

      const angle = (index / emitters) * Math.PI * 2;
      this._emitPosition.set(emitters === 1 ? 0 : Math.cos(angle) * 2, 0, emitters === 1 ? 0 : Math.sin(angle) * 2);
      const emission: ParticleEmission3D = {
        position: this._emitPosition,
        seed: (this._frame * settings.capacity + index * Math.floor(amount / emitters) + Math.min(index, amount % emitters)) >>> 0,
        radius: scenario === 'surface' || scenario === 'morph' ? 0 : emitters === 1 ? 3.5 : 0.35,
        spread: scenario === 'camera' ? 0 : 0.15,
        emitterId: index,
        ...(moving ? { lifetime: 4 * step } : {}),
      };
      this._systems[scenario === 'independent' ? index : 0].emit(count, emission);
    }
  }

  public override update(): void {
    if (this._finished) {
      return;
    }

    const started = performance.now();
    this._frame++;
    const time = this._frame * step;

    if (this._morph !== null) {
      this._morph.progress = 0.5 - Math.cos(time) * 0.5;
    }

    if (settings.scenario === 'moving' || settings.scenario === 'world') {
      this._populationRoot.position.x = Math.sin(time) * 2;
    }

    if (settings.scenario === 'camera' || settings.scenario === 'multi-view') {
      for (const [index, view] of this._views.entries()) {
        view.camera.position.set(Math.sin(time * 0.3 + index * 0.5) * 14, 3, Math.cos(time * 0.3 + index * 0.5) * 14);
        view.camera.lookAt({ x: 0, y: 0, z: 0 });
      }
    }

    this._emit(false);

    for (const source of this._distortions) {
      source.update(step);
    }

    for (const [index, trail] of this._trails.entries()) {
      const angle = time * 2 + (index / this._trails.length) * Math.PI * 2;
      this._trailBase.set(Math.cos(angle) * 3, Math.sin(angle * 1.7), Math.sin(angle) * 3);
      this._trailTip.copy(this._trailBase).add({ x: 0, y: 0.08, z: 0 });
      trail.update(Time.seconds(step));
      trail.sample(this._trailBase, this._trailTip);
    }

    this._authoringMs = performance.now() - started;
    const simulate = performance.now();

    if (settings.scenario !== 'camera') {
      for (const system of this._systems) {
        system.update(step);
      }
    }

    this._simulationMs = performance.now() - simulate;
  }

  public override draw(context: RenderingContext): void {
    const started = performance.now();

    for (const view of this._views) {
      view.execute(context);
    }

    this._drawMs = performance.now() - started;
  }

  private _sampleFrame(): void {
    if (observation.status !== 'running') {
      return;
    }

    const stats = this.app.backend.stats;
    const sample: FrameSample = {
      frame: this._frame,
      simulationSeconds: settings.scenario === 'camera' ? 0 : this._frame * step,
      rafDeltaMs: stats.rawFrameDeltaMs,
      cpuFrameMs: stats.frameTimeMs,
      authoringMs: this._authoringMs,
      simulationUpdateMs: this._simulationMs,
      drawSubmissionMs: this._drawMs,
      latestNativeGpuMs: stats.gpuFrameTimeMs,
      drawCalls: stats.drawCalls,
      renderPasses: stats.renderPasses,
      uploadedBufferBytes: stats.bufferUploadBytes,
      uploadedTextureBytes: stats.textureUploadBytes,
      downloadedBytes: stats.downloadBytes,
      accountedGpuBytes: stats.gpuMemoryBytes,
      jsHeapBytes: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
    };

    if (this._frame <= Math.min(settings.warmup, 8)) {
      observation.initialFrames.push(sample);
    }

    if (this._frame > settings.warmup) {
      observation.samples.push(sample);
    }

    if (observation.samples.length >= settings.frames) {
      this._finished = true;
      observation.status = 'collecting';
      void this._finish().catch(fail);
    }
  }

  private async _finish(): Promise<void> {
    observation.queueCompletionWallMs = await completion(this._backend());
    const started = performance.now();
    observation.diagnostics = await Promise.all(this._systems.map(system => system.readDiagnostics()));
    observation.diagnosticReadbackWallMs = performance.now() - started;

    if (observation.status !== 'failed') {
      observation.status = 'complete';
    }
  }
}

const started = performance.now();
const app = new Application({
  canvas: { width: settings.width, height: settings.height, pixelRatio: 1, mount: document.body },
  backend: { type: settings.backend },
  hello: false,
  clearColor: new Color(0x030810),
  rendering: { color: { workingFormat: 'sdr', toneMapping: 'none' }, webglAttributes: { antialias: false } },
});
app.onError.add(fail);
app.onBackendLost.add(() => fail(new Error('Native backend lost during qualification.')));

host.__EXO_SPATIAL_VFX_DESTROY__ = async () => {
  tearingDown = true;
  await app.destroy();
};

void app.start(SpatialVfxBenchmark).then(() => {
  observation.startupMs = performance.now() - started;
}, fail);
