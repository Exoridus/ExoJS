import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { materializeRendererBindings } from '#extensions/materialize';
import { Container } from '#rendering/Container';
import { buildCoreRendererBindings } from '#rendering/coreRendererBindings';
import { Geometry } from '#rendering/geometry/Geometry';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { observeGraphicsBufferTraffic } from '../graphics/bufferTrafficCounters';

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
  | 'mixed-fill-stroke';
interface Options {
  workload: Workload;
  screen: boolean;
  frames: number;
  observe: boolean;
}
interface ObservableGeometry {
  readonly geometry?: Geometry;
  readonly data?: { vertices: Float32Array; indices: Uint16Array };
  readonly uvs?: Float32Array | null;
}
interface ObservableMesh {
  readonly constructor: { readonly prototype: Record<string, unknown> };
  readonly _projectedStroke?: { readonly constructor: { readonly prototype: Record<string, unknown> } };
  readonly _analyticStroke?: { readonly constructor: { readonly prototype: Record<string, unknown> } };
}

const percentile = (values: number[], ratio: number): number =>
  [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * ratio) - 1)] ?? 0;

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
  const scene = new Container();
  scene.preserveDrawOrder = true;
  const drawings: Graphics[] = [];
  let reauthoringMs = 0;
  const supported = 'strokeOptions' in Graphics.prototype;
  const lineColor = new Color(171, 210, 221);
  const fillColor = new Color(40, 100, 112);
  const count = options.workload === 'debug-lines' ? 1000 : options.workload.includes('grid') ? 400 : 120;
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
      const position = (index % 200) * 2.4 - 240;

      if (index < 200) {
        drawing.drawLine(position, -240, position, 240);
      } else {
        drawing.drawLine(-240, position, 240, position);
      }
    } else if (options.workload === 'debug-lines') {
      const x = (index % 40) * 12 - 234;
      const y = Math.floor(index / 40) * 18 - 215;
      drawing.drawLine(x, y, x + 7, y + 9);
    } else {
      drawing.setPosition((index % 12) * 40 - 220, Math.floor(index / 12) * 46 - 207);

      if (options.workload === 'dashed-curves') {
        drawing.drawShape(staticPath);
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

  const render = (frame: number): number => {
    const started = performance.now();
    const zoom = options.workload === 'zoom-grid' ? 0.5 + 0.5 * (1 + Math.sin(frame * 0.07)) : 1;
    target.view
      .resize(width, height)
      .setCenter(frame * 0.08, frame * 0.05)
      .setZoom(zoom);

    if (options.workload === 'moving-polylines') {
      for (let index = 0; index < drawings.length; index++) {
        drawings[index]!.rotation = Math.sin(frame * 0.03 + index) * 20;
      }
    } else if (options.workload === 'incremental-paths') {
      const index = frame % drawings.length;
      const authoringStarted = options.observe ? performance.now() : 0;
      paint(drawings[index]!, index, frame * 0.1);

      if (options.observe) {
        reauthoringMs += performance.now() - authoringStarted;
      }
    }

    backend.resetStats();
    backend.setRenderTarget(target);
    backend.clear(Color.black);
    scene.render(backend);
    backend.flush();

    return performance.now() - started;
  };

  for (let frame = 0; frame < 24; frame++) {
    render(frame);
    await settle();
  }

  const restores: Array<() => void> = [];
  reauthoringMs = 0;
  let geometryVariantBuilds = 0;
  let variantArrayBytes = 0;
  let geometryInvalidations = 0;
  const geometryWorkMs = { variantCreation: 0, projectedUpdate: 0, analyticUpdate: 0 };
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

    prototype[key] = function (this: unknown, ...args: unknown[]) {
      const start = performance.now();
      const result = Reflect.apply(original, this, args) as ObservableGeometry;
      geometryWorkMs[phase] += performance.now() - start;

      if (phase === 'variantCreation') {
        geometryVariantBuilds++;
        variantArrayBytes +=
          (result.data?.vertices.byteLength ?? 0) + (result.data?.indices.byteLength ?? 0) + (result.uvs?.byteLength ?? 0);
      }

      return result;
    };

    restores.push(() => {
      prototype[key] = original;
    });
  };

  if (options.observe) {
    for (const drawing of drawings) {
      for (const node of drawing.children) {
        const mesh = node as unknown as ObservableMesh;
        observeMethod(mesh.constructor.prototype, '_createVariant', 'variantCreation');
        observeMethod(mesh._projectedStroke?.constructor.prototype, '_createVariant', 'variantCreation');
        observeMethod(mesh._projectedStroke?.constructor.prototype, 'update', 'projectedUpdate');
        observeMethod(mesh._analyticStroke?.constructor.prototype, 'update', 'analyticUpdate');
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
  let draws = 0;
  let nativeUploadBytes = 0;
  let nativeNodes = 0;

  try {
    for (let frame = 0; frame < options.frames; frame++) {
      const started = performance.now();
      const elapsed = render(frame + 24);
      await settle();
      cpu.push(elapsed);
      synchronized.push(performance.now() - started);
      draws += backend.stats.drawCalls;
      nativeNodes += backend.stats.submittedNodes;
      nativeUploadBytes += backend.stats.bufferUploadBytes;
    }

    return {
      ...options,
      supported,
      count,
      cpuMs: { p50: percentile(cpu, 0.5), p95: percentile(cpu, 0.95), samples: cpu },
      synchronizedMs: { p50: percentile(synchronized, 0.5), p95: percentile(synchronized, 0.95), samples: synchronized },
      drawCallsPerFrame: draws / options.frames,
      submittedNodesPerFrame: nativeNodes / options.frames,
      nativeBufferUploadBytesPerFrame: nativeUploadBytes / options.frames,
      apiBufferTraffic: traffic.read(),
      apiBufferAvailability: traffic.availability(),
      geometryVariantBuilds: options.observe ? geometryVariantBuilds : null,
      variantArrayBytes: options.observe ? variantArrayBytes : null,
      geometryInvalidations: options.observe ? geometryInvalidations : null,
      geometryWorkMs: options.observe ? { ...geometryWorkMs, reauthoring: reauthoringMs } : null,
      estimatedGpuMemoryBytes: backend.stats.gpuMemoryBytes,
    };
  } finally {
    traffic.restore();

    for (const restore of restores.reverse()) {
      restore();
    }

    scene.destroy();
    lineColor.destroy();
    fillColor.destroy();
    await settle();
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
  }
}
window.strokeBenchmark = { run, environment };
