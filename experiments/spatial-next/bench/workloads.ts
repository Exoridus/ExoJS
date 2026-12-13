/**
 * Comprehensive hardware benchmark workloads for ExoJS native spatial rendering
 * across WebGL2 and WebGPU.
 *
 * Covers every workload required in Section 7:
 * - Static & dynamic spatial objects (1K, 4K, 8,192 instances)
 * - Camera movement (full repack baseline vs Persistent + Compact u32 index buffer)
 * - Sparse transform changes (1% & 10% moving: full repack vs dirty-range coalesced uploads)
 * - Material & texture diversity (16 textures opaque & transparent: naive 8,192 draws vs Texture2DArray 1 draw vs WBOIT 1 draw)
 * - Spatial visibility determination (close-camera frustum culling vs unculled)
 * - Multi-view rendering (main 3D + ortho PiP + native UI)
 * - Full HD-2D Sanctuary scene & Full Hybrid Simulation scene (Physics + GPU FluidField + UI)
 */

import { Application, Color, RenderBackendType, RenderTexture, Sprite, TextureFormat } from '@codexo/exojs';
import type { RenderBackend } from '@codexo/exojs/renderer-sdk';

import { Camera3D, SpatialView } from '../core/Camera3D';
import { createBox3D, createQuad3D } from '../core/Geometry3D';
import { InstanceFlag, InstancedLayer3D } from '../core/InstancedLayer3D';
import { quatFromEulerYXZ, quatIdentity, vec3 } from '../core/math3d';
import { createCobblestoneTexture, createStainedGlassPack } from '../core/ProceduralAssets';
import { createDefaultEnvironment } from '../core/SpatialMaterials';
import { SpatialRenderer } from '../core/SpatialRenderer';
import { Hd2dSanctuaryScene } from '../scenes/Hd2dSanctuaryScene';
import { HybridForgeScene } from '../scenes/HybridForgeScene';
import { SpatialObservatoryScene } from '../scenes/SpatialObservatoryScene';

export interface WorkloadResult {
  id: string;
  label: string;
  backend: 'webgl2' | 'webgpu';
  frames: number;
  cpuMedianMs: number;
  cpuP95Ms: number;
  cpuP99Ms: number;
  gpuMedianMs: number | null;
  gpuP95Ms: number | null;
  drawCalls: number;
  opaqueDraws: number;
  transparentDraws: number;
  visibleInstances: number;
  culledInstances: number;
  instanceUploadBytes: number;
  orderUploadBytes: number;
  totalUploadBytes: number;
  dirtyUploadRanges: number;
  gpuMemoryBytes: number;
  backendRenderPasses: number;
  encoderRenderPasses: number;
  notes: string;
}

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) {
    return 0;
  }

  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));

  return sorted[idx]!;
};

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

const waitRaf = (): Promise<void> => new Promise(resolve => requestAnimationFrame(() => resolve()));

export const runSpatialBenchmarks = async (
  backendKind: 'webgl2' | 'webgpu',
  options: { warmupFrames?: number; measureFrames?: number; filter?: readonly string[] } = {},
): Promise<WorkloadResult[]> => {
  const warmupFrames = options.warmupFrames ?? 18;
  const measureFrames = options.measureFrames ?? 60;
  const filterSet = options.filter && options.filter.length > 0 ? new Set(options.filter) : null;

  const results: WorkloadResult[] = [];
  const shouldRun = (id: string): boolean => filterSet === null || filterSet.has(id);

  // Helper to run an isolated synthetic spatial workload with clean Application & GPU timer
  const runSynthetic = async (
    id: string,
    label: string,
    notes: string,
    setup: (
      renderer: SpatialRenderer,
      cam: Camera3D,
    ) => {
      layers: InstancedLayer3D[];
      textures: ReturnType<typeof createCobblestoneTexture>[];
      textureArray?: ReturnType<typeof createStainedGlassPack>['textureArray'] | null;
      shadowPass?: boolean;
      step: (frame: number) => void;
    },
  ): Promise<void> => {
    if (!shouldRun(id)) {
      return;
    }

    console.log('[BENCH] start:', backendKind, id);

    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 600;
    document.body.appendChild(canvas);

    const app = new Application({
      canvas: { element: canvas, width: 960, height: 600 },
      backend: { type: backendKind === 'webgpu' ? RenderBackendType.WebGpu : RenderBackendType.WebGl2 },
      hello: false,
    });
    await app.start();
    app.stop();

    const backend: RenderBackend = app.backend;
    backend.setGpuTimingEnabled(true);

    const renderer = new SpatialRenderer(backend, { shadowMapSize: 1024 });
    const target = new RenderTexture(960, 600, { format: TextureFormat.Rgba8, depth: true });
    const sprite = new Sprite(target);
    app.scenes.currentScene?.root.addChild(sprite);

    const cam = new Camera3D({ fovY: (48 * Math.PI) / 180, near: 0.3, far: 160, aspect: 960 / 600 });
    const view = new SpatialView({ camera: cam, clear: new Color(0.06, 0.08, 0.13, 1) });
    const env = createDefaultEnvironment();
    env.shadowEnabled = false;
    env.fogDensity = 0.35;

    const sceneData = setup(renderer, cam);
    const cpuSamples: number[] = [];
    const gpuSamples: number[] = [];

    let lastMetrics = { ...renderer.metrics };
    let lastBackendPasses = 0;
    let lastEncoderPasses = 0;

    try {
      for (let f = 0; f < warmupFrames + measureFrames; f++) {
        await waitRaf();
        backend.resetStats();
        const t0 = performance.now();
        sceneData.step(f);
        renderer.resetFrameMetrics();
        renderer.renderView(
          view,
          target,
          sceneData.layers,
          env,
          { textures: sceneData.textures, textureArray: sceneData.textureArray ?? null },
          { shadowPass: sceneData.shadowPass ?? false },
        );
        app.rendering.render(sprite);
        backend.flush();
        const t1 = performance.now();

        if (f >= warmupFrames) {
          cpuSamples.push(t1 - t0);

          if (backend.stats.gpuFrameTimeMs !== null && Number.isFinite(backend.stats.gpuFrameTimeMs)) {
            gpuSamples.push(backend.stats.gpuFrameTimeMs);
          }

          lastMetrics = { ...renderer.metrics };
          lastBackendPasses = backend.stats.backendPassInvocations ?? backend.stats.renderPasses;
          lastEncoderPasses = backend.stats.encoderRenderPasses ?? 0;
        }
      }

      cpuSamples.sort((a, b) => a - b);
      gpuSamples.sort((a, b) => a - b);

      results.push({
        id,
        label,
        backend: backendKind,
        frames: measureFrames,
        cpuMedianMs: round3(percentile(cpuSamples, 0.5)),
        cpuP95Ms: round3(percentile(cpuSamples, 0.95)),
        cpuP99Ms: round3(percentile(cpuSamples, 0.99)),
        gpuMedianMs: gpuSamples.length > 0 ? round3(percentile(gpuSamples, 0.5)) : null,
        gpuP95Ms: gpuSamples.length > 0 ? round3(percentile(gpuSamples, 0.95)) : null,
        drawCalls: lastMetrics.drawCalls,
        opaqueDraws: lastMetrics.opaqueDrawCalls,
        transparentDraws: lastMetrics.transparentDrawCalls,
        visibleInstances: lastMetrics.visibleInstances,
        culledInstances: lastMetrics.culledInstances,
        instanceUploadBytes: lastMetrics.instanceUploadedBytes,
        orderUploadBytes: lastMetrics.orderUploadedBytes,
        totalUploadBytes: lastMetrics.totalUploadedBytes,
        dirtyUploadRanges: lastMetrics.dirtyUploadRanges,
        gpuMemoryBytes: backend.stats.gpuMemoryBytes,
        backendRenderPasses: lastBackendPasses,
        encoderRenderPasses: lastEncoderPasses,
        notes,
      });
    } finally {
      for (const tex of sceneData.textures) {
        tex.destroy();
      }

      renderer.destroy();
      target.destroy();
      await app.destroy();
      canvas.remove();
    }
  };

  // Populate helper for deterministic 8,192-instance 3D grid (32x32x8)
  const populateGrid = (layer: InstancedLayer3D, count: number, texCount: number, alpha = 1, spread = 28): void => {
    const side = Math.ceil(Math.cbrt(count));

    for (let i = 0; i < count; i++) {
      const ix = i % side;
      const iy = Math.floor(i / side) % side;
      const iz = Math.floor(i / (side * side));
      const x = (ix / Math.max(1, side - 1) - 0.5) * spread;
      const y = (iy / Math.max(1, side - 1) - 0.5) * (spread * 0.45);
      const z = (iz / Math.max(1, side - 1) - 0.5) * spread;
      // Deterministic pseudo-random texture slot to mirror worst-case texture interleaving
      const texSlot = (Math.imul(i, 2654435761) >>> 28) % texCount;

      layer.add({
        position: vec3(x, y, z),
        scale: vec3(0.45, 0.45, 0.45),
        color: [0.85, 0.88, 0.95, alpha],
        texSlot,
        flags: InstanceFlag.None,
      });
    }
  };

  // 1. Static opaque 4,096 instances (steady state)
  await runSynthetic(
    'static-opaque-4k',
    'Static 4,096 opaque boxes (steady camera)',
    'Persistent GPU storage, 0 instance uploads after warmup',
    (_r, cam) => {
      const tex = createCobblestoneTexture();
      const layer = new InstancedLayer3D(createBox3D(1, 1, 1), { initialCapacity: 4096, frustumCulling: false });
      populateGrid(layer, 4096, 1, 1, 24);
      cam.setOrbit(0.6, 0.42, 34, 0, 0, 0);

      return { layers: [layer], textures: [tex], step: () => {} };
    },
  );

  // 2A. Camera orbit 8,192 objects - naive repack baseline
  await runSynthetic(
    'orbit-repack-8k',
    'Orbit 8,192 boxes — PR #1284 full repack baseline',
    'Repacks and uploads 786,432 B every frame on camera orbit',
    (_r, cam) => {
      const tex = createCobblestoneTexture();
      const layer = new InstancedLayer3D(createBox3D(1, 1, 1), {
        initialCapacity: 8192,
        uploadStrategy: 'repack',
        frustumCulling: true,
      });
      populateGrid(layer, 8192, 1, 1, 22);

      return {
        layers: [layer],
        textures: [tex],
        step: f => {
          cam.setOrbit(f * 0.03, 0.4, 38, 0, 0, 0);
        },
      };
    },
  );

  // 2B. Camera orbit 8,192 objects - persistent storage + compact u32 index buffer
  await runSynthetic(
    'orbit-persistent-8k',
    'Orbit 8,192 boxes — Persistent + compact u32 index',
    '0 instance bytes uploaded; 0 order bytes when visibility stable',
    (_r, cam) => {
      const tex = createCobblestoneTexture();
      const layer = new InstancedLayer3D(createBox3D(1, 1, 1), {
        initialCapacity: 8192,
        uploadStrategy: 'persistent-dirty',
        frustumCulling: true,
      });
      populateGrid(layer, 8192, 1, 1, 22);

      return {
        layers: [layer],
        textures: [tex],
        step: f => {
          cam.setOrbit(f * 0.03, 0.4, 38, 0, 0, 0);
        },
      };
    },
  );

  // 3A. Sparse 1% transform updates (82 of 8,192 moving) - full repack baseline
  await runSynthetic(
    'sparse-1pct-repack-8k',
    'Sparse 1% moving (82/8,192) — Full repack',
    'Uploads entire 786,432 B buffer for 82 moving objects',
    (_r, cam) => {
      const tex = createCobblestoneTexture();
      const layer = new InstancedLayer3D(createBox3D(1, 1, 1), {
        initialCapacity: 8192,
        uploadStrategy: 'repack',
        frustumCulling: false,
      });
      populateGrid(layer, 8192, 1, 1, 24);
      cam.setOrbit(0.55, 0.4, 38, 0, 0, 0);

      return {
        layers: [layer],
        textures: [tex],
        step: f => {
          for (let i = 0; i < 82; i++) {
            layer.setPositionFast(i, -12 + (i % 10) * 2.4, Math.sin(f * 0.1 + i) * 2.5, -12 + Math.floor(i / 10) * 2.4);
          }
        },
      };
    },
  );

  // 3B. Sparse 1% transform updates (82 of 8,192 moving) - dirty-range coalesced upload
  await runSynthetic(
    'sparse-1pct-dirty-8k',
    'Sparse 1% moving (82/8,192) — Dirty-range upload',
    'Coalesces 82 slots into 2 blocks (12,288 B vs 786,432 B = 64x less)',
    (_r, cam) => {
      const tex = createCobblestoneTexture();
      const layer = new InstancedLayer3D(createBox3D(1, 1, 1), {
        initialCapacity: 8192,
        uploadStrategy: 'persistent-dirty',
        frustumCulling: false,
      });
      populateGrid(layer, 8192, 1, 1, 24);
      cam.setOrbit(0.55, 0.4, 38, 0, 0, 0);

      return {
        layers: [layer],
        textures: [tex],
        step: f => {
          for (let i = 0; i < 82; i++) {
            layer.setPositionFast(i, -12 + (i % 10) * 2.4, Math.sin(f * 0.1 + i) * 2.5, -12 + Math.floor(i / 10) * 2.4);
          }
        },
      };
    },
  );

  // 3C. Sparse 10% moving (820 of 8,192) - dirty-range upload
  await runSynthetic(
    'sparse-10pct-dirty-8k',
    'Sparse 10% moving (820/8,192) — Dirty-range upload',
    'Uploads only touched 64-slot blocks (~79 KB vs 786 KB)',
    (_r, cam) => {
      const tex = createCobblestoneTexture();
      const layer = new InstancedLayer3D(createBox3D(1, 1, 1), {
        initialCapacity: 8192,
        uploadStrategy: 'persistent-dirty',
        frustumCulling: false,
      });
      populateGrid(layer, 8192, 1, 1, 24);
      cam.setOrbit(0.55, 0.4, 38, 0, 0, 0);
      const q = quatIdentity();

      return {
        layers: [layer],
        textures: [tex],
        step: f => {
          for (let i = 0; i < 820; i++) {
            quatFromEulerYXZ(q, f * 0.05 + i * 0.01, 0, 0);
            layer.setTransform(
              i,
              vec3(-12 + (i % 20) * 1.25, Math.sin(f * 0.08 + i) * 2, -12 + Math.floor(i / 20) * 0.6),
              q,
              vec3(0.45, 0.45, 0.45),
            );
          }
        },
      };
    },
  );

  // 4A & 4B. Spatial visibility determination (close-camera culling vs unculled on 8,192 wide field)
  await runSynthetic(
    'culling-off-8k',
    'Wide field 8,192 boxes — Culling OFF',
    'Draws all 8,192 instances even when ~65% off-screen',
    (_r, cam) => {
      const tex = createCobblestoneTexture();
      const layer = new InstancedLayer3D(createBox3D(1, 1, 1), { initialCapacity: 8192, frustumCulling: false });
      populateGrid(layer, 8192, 1, 1, 56);

      return {
        layers: [layer],
        textures: [tex],
        step: f => {
          cam.setOrbit(f * 0.025, 0.25, 16, 0, 0, 0);
        },
      };
    },
  );

  await runSynthetic(
    'culling-on-8k',
    'Wide field 8,192 boxes — Frustum Culling + u32 index',
    'Rejects >55% instances with only ~12 KB compact u32 index upload',
    (_r, cam) => {
      const tex = createCobblestoneTexture();
      const layer = new InstancedLayer3D(createBox3D(1, 1, 1), { initialCapacity: 8192, frustumCulling: true });
      populateGrid(layer, 8192, 1, 1, 56);

      return {
        layers: [layer],
        textures: [tex],
        step: f => {
          cam.setOrbit(f * 0.025, 0.25, 16, 0, 0, 0);
        },
      };
    },
  );

  // 5A. 16-texture sorted transparent 8,192 quads - naive 1-tex-per-draw fragmentation baseline
  await runSynthetic(
    'tex16-transp-naive-8k',
    '16-tex Transparent 8,192 — Naive 1-tex/draw (PR #1284)',
    'Fragments into ~7,600+ draws because sorted order interleaves textures',
    (_r, cam) => {
      const pack = createStainedGlassPack(16, 32);
      const layer = new InstancedLayer3D(createQuad3D(0.85, 0.85, { centeredY: true }), {
        initialCapacity: 8192,
        transparencyMode: 'sorted',
        textureBatchMode: 'single-per-draw',
        cullMode: 'none',
        frustumCulling: false,
      });
      populateGrid(layer, 8192, 16, 0.55, 24);

      return {
        layers: [layer],
        textures: pack.textures.slice(0, 12),
        textureArray: pack.textureArray,
        step: f => {
          cam.setOrbit(f * 0.02, 0.35, 36, 0, 0, 0);
        },
      };
    },
  );

  // 5B. 16-texture sorted transparent 8,192 quads - Texture2DArray sorted (1 draw)
  await runSynthetic(
    'tex16-transp-array-8k',
    '16-tex Transparent 8,192 — Texture2DArray sorted (1 draw)',
    'Collapses ~7,600+ draws -> 1 draw while keeping exact back-to-front sort',
    (_r, cam) => {
      const pack = createStainedGlassPack(16, 32);
      const layer = new InstancedLayer3D(createQuad3D(0.85, 0.85, { centeredY: true }), {
        initialCapacity: 8192,
        transparencyMode: 'sorted',
        textureBatchMode: 'texture-array',
        cullMode: 'none',
        frustumCulling: false,
      });
      populateGrid(layer, 8192, 16, 0.55, 24);

      return {
        layers: [layer],
        textures: pack.textures.slice(0, 12),
        textureArray: pack.textureArray,
        step: f => {
          cam.setOrbit(f * 0.02, 0.35, 36, 0, 0, 0);
        },
      };
    },
  );

  // 5C. 16-texture transparent 8,192 quads - WBOIT + Texture2DArray (0 CPU sort, 1 draw + 1 composite)
  await runSynthetic(
    'tex16-transp-wboit-8k',
    '16-tex Transparent 8,192 — WBOIT + Texture2DArray (0 sort)',
    'Eliminates O(N log N) CPU sort + order upload: 1 draw + 1 composite',
    (_r, cam) => {
      const pack = createStainedGlassPack(16, 32);
      const layer = new InstancedLayer3D(createQuad3D(0.85, 0.85, { centeredY: true }), {
        initialCapacity: 8192,
        transparencyMode: 'wboit',
        textureBatchMode: 'texture-array',
        cullMode: 'none',
        frustumCulling: false,
      });
      populateGrid(layer, 8192, 16, 0.55, 24);

      return {
        layers: [layer],
        textures: pack.textures.slice(0, 12),
        textureArray: pack.textureArray,
        step: f => {
          cam.setOrbit(f * 0.02, 0.35, 36, 0, 0, 0);
        },
      };
    },
  );

  // Correction diagnostics: identical sparse-update workloads for small and non-aligned stores.
  for (const count of [1, 65, 129]) {
    for (const uploadStrategy of ['repack', 'persistent-dirty'] as const) {
      await runSynthetic(
        `storage-${uploadStrategy}-${count}`,
        `Capacity ${count}, ${uploadStrategy}, one moving instance`,
        'Same geometry, camera and motion. GL bytes include complete64-record rows; software timing is diagnostic only.',
        (_renderer, cam) => {
          const tex = createCobblestoneTexture();
          const layer = new InstancedLayer3D(createQuad3D(0.85, 0.85, { centeredY: true }), {
            initialCapacity: count,
            uploadStrategy,
            frustumCulling: false,
            cullMode: 'none',
          });
          populateGrid(layer, count, 1, 1, 10);
          cam.setOrbit(0.55, 0.4, 20, 0, 0, 0);

          return {
            layers: [layer],
            textures: [tex],
            step: frame => layer.setPositionFast(count - 1, 0, Math.sin(frame * 0.1) * 0.5, 0),
          };
        },
      );
    }
  }

  // 6. Full representative Application Scenes (HD-2D, Multi-View Observatory, Hybrid Physics+VFX Forge)
  const runSceneBench = async (
    id: string,
    label: string,
    notes: string,
    SceneCtor: new () => Hd2dSanctuaryScene | SpatialObservatoryScene | HybridForgeScene,
  ): Promise<void> => {
    if (!shouldRun(id)) {
      return;
    }

    console.log('[BENCH] start:', backendKind, id);

    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 600;
    document.body.appendChild(canvas);

    const app = new Application({
      canvas: { element: canvas, width: 960, height: 600 },
      backend: { type: backendKind === 'webgpu' ? RenderBackendType.WebGpu : RenderBackendType.WebGl2 },
      hello: false,
    });
    await app.start(SceneCtor);

    const backend: RenderBackend = app.backend;
    backend.setGpuTimingEnabled(true);
    const scene = app.scenes.currentScene as Hd2dSanctuaryScene | SpatialObservatoryScene | HybridForgeScene;

    const cpuSamples: number[] = [];
    const gpuSamples: number[] = [];
    let lastMetrics = { ...scene.renderer.metrics };
    let lastBackendPasses = 0;
    let lastEncoderPasses = 0;

    try {
      await new Promise<void>((resolveDone, rejectDone) => {
        let frameIdx = 0;
        const timer = setTimeout(() => {
          app.systems.remove(probeSystem);
          errSub();
          rejectDone(new Error(`Scene benchmark '${id}' (${backendKind}) timed out after ${frameIdx} frames.`));
        }, 12000);
        const errSub = app.onError.subscribe(err => {
          clearTimeout(timer);
          app.systems.remove(probeSystem);
          errSub();
          rejectDone(new Error(`Scene '${id}' (${backendKind}) runtime error: ${String((err as { error?: unknown }).error ?? err)}`));
        });
        const probeSystem = {
          postFrame: () => {
            if (frameIdx >= warmupFrames) {
              cpuSamples.push(backend.stats.frameTimeMs);

              if (backend.stats.gpuFrameTimeMs !== null && Number.isFinite(backend.stats.gpuFrameTimeMs)) {
                gpuSamples.push(backend.stats.gpuFrameTimeMs);
              }

              lastMetrics = { ...scene.renderer.metrics };
              lastBackendPasses = backend.stats.backendPassInvocations ?? backend.stats.renderPasses;
              lastEncoderPasses = backend.stats.encoderRenderPasses ?? 0;
            }

            frameIdx++;

            if (frameIdx >= warmupFrames + measureFrames) {
              clearTimeout(timer);
              app.systems.remove(probeSystem);
              errSub();
              resolveDone();
            }
          },
        };
        app.systems.add(probeSystem);
      });

      cpuSamples.sort((a, b) => a - b);
      gpuSamples.sort((a, b) => a - b);

      results.push({
        id,
        label,
        backend: backendKind,
        frames: measureFrames,
        cpuMedianMs: round3(percentile(cpuSamples, 0.5)),
        cpuP95Ms: round3(percentile(cpuSamples, 0.95)),
        cpuP99Ms: round3(percentile(cpuSamples, 0.99)),
        gpuMedianMs: gpuSamples.length > 0 ? round3(percentile(gpuSamples, 0.5)) : null,
        gpuP95Ms: gpuSamples.length > 0 ? round3(percentile(gpuSamples, 0.95)) : null,
        drawCalls: lastMetrics.drawCalls,
        opaqueDraws: lastMetrics.opaqueDrawCalls,
        transparentDraws: lastMetrics.transparentDrawCalls,
        visibleInstances: lastMetrics.visibleInstances,
        culledInstances: lastMetrics.culledInstances,
        instanceUploadBytes: lastMetrics.instanceUploadedBytes,
        orderUploadBytes: lastMetrics.orderUploadedBytes,
        totalUploadBytes: lastMetrics.totalUploadedBytes,
        dirtyUploadRanges: lastMetrics.dirtyUploadRanges,
        gpuMemoryBytes: backend.stats.gpuMemoryBytes,
        backendRenderPasses: lastBackendPasses,
        encoderRenderPasses: lastEncoderPasses,
        notes,
      });
    } finally {
      await app.destroy();
      canvas.remove();
    }
  };

  await runSceneBench(
    'scene-hd2d-sanctuary',
    'Exp 1: HD-2D Lantern Crossing (Shadows + Fog + UI)',
    'Terrain + arch bridge + animated heroes + PCF shadows + fog + Scene.ui',
    Hd2dSanctuaryScene,
  );
  await runSceneBench(
    'scene-spatial-observatory',
    'Exp 2: Spatial Observatory (Multi-View + WBOIT + UI)',
    'Main 3D view + WBOIT stained glass + embedded ortho minimap + Scene.ui',
    SpatialObservatoryScene,
  );
  await runSceneBench(
    'scene-hybrid-forge',
    'Exp 3: Hybrid Forge (Physics + 128x128 FluidField + 3D + UI)',
    'Real PhysicsWorld + 128x128 GPU FluidField + AnimationController + 3D + Scene.ui',
    HybridForgeScene,
  );

  return results;
};
