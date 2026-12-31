import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { materializeRendererBindings } from '#core/extensions/materialize';
import { Container } from '#rendering/Container';
import { buildCoreRendererBindings } from '#rendering/coreRendererBindings';
import { Geometry } from '#rendering/geometry/Geometry';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { observeGraphicsBufferTraffic } from '../graphics/bufferTrafficCounters';
import { installObserverMethods } from '../graphics/observerMethods';
import { observeGraphicsPackCache } from '../graphics/packCacheCounters';

const width = 512;
const height = 512;
const kind = new URLSearchParams(location.search).get('backend') === 'webgpu' ? 'webgpu' : 'webgl2';
const canvas = document.createElement('canvas');
const application = {
  canvas,
  options: {
    canvas: { element: canvas, width, height, pixelRatio: 1 },
    clearColor: Color.black,
    rendering: { webglAttributes: { antialias: false }, releaseContext: true },
  },
} as unknown as Application;
const backend = kind === 'webgpu' ? new WebGpuBackend(application) : new WebGl2Backend(application);
const target = new RenderTexture(width, height);
const completionPixel = new Uint8Array(4);
const ready = (async () => {
  if (backend instanceof WebGpuBackend) {
    materializeRendererBindings(backend, buildCoreRendererBindings({}));
    await backend.initialize();
  } else {
    await backend.initialize();
    materializeRendererBindings(backend, buildCoreRendererBindings({}));
  }
})();

type Workload =
  | 'static-grid'
  | 'debug-lines'
  | 'moving-polylines'
  | 'dashed-curves'
  | 'complex-outlines'
  | 'zoom-grid'
  | 'incremental-paths'
  | 'mixed-fill-stroke'
  | 'static-lines'
  | 'zoom-lines'
  | 'affine-lines'
  | 'affine-polylines'
  | 'closed-polylines'
  | 'transparent-polylines'
  | 'curved-outlines'
  | 'circles'
  | 'transparent-overlap';
interface Options {
  workload: Workload;
  screen: boolean;
  frames: number;
  observe: boolean;
  count?: number;
  warmup?: number;
  gpu?: boolean;
  heap?: boolean;
  raf?: boolean;
}
interface ObservableGeometry {
  readonly geometry?: Geometry;
  readonly data?: { vertices: Float32Array; indices: Uint16Array };
  readonly uvs?: Float32Array | null;
}
interface ObservableLease {
  readonly constructor: { readonly prototype: Record<string, unknown> };
  readonly geometry?: Geometry;
  readonly selected?: object | null;
  readonly _source?: Record<string, unknown>;
}
interface ObservableMesh {
  readonly constructor: { readonly prototype: Record<string, unknown> };
  readonly _projectedStroke?: ObservableLease | null;
  readonly _analyticStroke?: ObservableLease | null;
  readonly _gpuStroke?: ObservableLease | null;
  readonly _renderGeometry?: Geometry | null;
}
interface HeapUsage {
  usedSize: number;
  totalSize: number;
  embedderHeapUsedSize?: number;
  backingStorageSize?: number;
}

const percentile = (values: number[], ratio: number): number =>
  [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * ratio) - 1)] ?? 0;

const nextAnimationFrame = (): Promise<number> => new Promise(resolve => requestAnimationFrame(resolve));

const settle = async (): Promise<void> => {
  if (backend instanceof WebGpuBackend) {
    await backend.device.queue.onSubmittedWorkDone();
  } else {
    // Chromium implements WebGL finish as a flush. A typed-array readback is
    // the completion barrier for this single-sample, already-bound target.
    const gl = backend.context;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);

    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('Benchmark readback framebuffer is incomplete');
    }

    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, completionPixel);

    if (gl.getError() !== gl.NO_ERROR) {
      throw new Error('Benchmark completion readback failed');
    }
  }
};

const runCase = async (options: Options) => {
  await ready;
  const warmup = options.warmup ?? 24;
  const heapBeforeScene = options.heap ? await window.readStrokeHeapUsage() : null;
  const constructionStarted = performance.now();
  const scene = new Container();
  scene.preserveDrawOrder = true;
  const drawings: Graphics[] = [];
  let reauthoringMs = 0;
  const supported = 'strokeOptions' in Graphics.prototype;
  const lineColor = new Color(171, 210, 221, options.workload.startsWith('transparent-') ? 0.5 : 1);
  const fillColor = new Color(40, 100, 112);
  const count = options.count ?? (options.workload === 'debug-lines' ? 1000 : options.workload.includes('grid') ? 400 : 120);
  const columns = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const independentLines = ['debug-lines', 'static-lines', 'zoom-lines', 'affine-lines'].includes(options.workload);
  const staticPath = new GraphicsPath().moveTo(-18, 8).bezierCurveTo(-8, -20, 10, 20, 18, -8);
  const star = new GraphicsPath()
    .moveTo(-15, -12)
    .lineTo(0, -4)
    .lineTo(15, -12)
    .lineTo(9, 0)
    .lineTo(15, 12)
    .lineTo(0, 6)
    .lineTo(-15, 12)
    .closePath();

  const paint = (drawing: Graphics, index: number, phase = 0): void => {
    drawing.clear();
    drawing.lineColor = lineColor;
    drawing.lineWidth = 1.25;
    drawing.strokeOptions = {
      widthSpace: options.screen ? 'screen' : 'local',
      ...(options.workload === 'dashed-curves' ? { dash: [8, 4], cap: 'round', join: 'round' } : {}),
      ...(options.workload === 'complex-outlines' ? { join: 'round' } : {}),
    };

    if (options.workload.includes('grid')) {
      const verticalCount = Math.ceil(count / 2);
      const horizontalCount = count - verticalCount;
      const vertical = index < verticalCount;
      const position =
        options.count === undefined
          ? (index % 200) * 2.4 - 240
          : ((vertical ? index : index - verticalCount) * 480) / Math.max(1, vertical ? verticalCount : horizontalCount) - 240;

      if (vertical) {
        drawing.drawLine(position, -240, position, 240);
      } else {
        drawing.drawLine(-240, position, 240, position);
      }
    } else if (independentLines) {
      const legacy = options.count === undefined && options.workload === 'debug-lines';
      const x = legacy ? (index % 40) * 12 - 234 : (((index % columns) + 0.5) * 440) / columns - 220;
      const y = legacy ? Math.floor(index / 40) * 18 - 215 : ((Math.floor(index / columns) + 0.5) * 440) / rows - 220;

      if (options.workload === 'affine-lines') {
        drawing.setPosition(x, y);
        drawing.drawLine(-3.5, -4.5, 3.5, 4.5);
      } else {
        drawing.drawLine(x, y, x + 7, y + 9);
      }
    } else {
      drawing.setPosition(
        options.count === undefined ? (index % 12) * 40 - 220 : (((index % columns) + 0.5) * 440) / columns - 220,
        options.count === undefined ? Math.floor(index / 12) * 46 - 207 : ((Math.floor(index / columns) + 0.5) * 440) / rows - 220,
      );

      if (options.workload === 'dashed-curves' || options.workload === 'curved-outlines') {
        drawing.drawShape(staticPath);
      } else if (options.workload === 'circles') {
        drawing.drawCircle(0, 0, 14);
      } else if (options.workload === 'closed-polylines') {
        drawing.drawRectangle(-14, -12, 28, 24);
      } else if (options.workload === 'transparent-overlap') {
        drawing.drawPath([-18, -14, 18, 14, -18, 14, 18, -14]);
      } else if (options.workload === 'complex-outlines') {
        drawing.drawShape(star);
      } else if (options.workload === 'mixed-fill-stroke') {
        drawing.fillColor = fillColor;
        drawing.drawRoundedRectangle(-14, -12, 28, 24, 4);
        drawing.drawLine(-14, 14, 14, 14);
      } else {
        drawing.drawPath([-18, 5, -12, -6, -6, 8 + Math.sin(phase), 0, -7, 6, 7, 12, -5, 18, 6]);
      }
    }
  };

  for (let index = 0; index < count; index++) {
    const drawing = new Graphics();
    paint(drawing, index);
    drawings.push(drawing);
    scene.addChild(drawing);
  }

  const constructionMs = performance.now() - constructionStarted;
  const changesZoom = [
    'zoom-grid',
    'zoom-lines',
    'closed-polylines',
    'curved-outlines',
    'circles',
    'transparent-polylines',
    'transparent-overlap',
  ].includes(options.workload);
  const changesAffine = options.workload === 'affine-lines' || options.workload === 'affine-polylines';
  const gpuTimingAvailable = options.gpu === true && backend.setGpuTimingEnabled(true);
  const submissionWorkMs = { authoredChanges: 0, targetSetup: 0, traversalAndSubmission: 0, flush: 0 };

  const render = (frame: number): number => {
    const started = performance.now();
    const zoom = changesZoom ? 0.5 + 0.5 * (1 + Math.sin(frame * 0.07)) : 1;
    const pan = options.workload === 'static-lines' ? 0 : frame;
    target.view
      .resize(width, height)
      .setCenter(pan * 0.08, pan * 0.05)
      .setZoom(zoom);

    if (options.workload === 'moving-polylines' || changesAffine) {
      for (let index = 0; index < drawings.length; index++) {
        drawings[index]!.rotation = Math.sin(frame * 0.03 + index) * 20;

        if (changesAffine) {
          drawings[index]!.setScale(
            (index % 2 === 0 ? 1 : -1) * (1.2 + 0.6 * Math.sin(frame * 0.031 + index)),
            0.7 + 0.4 * Math.cos(frame * 0.023 + index),
          );
        }
      }
    } else if (options.workload === 'incremental-paths') {
      const index = frame % drawings.length;
      const authoringStarted = options.observe ? performance.now() : 0;
      paint(drawings[index]!, index, frame * 0.1);

      if (options.observe) {
        reauthoringMs += performance.now() - authoringStarted;
      }
    }

    let phaseStarted = options.observe ? performance.now() : 0;

    if (options.observe) {
      submissionWorkMs.authoredChanges += phaseStarted - started;
    }

    backend.resetStats();
    backend.setRenderTarget(target);
    backend.clear(Color.black);

    if (options.observe) {
      const now = performance.now();
      submissionWorkMs.targetSetup += now - phaseStarted;
      phaseStarted = now;
    }

    scene.render(backend);

    if (options.observe) {
      const now = performance.now();
      submissionWorkMs.traversalAndSubmission += now - phaseStarted;
      phaseStarted = now;
    }

    backend.flush();

    const finished = performance.now();

    if (options.observe) {
      submissionWorkMs.flush += finished - phaseStarted;
    }

    return finished - started;
  };

  let previousAnimationFrame = options.raf && warmup === 0 ? await nextAnimationFrame() : 0;
  let firstFrameCpuMs: number | null = null;
  let warmupCpuTotalMs = 0;

  for (let frame = 0; frame < warmup; frame++) {
    if (options.raf) {
      previousAnimationFrame = await nextAnimationFrame();
    }

    const elapsed = render(frame);
    firstFrameCpuMs ??= elapsed;
    warmupCpuTotalMs += elapsed;
    await settle();
  }

  const heapAfterWarmup = options.heap ? await window.readStrokeHeapUsage() : null;

  const restores: Array<() => void> = [];
  reauthoringMs = 0;
  submissionWorkMs.authoredChanges = 0;
  submissionWorkMs.targetSetup = 0;
  submissionWorkMs.traversalAndSubmission = 0;
  submissionWorkMs.flush = 0;
  let geometryVariantBuilds = 0;
  let variantArrayBytes = 0;
  let geometryInvalidations = 0;
  const geometryWorkMs = { variantCreation: 0, projectedUpdate: 0, analyticUpdate: 0, gpuUpdate: 0, flatten: 0 };
  const geometryCalls = { variantCreation: 0, projectedUpdate: 0, analyticUpdate: 0, gpuUpdate: 0, flatten: 0 };
  const geometryVersionChanges = { analyticUpdate: 0, gpuUpdate: 0 };
  const projectedSelections = { unchanged: 0, cached: 0, constructed: 0 };
  const availableHooks = new Set<keyof typeof geometryWorkMs>();
  const prototypes = new Map<object, Set<string>>();

  const observeMethod = (prototype: Record<string, unknown> | undefined, key: string, phase: keyof typeof geometryWorkMs): void => {
    if (prototype === undefined || prototypes.get(prototype)?.has(key)) {
      return;
    }

    const original = prototype[key];

    if (typeof original !== 'function') {
      return;
    }

    const observed = prototypes.get(prototype) ?? new Set<string>();
    observed.add(key);
    prototypes.set(prototype, observed);

    const replacement = function (this: ObservableLease, ...args: unknown[]) {
      const version = this.geometry?.version;
      const selection = this.selected;
      const builds = geometryVariantBuilds;
      const start = performance.now();
      const result = Reflect.apply(original, this, args) as ObservableGeometry;
      geometryWorkMs[phase] += performance.now() - start;
      geometryCalls[phase]++;

      if (phase === 'variantCreation') {
        geometryVariantBuilds++;
        variantArrayBytes +=
          (result.data?.vertices.byteLength ?? 0) + (result.data?.indices.byteLength ?? 0) + (result.uvs?.byteLength ?? 0);
      }

      if ((phase === 'analyticUpdate' || phase === 'gpuUpdate') && version !== this.geometry?.version) {
        geometryVersionChanges[phase]++;
      }

      if (phase === 'projectedUpdate') {
        if (geometryVariantBuilds !== builds) {
          projectedSelections.constructed++;
        } else if (selection !== this.selected) {
          projectedSelections.cached++;
        } else {
          projectedSelections.unchanged++;
        }
      }

      return result;
    };

    const restore = installObserverMethods([{ target: prototype, name: key, replacement }]);

    if (restore !== null) {
      restores.push(restore);
      availableHooks.add(phase);
    }
  };

  if (options.observe) {
    for (const drawing of drawings) {
      for (const node of drawing.children) {
        const mesh = node as unknown as ObservableMesh;
        observeMethod(mesh.constructor.prototype, '_createVariant', 'variantCreation');
        observeMethod(mesh._projectedStroke?.constructor.prototype, '_createVariant', 'variantCreation');
        observeMethod(mesh._projectedStroke?.constructor.prototype, 'update', 'projectedUpdate');
        observeMethod(mesh._analyticStroke?.constructor.prototype, 'update', 'analyticUpdate');
        observeMethod(mesh._gpuStroke?.constructor.prototype, 'update', 'gpuUpdate');
        observeMethod(mesh._projectedStroke?._source, 'flatten', 'flatten');
      }
    }

    const invalidate = Geometry.prototype.invalidate;

    Geometry.prototype.invalidate = function (this: Geometry) {
      geometryInvalidations++;

      return invalidate.call(this);
    };

    restores.push(() => {
      Geometry.prototype.invalidate = invalidate;
    });
  }

  const traffic = observeGraphicsBufferTraffic(
    backend instanceof WebGpuBackend
      ? { backend: 'webgpu', device: backend.device, queue: backend.device.queue }
      : { backend: 'webgl2', context: backend.context },
    options.observe,
  );
  const cpu: number[] = [];
  const synchronized: number[] = [];
  const animationFrameIntervals: number[] = [];
  const latestResolvedGpuMs: Array<number | null> = [];
  let nativePackCache: object | null = null;

  for (const renderer of backend.rendererRegistry.renderers()) {
    const cache = (renderer as unknown as { readonly _automaticBatches?: object })._automaticBatches;

    if (cache !== undefined) {
      nativePackCache = cache;
      break;
    }
  }

  const packs = observeGraphicsPackCache(nativePackCache, options.observe);
  const observedGeometryMetrics = (metrics: typeof geometryCalls) =>
    Object.fromEntries(
      Object.entries(metrics).map(([key, value]) => [key, availableHooks.has(key as keyof typeof geometryCalls) ? value : null]),
    );
  let draws = 0;
  let nativeUploadBytes = 0;
  let nativeNodes = 0;
  let nativePasses = 0;
  let nativeBatches = 0;

  try {
    for (let frame = 0; frame < options.frames; frame++) {
      if (options.raf) {
        const now = await nextAnimationFrame();
        animationFrameIntervals.push(now - previousAnimationFrame);
        previousAnimationFrame = now;
      }

      const started = performance.now();
      const elapsed = render(frame + warmup);
      await settle();
      cpu.push(elapsed);
      synchronized.push(performance.now() - started);
      draws += backend.stats.drawCalls;
      nativeNodes += backend.stats.submittedNodes;
      nativeUploadBytes += backend.stats.bufferUploadBytes;
      nativePasses += backend.stats.renderPasses;
      nativeBatches += backend.stats.batches;

      if (options.gpu) {
        latestResolvedGpuMs.push(gpuTimingAvailable ? backend.stats.gpuFrameTimeMs : null);
      }
    }

    const heapAfterWindow = options.heap ? await window.readStrokeHeapUsage() : null;

    return {
      ...options,
      supported,
      count,
      warmup,
      constructionMs,
      firstFrameCpuMs: firstFrameCpuMs ?? cpu[0] ?? null,
      warmupCpuTotalMs,
      cpuMs: { p50: percentile(cpu, 0.5), p95: percentile(cpu, 0.95), p99: percentile(cpu, 0.99), samples: cpu },
      synchronizedMs: {
        p50: percentile(synchronized, 0.5),
        p95: percentile(synchronized, 0.95),
        p99: percentile(synchronized, 0.99),
        samples: synchronized,
      },
      animationFrameIntervalsMs: options.raf
        ? {
            p50: percentile(animationFrameIntervals, 0.5),
            p95: percentile(animationFrameIntervals, 0.95),
            p99: percentile(animationFrameIntervals, 0.99),
            samples: animationFrameIntervals,
          }
        : null,
      gpuTimingAvailable,
      latestResolvedGpuMs: options.gpu ? latestResolvedGpuMs : null,
      drawCallsPerFrame: draws / options.frames,
      renderPassesPerFrame: nativePasses / options.frames,
      batchesPerFrame: nativeBatches / options.frames,
      submittedNodesPerFrame: nativeNodes / options.frames,
      nativeBufferUploadBytesPerFrame: nativeUploadBytes / options.frames,
      apiBufferTraffic: traffic.read(),
      apiBufferAvailability: traffic.availability(),
      packCache: packs.read(),
      packCacheAvailability: packs.availability(),
      geometryVariantBuilds: options.observe ? geometryVariantBuilds : null,
      variantArrayBytes: options.observe ? variantArrayBytes : null,
      geometryInvalidations: options.observe ? geometryInvalidations : null,
      geometryWorkMs: options.observe ? { ...observedGeometryMetrics(geometryWorkMs), reauthoring: reauthoringMs } : null,
      geometryCalls: options.observe ? observedGeometryMetrics(geometryCalls) : null,
      geometryVersionChanges: options.observe
        ? {
            analyticUpdate: availableHooks.has('analyticUpdate') ? geometryVersionChanges.analyticUpdate : null,
            gpuUpdate: availableHooks.has('gpuUpdate') ? geometryVersionChanges.gpuUpdate : null,
          }
        : null,
      projectedSelections: options.observe && availableHooks.has('projectedUpdate') ? projectedSelections : null,
      availableHooks: options.observe ? [...availableHooks] : [],
      submissionWorkMs: options.observe ? submissionWorkMs : null,
      heapBeforeScene,
      heapAfterWarmup,
      heapAfterWindow,
      retainedWindowHeapDeltaBytes:
        heapAfterWarmup === null || heapAfterWindow === null ? null : heapAfterWindow.usedSize - heapAfterWarmup.usedSize,
      estimatedGpuMemoryBytes: backend.stats.gpuMemoryBytes,
    };
  } finally {
    traffic.restore();
    packs.restore();

    for (const restore of restores.reverse()) {
      restore();
    }

    scene.destroy();
    lineColor.destroy();
    fillColor.destroy();
    await settle();
    backend.setGpuTimingEnabled(false);
  }
};

const run = async (options: Options) => {
  await ready;
  const device = backend instanceof WebGpuBackend ? backend.device : undefined;
  device?.pushErrorScope('validation');
  const outcome = await runCase(options).then(
    result => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const validationError = device === undefined ? null : await device.popErrorScope();

  if (!outcome.ok) {
    throw outcome.error;
  }

  if (validationError !== null) {
    throw new Error(`Benchmark WebGPU validation failed: ${validationError.message}`);
  }

  return outcome.result;
};

const environment = async () => {
  await ready;

  if (backend instanceof WebGpuBackend) {
    const info = backend.device.adapterInfo;

    return {
      backend: kind,
      adapter: {
        vendor: info.vendor,
        architecture: info.architecture,
        device: info.device,
        description: info.description,
      },
      fallback: info.isFallbackAdapter,
      timing: 'CPU wall and synchronized queue completion; no physical GPU clock claim',
    };
  }

  const gl = backend.context;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');

  return {
    backend: kind,
    renderer: debug === null ? gl.getParameter(gl.RENDERER) : gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
    timing:
      'CPU submission wall and completion wall including blocking 1px readPixels; software renderer unless adapter record says otherwise',
  };
};

declare global {
  interface Window {
    strokeBenchmark: { run: typeof run; environment: typeof environment };
    readStrokeHeapUsage(): Promise<HeapUsage>;
  }
}
window.strokeBenchmark = { run, environment };
