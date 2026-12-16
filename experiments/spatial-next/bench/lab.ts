import { Application, RenderBackendType } from '@codexo/exojs';

import { Hd2dSanctuaryScene } from '../scenes/Hd2dSanctuaryScene';
import { HybridForgeScene } from '../scenes/HybridForgeScene';
import { SpatialObservatoryScene } from '../scenes/SpatialObservatoryScene';
import { type CorrectnessSuiteReport, runCorrectnessSuite } from './correctness';
import { type WorkloadResult, runSpatialBenchmarks } from './workloads';

export type LabSceneId = 'hd2d' | 'observatory' | 'hybrid';

interface LabApi {
  probeAdapter(): Promise<{
    webgl2: { renderer: string; vendor: string; timerQuery: boolean; maxTextureImageUnits: number; maxArrayTextureLayers: number } | null;
    webgpu: {
      vendor: string;
      architecture: string;
      device: string;
      description: string;
      isFallbackAdapter: boolean;
      timestampQuery: boolean;
      maxSampledTexturesPerShaderStage: number;
      maxTextureArrayLayers: number;
    } | null;
    userAgent: string;
  }>;
  mountScene(sceneId: LabSceneId, backend: 'webgl2' | 'webgpu'): Promise<void>;
  stepScene(dt: number, steps?: number): Promise<void>;
  setSceneOption(key: string, value: unknown): void;
  pickAt(sx: number, sy: number): number | boolean;
  unmountScene(): Promise<void>;
  runCorrectness(backend: 'webgl2' | 'webgpu'): Promise<CorrectnessSuiteReport>;
  runBenchmarks(
    backend: 'webgl2' | 'webgpu',
    options?: { warmupFrames?: number; measureFrames?: number; filter?: readonly string[] },
  ): Promise<WorkloadResult[]>;
}

let activeApp: Application | null = null;
let activeSceneId: LabSceneId | null = null;

const api: LabApi = {
  async probeAdapter() {
    const tmp = document.createElement('canvas');
    const gl = tmp.getContext('webgl2');
    let webgl2 = null;

    if (gl !== null) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      webgl2 = {
        renderer: String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
        vendor: String(dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)),
        timerQuery: timer !== null,
        maxTextureImageUnits: Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)),
        maxArrayTextureLayers: Number(gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)),
      };
    }

    let webgpu = null;

    if (navigator.gpu !== undefined) {
      const adapter = await navigator.gpu.requestAdapter();

      if (adapter !== null) {
        const info = adapter.info;
        webgpu = {
          vendor: info.vendor ?? '',
          architecture: info.architecture ?? '',
          device: info.device ?? '',
          description: info.description ?? '',
          isFallbackAdapter: Boolean((adapter as unknown as { isFallbackAdapter?: boolean }).isFallbackAdapter),
          timestampQuery: adapter.features.has('timestamp-query'),
          maxSampledTexturesPerShaderStage: adapter.limits.maxSampledTexturesPerShaderStage,
          maxTextureArrayLayers: adapter.limits.maxTextureArrayLayers,
        };
      }
    }

    return { webgl2, webgpu, userAgent: navigator.userAgent };
  },

  async mountScene(sceneId, backendKind) {
    await this.unmountScene();
    const wrap = document.getElementById('stage-wrap')!;
    wrap.innerHTML = '<canvas id="stage" width="960" height="600"></canvas>';
    const canvas = document.getElementById('stage') as HTMLCanvasElement;

    const app = new Application({
      canvas: { element: canvas, width: 960, height: 600 },
      backend: { type: backendKind === 'webgpu' ? RenderBackendType.WebGpu : RenderBackendType.WebGl2 },
      hello: false,
    });

    const SceneCtor = sceneId === 'hd2d' ? Hd2dSanctuaryScene : sceneId === 'observatory' ? SpatialObservatoryScene : HybridForgeScene;
    await app.start(SceneCtor);

    activeApp = app;
    activeSceneId = sceneId;
    await this.stepScene(1 / 60, 2);
  },

  async stepScene(_dt, steps = 1) {
    if (activeApp === null) {
      return;
    }

    const app = activeApp;
    await new Promise<void>(resolveDone => {
      let remaining = Math.max(1, steps);
      const sub = app.onFrame.subscribe(() => {
        remaining--;

        if (remaining <= 0) {
          sub();
          resolveDone();
        }
      });
    });
  },

  setSceneOption(key, value) {
    if (activeApp === null) {
      return;
    }

    const current = activeApp.scenes.currentScene;

    if (activeSceneId === 'hd2d' && current instanceof Hd2dSanctuaryScene) {
      if (key === 'fog') {
        current.sceneState.fogEnabled = Boolean(value);
      } else if (key === 'shadows') {
        current.sceneState.shadowsEnabled = Boolean(value);
      } else if (key === 'time') {
        current.setDeterministicTime(Number(value));
      } else if (key === 'cameraYaw') {
        current.sceneState.autoOrbit = false;
        current.sceneState.cameraYaw = Number(value);
      }
    } else if (activeSceneId === 'observatory' && current instanceof SpatialObservatoryScene) {
      if (key === 'transparencyMode') {
        current.setTransparencyMode(value as 'sorted' | 'wboit');
      } else if (key === 'projection') {
        current.setProjection(value as 'perspective' | 'orthographic');
      } else if (key === 'selectedPickIndex') {
        current.sceneState.selectedPickIndex = Number(value);
      } else if (key === 'time') {
        current.setDeterministicTime(Number(value));
      }
    } else if (activeSceneId === 'hybrid' && current instanceof HybridForgeScene) {
      if (key === 'burst') {
        current.triggerBurstAtScreen(480, 310);
      }
    }
  },

  pickAt(sx, sy) {
    if (activeApp === null) {
      return -1;
    }

    const current = activeApp.scenes.currentScene;

    if (current instanceof SpatialObservatoryScene) {
      return current.pickAtScreen(sx, sy);
    }

    if (current instanceof HybridForgeScene) {
      return current.triggerBurstAtScreen(sx, sy);
    }

    return -1;
  },

  async unmountScene() {
    if (activeApp !== null) {
      const app = activeApp;
      activeApp = null;
      activeSceneId = null;
      await app.destroy();
    }
  },

  async runCorrectness(backendKind) {
    await this.unmountScene();

    return runCorrectnessSuite(backendKind);
  },

  async runBenchmarks(backendKind, options) {
    await this.unmountScene();

    return runSpatialBenchmarks(backendKind, options);
  },
};

(window as unknown as { __SPATIAL_LAB__: LabApi }).__SPATIAL_LAB__ = api;

// Auto-mount if URL query specifies ?scene=hd2d|observatory|hybrid&backend=webgpu|webgl2&live=1
const params = new URLSearchParams(window.location.search);
const sceneParam = params.get('scene') as LabSceneId | null;
const backendParam = (params.get('backend') ?? 'webgpu') as 'webgl2' | 'webgpu';

if (sceneParam !== null) {
  void api.mountScene(sceneParam, backendParam);
}
