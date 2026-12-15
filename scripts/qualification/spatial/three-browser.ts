/** Optional independent Three.js reference, loaded only by the qualification harness. */
import { fail, frameProfile, observation, settings } from './browser-common.ts';
import type { FrameObservation } from './contracts.ts';

declare const __EXO_SPATIAL_CPU_PROFILE__: boolean;

// A narrow structural interface keeps the benchmark reference out of engine dependencies.
interface ThreeVector {
  set(x: number, y: number, z: number): void;
}
interface ThreeObject {
  position: ThreeVector;
  frustumCulled: boolean;
  renderOrder: number;
}
interface ThreeScene {
  add(object: ThreeObject): void;
}
interface ThreeCamera extends ThreeObject {
  lookAt(x: number, y: number, z: number): void;
}
interface ThreeMatrix {
  makeTranslation(x: number, y: number, z: number): ThreeMatrix;
}
interface ThreeGeometry {
  dispose(): void;
}
interface ThreeMaterial {
  dispose(): void;
}
interface ThreeTexture {
  colorSpace: string;
  generateMipmaps: boolean;
}
interface ThreeTarget {
  texture: ThreeTexture;
  dispose(): void;
}
interface ThreeAttribute {
  array: Float32Array;
  needsUpdate: boolean;
  setUsage(usage: number): void;
  addUpdateRange(start: number, count: number): void;
}
interface ThreeInstances extends ThreeObject {
  instanceMatrix: ThreeAttribute;
  setMatrixAt(index: number, matrix: ThreeMatrix): void;
  dispose(): void;
}
interface ThreeRenderer {
  outputColorSpace: string;
  toneMapping: number;
  autoClear: boolean;
  info: {
    autoReset: boolean;
    reset(): void;
    render: { calls: number; triangles: number };
    memory: { geometries: number; textures: number };
  };
  setSize(width: number, height: number, updateStyle: boolean): void;
  setPixelRatio(ratio: number): void;
  setClearColor(color: number, alpha: number): void;
  getContext(): WebGL2RenderingContext;
  setRenderTarget(target: ThreeTarget | null): void;
  clear(): void;
  render(scene: ThreeScene, camera: ThreeCamera): void;
  dispose(): void;
}
interface ThreeNamespace {
  REVISION: string;
  SRGBColorSpace: string;
  NoToneMapping: number;
  DynamicDrawUsage: number;
  LinearFilter: number;
  WebGLRenderer: new (options: { canvas: HTMLCanvasElement; antialias: boolean; alpha: boolean; powerPreference: string }) => ThreeRenderer;
  WebGLRenderTarget: new (
    width: number,
    height: number,
    options: {
      depthBuffer: boolean;
      stencilBuffer: boolean;
      minFilter: number;
      magFilter: number;
      generateMipmaps: boolean;
      colorSpace: string;
    },
  ) => ThreeTarget;
  Scene: new () => ThreeScene;
  PerspectiveCamera: new (fov: number, aspect: number, near: number, far: number) => ThreeCamera;
  OrthographicCamera: new (left: number, right: number, top: number, bottom: number, near: number, far: number) => ThreeCamera;
  Matrix4: new () => ThreeMatrix;
  BoxGeometry: new (width: number, height: number, depth: number) => ThreeGeometry;
  PlaneGeometry: new (width: number, height: number) => ThreeGeometry;
  MeshBasicMaterial: new (options: {
    color?: number;
    map?: ThreeTexture;
    depthTest?: boolean;
    depthWrite?: boolean;
    toneMapped?: boolean;
  }) => ThreeMaterial;
  Mesh: new (geometry: ThreeGeometry, material: ThreeMaterial) => ThreeObject;
  InstancedMesh: new (geometry: ThreeGeometry, material: ThreeMaterial, count: number) => ThreeInstances;
}
interface TimerExtension {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

const run = async (): Promise<void> => {
  if (__EXO_SPATIAL_CPU_PROFILE__ && frameProfile !== null) {
    observation.metadata['cpuProfileBoundary'] =
      'Measured frames only. Page performance.now() milliseconds; startMs begins the reference frame and observationMs precedes sample/report construction. endMs includes profiling metadata writes. Phase intervals overlap their enclosing frame.';
  }

  const referenceUrl = '/three-reference.js';
  const THREE = (await import(referenceUrl)) as ThreeNamespace;

  if (!['static', 'camera', 'sparse', 'full-dynamic'].includes(settings.scenario) || settings.backend !== 'webgl2') {
    throw new Error('The matched Three.js reference covers WebGL2 static/camera/sparse/full-dynamic workloads only.');
  }

  const startup = performance.now();
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.setSize(settings.width, settings.height, true);
  renderer.setClearColor(0x101827, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.autoClear = true;
  renderer.info.autoReset = false;
  const gl = renderer.getContext();
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  observation.adapter = {
    backend: 'webgl2',
    source: debug === null ? 'unavailable' : 'webgl-debug-renderer-info',
    vendor: debug === null ? '' : String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)),
    renderer: debug === null ? '' : String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)),
    architecture: '',
    device: '',
    fallback: null,
  };
  const timer = settings.gpuTiming ? (gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null) : null;
  const queries: WebGLQuery[] = [];
  let latestGpuMs: number | null = null;
  observation.gpuTimingEnabled = timer !== null;
  // Count actual byte ranges sent by Three's public BufferAttribute update API.
  // No readback or private renderer access is used. GPU memory is left unknown.
  let uploadedBytes = 0;
  const originalData = gl.bufferData.bind(gl);
  const originalSubData = gl.bufferSubData.bind(gl);

  const bytes = (data: unknown, start: unknown, count: unknown): number => {
    if (!ArrayBuffer.isView(data)) {
      return data instanceof ArrayBuffer ? data.byteLength : 0;
    }

    const elementBytes = 'BYTES_PER_ELEMENT' in data ? Number(data.BYTES_PER_ELEMENT) : 1;

    return typeof count === 'number' && count !== 0
      ? count * elementBytes
      : data.byteLength - (typeof start === 'number' ? start : 0) * elementBytes;
  };

  gl.bufferData = new Proxy(originalData, {
    apply(target, receiver, args: unknown[]) {
      uploadedBytes += bytes(args[1], args[3], args[4]);

      return Reflect.apply(target, receiver, args);
    },
  });
  gl.bufferSubData = new Proxy(originalSubData, {
    apply(target, receiver, args: unknown[]) {
      uploadedBytes += bytes(args[2], args[3], args[4]);

      return Reflect.apply(target, receiver, args);
    },
  });
  const created = performance.now();
  const world = new THREE.Scene();
  const columns = Math.ceil(Math.sqrt(settings.count));
  const extent = columns * 1.25;
  const geometry = new THREE.BoxGeometry(0.75, 0.75, 0.75);
  const material = new THREE.MeshBasicMaterial({ color: 0x62c69b });
  const population = new THREE.InstancedMesh(geometry, material, settings.count);
  // Both compared engines disable culling. Every object is in the view; there
  // is no unfair per-object culling tax on only one implementation.
  population.frustumCulled = false;
  population.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const matrix = new THREE.Matrix4();
  const positions = new Float64Array(settings.count * 2);

  for (let index = 0; index < settings.count; index++) {
    const x = ((index % columns) - (columns - 1) / 2) * 1.25;
    const z = (Math.floor(index / columns) - (columns - 1) / 2) * 1.25;
    positions[index * 2] = x;
    positions[index * 2 + 1] = z;
    population.setMatrixAt(index, matrix.makeTranslation(x, 0, z));
  }

  population.instanceMatrix.needsUpdate = true;
  world.add(population);
  const camera = new THREE.PerspectiveCamera(48, settings.width / settings.height, 0.1, Math.max(200, extent * 10));

  const orbit = (yaw: number): void => {
    const pitch = 0.72;
    const distance = extent * 1.4;
    camera.position.set(Math.sin(yaw) * Math.cos(pitch) * distance, Math.sin(pitch) * distance, Math.cos(yaw) * Math.cos(pitch) * distance);
    camera.lookAt(0, 0, 0);
  };

  orbit(0.35);
  const targetOptions = {
    depthBuffer: true,
    stencilBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
    colorSpace: THREE.SRGBColorSpace,
  };
  const worldTarget = new THREE.WebGLRenderTarget(settings.width, settings.height, targetOptions);
  const workingTarget = new THREE.WebGLRenderTarget(settings.width, settings.height, { ...targetOptions, depthBuffer: false });
  const uiCamera = new THREE.OrthographicCamera(0, settings.width, settings.height, 0, 0.1, 10);
  uiCamera.position.set(0, 0, 1);
  const composition = new THREE.Scene();
  const output = new THREE.Scene();
  const screenGeometry = new THREE.PlaneGeometry(settings.width, settings.height);
  const composeMaterial = new THREE.MeshBasicMaterial({ map: worldTarget.texture, depthTest: false, depthWrite: false, toneMapped: false });
  const composeMesh = new THREE.Mesh(screenGeometry, composeMaterial);
  composeMesh.position.set(settings.width / 2, settings.height / 2, 0);
  composeMesh.frustumCulled = false;
  composition.add(composeMesh);
  const hudGeometry = new THREE.PlaneGeometry(72, 4);
  const hudMaterial = new THREE.MeshBasicMaterial({ color: 0xf0dda0, depthTest: false, depthWrite: false, toneMapped: false });
  const hud = new THREE.Mesh(hudGeometry, hudMaterial);
  hud.position.set(48, settings.height - 14, 0);
  hud.renderOrder = 1;
  hud.frustumCulled = false;
  composition.add(hud);
  const outputMaterial = new THREE.MeshBasicMaterial({
    map: workingTarget.texture,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const outputMesh = new THREE.Mesh(screenGeometry, outputMaterial);
  outputMesh.position.set(settings.width / 2, settings.height / 2, 0);
  outputMesh.frustumCulled = false;
  output.add(outputMesh);
  observation.sceneCreationMs = performance.now() - created;
  observation.startupMs = performance.now() - startup;
  observation.metadata = {
    ...observation.metadata,
    engine: 'Three.js',
    version: THREE.REVISION,
    population: settings.count,
    columns,
    extent,
    objectDimensions: [0.75, 0.75, 0.75],
    trianglesPerObject: 12,
    material: 'MeshBasicMaterial unlit opaque',
    representation: 'InstancedMesh',
    updateMode: settings.referenceMode,
    culling: 'disabled in both compared engines',
    viewCount: 1,
    shadows: false,
    mutationPattern: '1% scattered; stride 97, phase stride 131',
    outputBoundary: '3D offscreen SRGB8 + 2D composite and UI in SRGB8 + final sRGB output; no tone mapping',
    deterministicFrameState: true,
    bufferUploadCounter: 'instrumented actual WebGL bufferData/bufferSubData byte ranges (includes all buffers)',
    gpuTimerBoundary: 'Latest asynchronously resolved whole GL command stream; uploads included; samples can repeat',
    gpuMemory: 'not estimated; Three does not report allocation byte counts',
  };
  observation.status = 'running';
  let frame = 0;
  let lastRaf: number | null = null;

  const finish = async (): Promise<void> => {
    const begin = performance.now();
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);

    if (fence === null) {
      throw new Error('Cannot create reference completion fence.');
    }

    gl.flush();

    try {
      while (true) {
        const result = gl.clientWaitSync(fence, 0, 0);

        if (result === gl.ALREADY_SIGNALED || result === gl.CONDITION_SATISFIED) {
          break;
        }

        if (result === gl.WAIT_FAILED || performance.now() - begin > 30_000) {
          throw new Error('Reference completion fence failed or timed out.');
        }

        await new Promise<void>(resolve => setTimeout(resolve, 1));
      }
    } finally {
      gl.deleteSync(fence);
    }

    observation.queueDrainWallMs = performance.now() - begin;
    observation.metadata['lastRenderedTrianglesIncludingComposition'] = renderer.info.render.triangles;
    observation.metadata['resources'] = { ...renderer.info.memory };

    for (const query of queries) {
      gl.deleteQuery(query);
    }

    observation.status = 'complete';
  };

  const render = (rafTime: number): void => {
    try {
      const start = performance.now();
      frame++;

      if (__EXO_SPATIAL_CPU_PROFILE__ && frameProfile !== null && frame > settings.warmup) {
        frameProfile.begin(frame, start);
      }

      uploadedBytes = 0;
      renderer.info.reset();

      if (timer !== null && gl.getParameter(timer.GPU_DISJOINT_EXT) === true) {
        for (const query of queries) {
          gl.deleteQuery(query);
        }

        queries.length = 0;
        latestGpuMs = null;
      }

      if (timer !== null && queries.length > 0 && gl.getQueryParameter(queries[0], gl.QUERY_RESULT_AVAILABLE)) {
        const query = queries.shift();

        if (query !== undefined) {
          latestGpuMs = Number(gl.getQueryParameter(query, gl.QUERY_RESULT)) / 1e6;
          gl.deleteQuery(query);
        }
      }

      const query = timer !== null && queries.length < 8 ? gl.createQuery() : null;

      if (query !== null && timer !== null) {
        gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
      }

      const updateStarted = performance.now();

      if (settings.scenario === 'camera') {
        orbit(0.35 + Math.sin(frame * 0.013) * 0.12);
      }

      if (settings.scenario === 'sparse' || settings.scenario === 'full-dynamic') {
        const count = settings.scenario === 'full-dynamic' ? settings.count : Math.max(1, Math.floor(settings.count * 0.01));

        for (let index = 0; index < count; index++) {
          const slot = settings.scenario === 'full-dynamic' ? index : (frame * 131 + index * 97) % settings.count;
          population.setMatrixAt(
            slot,
            matrix.makeTranslation(positions[slot * 2], Math.sin(frame * 0.041 + slot * 0.03) * 0.25, positions[slot * 2 + 1]),
          );

          if (settings.referenceMode === 'ranges' && settings.scenario === 'sparse') {
            population.instanceMatrix.addUpdateRange(slot * 16, 16);
          }
        }

        population.instanceMatrix.needsUpdate = true;
      }

      const updateMs = performance.now() - updateStarted;
      const drawStarted = performance.now();
      renderer.setRenderTarget(worldTarget);
      renderer.render(world, camera);
      renderer.setRenderTarget(workingTarget);
      renderer.render(composition, uiCamera);
      renderer.setRenderTarget(null);
      renderer.render(output, uiCamera);
      const drawMs = performance.now() - drawStarted;

      if (query !== null && timer !== null) {
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        queries.push(query);
      }

      if (__EXO_SPATIAL_CPU_PROFILE__ && frameProfile !== null && frame > settings.warmup) {
        frameProfile.observe();
      }

      const sample: FrameObservation = {
        frame,
        cpuFrameMs: performance.now() - start,
        sceneUpdateMs: updateMs,
        sceneDrawSubmissionMs: drawMs,
        rawFrameDeltaMs: lastRaf === null ? 0 : rafTime - lastRaf,
        latestAvailableNativeGpuMs: latestGpuMs,
        drawCalls: renderer.info.render.calls,
        bufferUploadBytes: uploadedBytes,
        textureUploadBytes: 0,
        downloadBytes: 0,
        nativeGpuMemoryBytes: null,
        jsHeapUsedBytes: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
        preparationCount: null,
        spatial: null,
      };

      if (__EXO_SPATIAL_CPU_PROFILE__ && frameProfile !== null && frame > settings.warmup) {
        frameProfile.phase('scene-mutation', updateStarted, updateStarted + updateMs);
        frameProfile.phase('scene-draw', drawStarted, drawStarted + drawMs);
        frameProfile.end();
      }

      lastRaf = rafTime;

      if (frame <= Math.min(settings.warmup, 8)) {
        observation.initialFrames.push(sample);
      }

      if (frame > settings.warmup) {
        observation.samples.push(sample);
      }

      if (frame < settings.warmup + settings.frames) {
        requestAnimationFrame(render);
      } else {
        void finish().catch(fail);
      }
    } catch (error) {
      fail(error);
    }
  };

  requestAnimationFrame(render);
};

void run().catch(fail);
