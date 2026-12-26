import { commands } from 'vitest/browser';

import { Color } from '#core/Color';
import type { Container } from '#rendering/Container';
import { Mesh } from '#rendering/mesh/Mesh';
import { Graphics } from '#rendering/primitives/Graphics';
import { DataTexture } from '#rendering/texture/DataTexture';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { TextureFormat } from '#rendering/types';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import type { SamplingProfileNode } from '../webgpu/heapSamplingCommands';
import type { GraphicsBenchmarkOptions, GraphicsHeapUsage } from './benchmarkCommands';
import { assertNativeGraphicsAdapter, graphicsBrowserArguments } from './browserProfile';
import { type GraphicsBufferTrafficCounts, graphicsBufferTrafficDelta, observeGraphicsBufferTraffic } from './bufferTrafficCounters';
import { type GraphicsCompilationCounts, observeGraphicsCompilations } from './compilationCounters';
import { type GraphicsGeometryWorkCounts, graphicsGeometryWorkDelta, observeGraphicsGeometryWork } from './geometryWorkCounters';
import { type GraphicsWorkload, graphicsWorkloads } from './graphicsWorkloads';
import { graphicsBenchmarkInstrumentation } from './instrumentation';
import { type GraphicsPackCacheCounts, graphicsPackCacheDelta, observeGraphicsPackCache } from './packCacheCounters';

type Backend = WebGl2Backend | WebGpuBackend;
interface BenchmarkCommands {
  getGraphicsBenchmarkOptions(): Promise<GraphicsBenchmarkOptions>;
  emitGraphicsRecord(record: unknown): Promise<number>;
  startHeapSampling(interval: number): Promise<number>;
  stopHeapSampling(): Promise<SamplingProfileNode>;
  readGraphicsHeapUsage(): Promise<GraphicsHeapUsage>;
}
const sink = commands as unknown as BenchmarkCommands;

const findNativePackCache = (backend: Backend): object | null => {
  for (const renderer of backend.rendererRegistry.renderers()) {
    const cache = (renderer as unknown as { readonly _automaticBatches?: object })._automaticBatches;

    if (cache !== undefined) {
      return cache;
    }
  }

  return null;
};

const paint = (graphics: Graphics, workload: GraphicsWorkload, start = 0, count = workload.count): void => {
  const columns = Math.ceil(Math.sqrt(workload.count));
  const cell = 480 / columns;

  for (let i = start; i < start + count; i++) {
    const x = 16 + (i % columns) * cell;
    const y = 16 + Math.floor(i / columns) * cell;
    graphics.fillColor = new Color(i % 2 === 0 ? 0x55aac3 : 0xe7a857);

    if (workload.shape === 'varied-rounded-rectangle') {
      graphics.drawRoundedRectangle(
        x,
        y,
        cell * (0.6 + (0.2 * (i % 29)) / 28),
        cell * (0.55 + (0.25 * (i % 17)) / 16),
        cell * (0.14 + (0.09 * (i % 13)) / 12),
      );
    } else if (workload.shape === 'circle' || (workload.shape === 'mixed' && i % 3 === 0)) {
      graphics.drawCircle(x + cell * 0.4, y + cell * 0.4, cell * 0.3);
    } else if (workload.shape === 'mixed' && i % 3 === 1) {
      graphics.drawRoundedRectangle(x, y, cell * 0.8, cell * 0.65, cell * 0.16);
    } else {
      graphics.drawRectangle(x, y, cell * 0.8, cell * 0.65);
    }
  }
};

const percentiles = (values: readonly number[]) => {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;

  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), min: sorted[0]!, max: sorted.at(-1)! };
};

const sampledBytes = (head: SamplingProfileNode): { wholePage: number; engine: number } => {
  let wholePage = 0;
  let engine = 0;

  const visit = (node: SamplingProfileNode, sourceIsEngine: boolean): void => {
    const url = node.callFrame.url;
    const fromEngine = url.length === 0 ? sourceIsEngine : url.includes('/src/') && !url.includes('/node_modules/');
    wholePage += node.selfSize;

    if (fromEngine) {
      engine += node.selfSize;
    }

    for (const child of node.children) {
      visit(child, fromEngine);
    }
  };

  visit(head, false);

  return { wholePage, engine };
};

/** One scene and one measurement mode per fresh browser process. */
export const runGraphicsBenchmark = async (name: 'webgl2' | 'webgpu', createBackend: () => Promise<Backend>): Promise<void> => {
  const options = await sink.getGraphicsBenchmarkOptions();
  const workload = graphicsWorkloads.find(candidate => candidate.name === options.workload);

  if (workload === undefined) {
    throw new Error(`Unknown Graphics workload: ${options.workload}`);
  }

  let snapshot: ((source: Graphics) => Container) | null = null;

  if (options.representation === 'compiled-snapshot') {
    if (workload.mode === 'texture') {
      throw new Error('Texture-region diagnostics require the native mesh representation.');
    }

    const moduleUrl = '/src/rendering/primitives/CompiledGraphics.ts';
    const module = (await import(/* @vite-ignore */ moduleUrl)) as { CompiledGraphics: new (source: Graphics) => Container };
    snapshot = source => new module.CompiledGraphics(source);
  }

  const backendStarted = performance.now();
  const backend = await createBackend().catch((error: unknown) => {
    throw new Error('Graphics benchmark backend creation failed', { cause: error });
  });
  const backendInitializationMs = performance.now() - backendStarted;
  let backendDestroyed = false;
  let restoreCompilations = (): void => {};
  let restoreBufferTraffic = (): void => {};
  let restorePackCache = (): void => {};

  try {
    const compilations = observeGraphicsCompilations(backend);
    restoreCompilations = compilations.restore;
    const gpu = backend instanceof WebGpuBackend;
    const bufferTraffic = observeGraphicsBufferTraffic(
      gpu ? { backend: 'webgpu', device: backend.device, queue: backend.device.queue } : { backend: 'webgl2', context: backend.context },
      options.mode !== 'alloc',
    );
    restoreBufferTraffic = bufferTraffic.restore;
    const packCache = observeGraphicsPackCache(findNativePackCache(backend), options.mode !== 'alloc');
    restorePackCache = packCache.restore;
    const identity = gpu
      ? (() => {
          const info = backend.device.adapterInfo;

          return {
            vendor: info?.vendor ?? null,
            architecture: info?.architecture ?? null,
            device: info?.device ?? null,
            description: info?.description ?? null,
            isFallbackAdapter: info?.isFallbackAdapter ?? null,
            features: [...backend.device.features],
          };
        })()
      : (() => {
          const extension = backend.context.getExtension('WEBGL_debug_renderer_info');

          return {
            renderer: extension === null ? null : String(backend.context.getParameter(extension.UNMASKED_RENDERER_WEBGL)),
            vendor: extension === null ? null : String(backend.context.getParameter(extension.UNMASKED_VENDOR_WEBGL)),
            version: String(backend.context.getParameter(backend.context.VERSION)),
          };
        })();

    if (options.browserProfile === 'native') {
      assertNativeGraphicsAdapter(identity);
    }

    if (gpu) {
      try {
        await backend.device.queue.onSubmittedWorkDone();
      } catch (error) {
        throw new Error('Graphics benchmark initial GPU completion failed', { cause: error });
      }

      backend.device.pushErrorScope('validation');
    }

    const heapBeforeScene = options.mode === 'alloc' ? await sink.readGraphicsHeapUsage() : null;
    const target = new RenderTexture(512, 512, { format: TextureFormat.Rgba8Srgb });
    backend.setRenderTarget(target);
    const constructionStarted = performance.now();
    const graphics = new Graphics();
    const regionTexture = workload.mode === 'texture' ? new DataTexture({ width: 1024, height: 1024, format: TextureFormat.Rgba8 }) : null;

    if (regionTexture === null) {
      paint(graphics, workload);
    } else {
      regionTexture.buffer.fill(255);
      graphics.addChild(
        new Mesh({
          vertices: new Float32Array([16, 16, 496, 16, 496, 496, 16, 496]),
          indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
          uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
          texture: regionTexture,
        }),
      );
    }

    const constructionMs = performance.now() - constructionStarted;
    const geometryWork = observeGraphicsGeometryWork(graphics);
    let root: Container = graphics;
    const sourceMeshCount = graphics.children.length;
    let authoredShapeCount = workload.count;
    const sourceRetainedDuringMeasurement = snapshot === null || workload.mode === 'redraw' || workload.mode === 'append';
    let sourceDestroyed = false;

    let cleanedUp = false;

    const cleanup = (): void => {
      if (cleanedUp) {
        return;
      }

      cleanedUp = true;

      try {
        root.destroy();

        if (root === graphics) {
          sourceDestroyed = true;
        }
      } finally {
        try {
          if (!sourceDestroyed) {
            graphics.destroy();
            sourceDestroyed = true;
          }

          backend.setRenderTarget(null);
          target.destroy();
          regionTexture?.destroy();
        } finally {
          try {
            backendDestroyed = true;
            backend.destroy();
          } finally {
            geometryWork.restore();
          }
        }
      }
    };

    const drain = async (): Promise<void> => {
      if (gpu) {
        try {
          await backend.device.queue.onSubmittedWorkDone();
        } catch (error) {
          throw new Error('Graphics benchmark GPU completion failed', { cause: error });
        }
      } else {
        backend.context.finish();
      }
    };

    let previousRenderArray: object | null = null;
    let renderArrayIdentityChanges = 0;

    const frame = (index: number): number => {
      const started = performance.now();

      if (workload.mode === 'redraw') {
        graphics.clear();
        paint(graphics, workload);
      } else if (workload.mode === 'append') {
        paint(graphics, workload, authoredShapeCount, 1);
        authoredShapeCount++;
      } else if (workload.mode === 'transform') {
        root.setPosition(Math.sin(index * 0.07) * 2, Math.cos(index * 0.09) * 2);
      } else if (regionTexture !== null) {
        const edge = workload.textureRegion!;
        const x = 1 + ((index * 13) % (1023 - edge));
        const y = 1 + ((index * 7) % (1023 - edge));
        const bytes = regionTexture.buffer;
        const value = (bytes[(y * 1024 + x) * 4]! + 1) & 255;

        for (let row = y; row < y + edge; row++) {
          bytes.fill(value, (row * 1024 + x) * 4, (row * 1024 + x + edge) * 4);
        }

        regionTexture.commitRect(x, y, edge, edge);
      }

      if (snapshot !== null && (workload.mode === 'redraw' || workload.mode === 'append')) {
        root.destroy();
        root = snapshot(graphics);
      }

      backend.resetStats();
      backend.clear(Color.black);
      root.render(backend);
      backend.flush();
      const elapsed = performance.now() - started;
      const child = root.getChildAt(0) as unknown as { readonly _renderVertices?: Float32Array; readonly vertices: Float32Array };
      const renderArray = child._renderVertices ?? child.vertices;

      if (previousRenderArray !== null && previousRenderArray !== renderArray) {
        renderArrayIdentityChanges++;
      }

      previousRenderArray = renderArray;

      return elapsed;
    };

    try {
      const snapshotStarted = performance.now();
      root = snapshot?.(graphics) ?? graphics;
      const snapshotMs = snapshot === null ? null : performance.now() - snapshotStarted;
      const geometryWorkAfterInitialSnapshot = geometryWork.read();
      const bufferTrafficAfterInitialSnapshot = bufferTraffic.read();
      const packCacheAfterInitialSnapshot = packCache.read();

      if (!sourceRetainedDuringMeasurement) {
        graphics.destroy();
        sourceDestroyed = true;
      }

      if (workload.mode === 'cache') {
        root.cacheAsTexture = true;
      }

      const gpuTimingAvailable = options.mode === 'gpu' && backend.setGpuTimingEnabled(true);
      let firstFrameMs = 0;
      let firstFrameCompilations: GraphicsCompilationCounts | null = null;
      let geometryWorkAfterFirstFrame: GraphicsGeometryWorkCounts | null = null;
      let bufferTrafficAfterFirstFrame: GraphicsBufferTrafficCounts | null = null;
      let packCacheAfterFirstFrame: GraphicsPackCacheCounts | null = null;

      for (let index = 0; index < options.warmup; index++) {
        const elapsed = frame(index);

        if (index === 0) {
          firstFrameMs = elapsed;
          firstFrameCompilations = compilations.read();
          geometryWorkAfterFirstFrame = geometryWork.read();
        }

        await drain();

        if (index === 0) {
          bufferTrafficAfterFirstFrame = bufferTraffic.read();
          packCacheAfterFirstFrame = packCache.read();
        }
      }

      const lastWarmupFrame = backend.stats.frame;
      const heapAfterWarmup = options.mode === 'alloc' ? await sink.readGraphicsHeapUsage() : null;
      const compilationsAfterWarmup = compilations.read();
      const geometryWorkAfterWarmup = geometryWork.read();
      const bufferTrafficAfterWarmup = bufferTraffic.read();
      const packCacheAfterWarmup = packCache.read();
      let previousCompilations = compilationsAfterWarmup;
      let previousGeometryWork = geometryWorkAfterWarmup;
      let previousBufferTraffic = bufferTrafficAfterWarmup;
      let previousPackCache = packCacheAfterWarmup;
      const samples: Array<{
        cpuSubmissionMs: number;
        drawCalls: number;
        bufferUploadBytes: number;
        textureUploadBytes: number;
        renderPasses: number;
        batches: number;
        submittedNodes: number;
        gpuMemoryBytesEstimate: number;
        latestResolvedGpuFrameTimeMs: number | null;
        gpuSampleMs: number | null;
        gpuSampleFrame: number | null;
        shaderCreationCalls: number;
        programOrPipelineCreationCalls: number;
        geometryWork: GraphicsGeometryWorkCounts;
        bufferTraffic: GraphicsBufferTrafficCounts;
        packCache: GraphicsPackCacheCounts;
      }> = [];

      if (options.mode === 'alloc') {
        await sink.startHeapSampling(512);
      }

      for (let index = 0; index < options.frames; index++) {
        const elapsed = frame(options.warmup + index);

        if (options.mode !== 'alloc') {
          const {
            drawCalls,
            bufferUploadBytes,
            textureUploadBytes,
            renderPasses,
            batches,
            submittedNodes,
            gpuMemoryBytes: gpuMemoryBytesEstimate,
            gpuFrameTimeMs,
            gpuSampleMs,
            gpuSampleFrame,
          } = backend.stats;
          const currentCompilations = compilations.read();
          const currentGeometryWork = geometryWork.read();
          await drain();
          const currentBufferTraffic = bufferTraffic.read();
          const currentPackCache = packCache.read();
          samples.push({
            cpuSubmissionMs: elapsed,
            drawCalls,
            bufferUploadBytes,
            textureUploadBytes,
            renderPasses,
            batches,
            submittedNodes,
            gpuMemoryBytesEstimate,
            latestResolvedGpuFrameTimeMs: options.mode === 'gpu' ? gpuFrameTimeMs : null,
            // A delayed warmup result is outside the measurement window.
            gpuSampleMs: options.mode === 'gpu' && (gpuSampleFrame ?? 0) > lastWarmupFrame ? (gpuSampleMs ?? null) : null,
            gpuSampleFrame: options.mode === 'gpu' ? (gpuSampleFrame ?? null) : null,
            shaderCreationCalls: currentCompilations.shaders - previousCompilations.shaders,
            programOrPipelineCreationCalls: currentCompilations.programsOrPipelines - previousCompilations.programsOrPipelines,
            geometryWork: graphicsGeometryWorkDelta(currentGeometryWork, previousGeometryWork),
            bufferTraffic: graphicsBufferTrafficDelta(currentBufferTraffic, previousBufferTraffic),
            packCache: graphicsPackCacheDelta(currentPackCache, previousPackCache),
          });
          previousCompilations = currentCompilations;
          previousGeometryWork = currentGeometryWork;
          previousBufferTraffic = currentBufferTraffic;
          previousPackCache = currentPackCache;
        } else {
          await drain();
        }
      }

      const profile = options.mode === 'alloc' ? await sink.stopHeapSampling() : null;
      const sampled = profile === null ? null : sampledBytes(profile);
      const heapAfterWindow = options.mode === 'alloc' ? await sink.readGraphicsHeapUsage() : null;
      const geometryWorkAfterWindow = geometryWork.read();
      const bufferTrafficAfterWindow = bufferTraffic.read();
      const packCacheAfterWindow = packCache.read();
      let renderVertices = 0;
      let renderIndices = 0;

      for (const child of root.children) {
        const mesh = child as unknown as {
          _renderVertexCount?: number;
          _renderIndexCount?: number;
          vertexCount?: number;
          indexCount?: number;
        };
        renderVertices += mesh._renderVertexCount ?? mesh.vertexCount ?? 0;
        renderIndices += mesh._renderIndexCount ?? mesh.indexCount ?? 0;
      }

      if (gpu) {
        let validationError: GPUError | null;

        try {
          validationError = await backend.device.popErrorScope();
        } catch (error) {
          throw new Error('Graphics benchmark validation scope failed', { cause: error });
        }

        expect(validationError?.message ?? null).toBeNull();
      } else {
        expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
      }

      const record = {
        schemaVersion: 2,
        ...options,
        instrumentation: graphicsBenchmarkInstrumentation,
        backend: name,
        engineBuild: 'vite-source-production-branches',
        developmentChecks: __DEV__,
        workloadDefinition: workload,
        browser: navigator.userAgent,
        browserArguments: graphicsBrowserArguments(name, options.browserProfile),
        adapter: identity,
        target: {
          kind: 'offscreen-render-texture',
          format: 'rgba8unorm-srgb',
          width: 512,
          height: 512,
          devicePixelRatio: 1,
          multisampleRequest: 1,
        },
        timingBoundary: 'Scene mutation, clear, native render-plan submission and flush; GPU completion waits occur outside CPU timing.',
        gpuTimerCoverage: gpu
          ? 'Sum of timestamped render passes; excludes queue uploads; results may trail the current frame.'
          : 'Elapsed-query GL command stream; results may trail the current frame.',
        backendInitializationMs,
        constructionMs,
        snapshotMs,
        firstFrameMs,
        firstFrameCompilations,
        compilationsAfterWarmup,
        compilationsAfterWindow: compilations.read(),
        compilationCounterNote:
          'Actual shader-stage/module and program/pipeline creation calls after backend initialization. Excludes built-in prewarm. Lightweight wrappers do not retain descriptors or call logs.',
        bufferTrafficAvailability: bufferTraffic.availability(),
        bufferTrafficAfterInitialSnapshot,
        bufferTrafficAfterFirstFrame,
        bufferTrafficAfterWarmup,
        bufferTrafficAfterWindow,
        bufferTrafficDuringWindow: graphicsBufferTrafficDelta(bufferTrafficAfterWindow, bufferTrafficAfterWarmup),
        bufferTrafficNote:
          'Synchronous-returning API buffer calls after backend initialization. Source-write bytes are requested CPU BufferSource payload, not accepted transfers or physical traffic. Storage requests and immediately mapped capacity are separate, using returned GPUBuffer.size/mapState or GL bufferData sizes. Fixed-argument observers add scalar bookkeeping to CPU/GPU modes; disabled during allocation sampling. New counter frame/boundary snapshots follow completion drains outside CPU frame timing.',
        packCacheAvailability: packCache.availability(),
        packCacheAfterInitialSnapshot,
        packCacheAfterFirstFrame,
        packCacheAfterWarmup,
        packCacheAfterWindow,
        packCacheDuringWindow: graphicsPackCacheDelta(packCacheAfterWindow, packCacheAfterWarmup),
        packCacheNote:
          'One-time discovery of an existing renderer cache before scene construction; no new renderer or core API. get() result and entry identity distinguish new returned packs, surviving hits, and null declines. Calls can include renderer retries. Does not classify removals as evictions. Missing old hooks and allocation-mode observations remain null; native-only map lookups add CPU/GPU-mode observer cost.',
        cpuSubmissionMs: options.mode === 'cpu' ? percentiles(samples.map(sample => sample.cpuSubmissionMs)) : null,
        gpuTimingAvailable,
        gpuDurationMs:
          options.mode === 'gpu' ? percentiles(samples.flatMap(sample => (sample.gpuSampleMs === null ? [] : [sample.gpuSampleMs]))) : null,
        firstMeshRenderArrayIdentityChanges: renderArrayIdentityChanges,
        renderArrayIdentityNote:
          'Identity switches of the first representation mesh render-vertex array across warmup and measurement. This is not a regeneration count: analytic updates mutate in place and cached variant switches reuse prior data.',
        geometryWorkAfterInitialSnapshot,
        geometryWorkAfterFirstFrame,
        geometryWorkAfterWarmup,
        geometryWorkAfterWindow,
        geometryWorkDuringWindow: graphicsGeometryWorkDelta(geometryWorkAfterWindow, geometryWorkAfterWarmup),
        geometryWorkNote:
          'Instrumented after initial authored construction: actual native GraphicsMesh variant allocations (adaptive subset has scale > 0), all Geometry.invalidate calls, and analytic update calls that advance Geometry.version. Null means the hook is unavailable on the discovered source child. Wrappers increment counters without per-call logs or objects; their cost is included in CPU timing where applicable.',
        sourceMeshCount,
        initialShapeCount: workload.count,
        finalShapeCount: authoredShapeCount,
        sourceRetainedDuringMeasurement,
        representationMeshCount: root.children.length,
        representationGeometryVertices: renderVertices,
        representationGeometryIndices: renderIndices,
        geometryCountNote: 'Counts the representation mesh data; raster-cache presentation additionally uses its native cached quad.',
        samplingIntervalBytes: options.mode === 'alloc' ? 512 : null,
        sampledWholePageBytesPerFrame: sampled === null ? null : sampled.wholePage / options.frames,
        sampledEngineBytesPerFrame: sampled === null ? null : sampled.engine / options.frames,
        allocationNote:
          'CDP sampled allocations including collected objects; estimates, not exact allocation counts. Engine attribution follows source URLs and native children. Typed-array backing stores are not fully represented.',
        heapBeforeScene,
        heapAfterWarmup,
        heapAfterWindow,
        retainedWindowHeapDeltaBytes:
          heapAfterWindow === null || heapAfterWarmup === null ? null : heapAfterWindow.usedSize - heapAfterWarmup.usedSize,
        samples,
        allocationProfile: profile,
      };

      cleanup();
      const heapAfterDestroy = options.mode === 'alloc' ? await sink.readGraphicsHeapUsage() : null;
      await sink.emitGraphicsRecord({ ...record, heapAfterDestroy });
      expect(samples.every(sample => Number.isFinite(sample.cpuSubmissionMs))).toBe(true);
    } finally {
      cleanup();
    }
  } finally {
    try {
      restorePackCache();
    } finally {
      try {
        restoreBufferTraffic();
      } finally {
        try {
          restoreCompilations();
        } finally {
          if (!backendDestroyed) {
            backend.destroy();
          }
        }
      }
    }
  }
};
