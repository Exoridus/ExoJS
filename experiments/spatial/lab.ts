import { Application, BrowserPlatform, Color } from '@codexo/exojs';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import { LabScene } from './LabScene';
import { checkGlRecovery, checkGpuIntentionalLoss, probeBaselineDepthLifetime } from './lifecycleChecks';
import { runPixelChecks } from './pixelChecks';
import type { LabSettings } from './SpatialPopulation';

class ManualPlatform extends BrowserPlatform {
  public override requestFrame(_callback: (timestamp: number) => void): number {
    return 1;
  }
  public override cancelFrame(_handle: number): void {
    /* The lab drives frames explicitly. */
  }
}

const params = new URLSearchParams(location.search);
const backendType = params.get('backend') === 'webgpu' ? 'webgpu' : 'webgl2';
const manual = params.get('manual') === '1';
const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;
const platform = new ManualPlatform(canvas);
const errors: string[] = [];
const app = new Application({
  canvas: { element: canvas, width: 960, height: 600, pixelRatio: 1 },
  backend: { type: backendType },
  platform,
  scenes: { LabScene },
  clearColor: new Color(15, 23, 31),
  rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true } },
});
// Timed pages bootstrap a plain projected fixture without the diagnostic UI.
// Otherwise the initial bridge's font atlas/buffer high-water marks contaminate
// later plain-sprite memory comparisons even after that scene is disposed.
await app.start(LabScene, { data: params.get('benchmark') === '1' ? { mode: 'projected', ui: false, diagnostic: false } : {} });
if (app.backend.backendType !== backendType) throw new Error(`Requested ${backendType}, received fallback ${app.backend.backendType}.`);
app.backend.onRenderError.add(error => errors.push(String(error)));
const scene = app.scenes.currentScene;
if (!(scene instanceof LabScene)) throw new Error('Spatial lab scene did not activate.');
const timing = app.backend.setGpuTimingEnabled(true);
let liveTime = 0;
let paused = false;
let active = true;
let checking = false;
let pendingStep: Promise<void> = Promise.resolve();

const waitGpu = async (): Promise<void> => {
  if (app.backend instanceof WebGpuBackend) await app.backend.device.queue.onSubmittedWorkDone();
  else if (app.backend instanceof WebGl2Backend) app.backend.context.finish();
};

const renderStep = async (time: number): Promise<Record<string, unknown>> => {
  scene.time = time;
  const start = performance.now();
  app.update(performance.now());
  const cpuMs = performance.now() - start;
  const stats = { ...app.backend.stats };
  const waitStart = performance.now();
  await waitGpu();
  const completionWaitMs = performance.now() - waitStart;
  if (errors.length > 0) throw new Error(errors.join('\n'));
  return {
    time,
    cpuMs,
    completionWaitMs,
    prepareMs: scene.prepareMs,
    drawMs: scene.drawMs,
    sortMs: scene.spatial === null ? 0 : scene.population.sortMs,
    transformMs: scene.spatial === null ? 0 : scene.population.transformMs,
    cullMs: scene.spatial === null ? 0 : scene.population.cullMs,
    ...stats,
    spatialDraws: scene.spatial?.spatialDraws ?? 0,
    pipelineChanges: scene.spatial?.pipelineChanges ?? null,
    bindingRequests: scene.spatial?.bindingRequests ?? null,
    uploadCalls: scene.spatial?.uploadCalls ?? null,
    spatialInstanceBytes: scene.spatial === null ? 0 : scene.population.packed.byteLength,
    spatialTargetBytes: scene.spatial === null ? 0 : 960 * 600 * (scene.settings.depth ? 8 : 4),
    population: scene.population.items.length,
    spatialSubmitted: scene.population.submitted,
    spatialCulled: scene.population.culled,
    generation: scene.spatial?.generation ?? 0,
  };
};

const step = (time: number): Promise<Record<string, unknown>> => {
  const next = pendingStep.then(() => renderStep(time));
  pendingStep = next.then(() => undefined);
  return next;
};

const exclusiveCheck = async (run: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> => {
  if (checking) throw new Error('A diagnostic check is already running.');
  checking = true;
  scene.diagnosticsActive = true;
  document.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach(control => {
    control.disabled = true;
  });
  try {
    await pendingStep;
    await waitGpu();
    return await run();
  } finally {
    checking = false;
    scene.diagnosticsActive = false;
    document.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach(control => {
      control.disabled = false;
    });
  }
};

const configure = async (settings: Partial<LabSettings>): Promise<void> => {
  await pendingStep;
  await waitGpu();
  scene.configure(settings);
  renderControls();
};

const metadata = async (): Promise<Record<string, unknown>> => {
  let adapter: Record<string, unknown>;
  if (app.backend instanceof WebGl2Backend) {
    const gl = app.backend.context;
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    adapter = {
      vendor: extension === null ? null : gl.getParameter(extension.UNMASKED_VENDOR_WEBGL),
      renderer: extension === null ? null : gl.getParameter(extension.UNMASKED_RENDERER_WEBGL),
      version: gl.getParameter(gl.VERSION),
    };
  } else {
    const device = (app.backend as WebGpuBackend).device;
    const info = (device as GPUDevice & { adapterInfo?: GPUAdapterInfo }).adapterInfo;
    adapter = {
      vendor: info?.vendor ?? null,
      architecture: info?.architecture ?? null,
      device: info?.device ?? null,
      description: info?.description ?? null,
      source: 'actual ExoJS GPUDevice.adapterInfo',
      features: [...device.features],
    };
  }
  return {
    backend: app.backend.backendType,
    adapter,
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
    resolution: [app.width, app.height],
    devicePixelRatio: app.pixelRatio,
    timing,
    manual,
    errors: [...errors],
    gpuTimingCaveat: 'Asynchronous last resolved frame. GL includes command stream, GPU sums render passes. Not paired to this CPU sample.',
    counterScope:
      'pipelineChanges is spatial logical pipeline/phase changes only; bindingRequests counts spatial group binding requests, including cache hits. Native backend counters retain their existing scope.',
  };
};

const api = {
  ready: true,
  app,
  scene,
  metadata,
  step,
  configure: async (settings: Partial<LabSettings>): Promise<void> => {
    if (checking) throw new Error('Wait for the diagnostic check to finish.');
    await configure(settings);
  },
  setCamera: (values: Partial<Pick<typeof scene.camera, 'yaw' | 'pitch' | 'distance' | 'orthographic' | 'near' | 'far'>>): void => {
    if (checking || ['native-2d', 'available-2d'].includes(scene.settings.mode))
      throw new Error('Camera changes are disabled during diagnostics and frozen 2D reference modes.');
    Object.assign(scene.camera, values);
    scene.camera.update();
  },
  pick: (x: number, y: number) => scene.pick(x, y),
  verify: (): Promise<Record<string, unknown>> =>
    exclusiveCheck(async () => {
      const saved = { ...scene.settings };
      const savedTime = scene.time;
      const savedCamera = {
        yaw: scene.camera.yaw,
        pitch: scene.camera.pitch,
        distance: scene.camera.distance,
        target: [...scene.camera.target] as [number, number, number],
        fov: scene.camera.fov,
        near: scene.camera.near,
        far: scene.camera.far,
        orthographic: scene.camera.orthographic,
      };
      try {
        await configure({ mode: 'hybrid', diagnostic: true, ui: true, depth: true, dynamic: false, orbit: false, orthographic: false });
        Object.assign(scene.camera, {
          yaw: 0.65,
          pitch: 0.55,
          distance: 19,
          target: [0, 0, 0],
          fov: 0.85,
          near: 0.1,
          far: 150,
          orthographic: false,
        });
        scene.camera.update();
        await step(0);
        const depthPixels = await app.backend.readPixels(scene.spatial!.target, 0, 0, 960, 600);
        await configure({ depth: false });
        await step(0);
        const painterPixels = await app.backend.readPixels(scene.spatial!.target, 0, 0, 960, 600);
        let changed = 0;
        for (let i = 0; i < depthPixels.length; i += 4) {
          if (
            Math.abs(depthPixels[i]! - painterPixels[i]!) +
              Math.abs(depthPixels[i + 1]! - painterPixels[i + 1]!) +
              Math.abs(depthPixels[i + 2]! - painterPixels[i + 2]!) >
            10
          )
            changed++;
        }
        const probe = scene.camera.project([0, 0, 0]);
        const ground = scene.pick(probe.x, probe.y).ground;
        const groundError = ground === null ? null : Math.hypot(...ground);
        const oracles = await runPixelChecks(app, scene, step);
        return {
          passed: oracles.passed && changed > 0 && groundError !== null && groundError < 0.001,
          oracles,
          depthVsPainterChangedPixels: changed,
          groundProjectPickError: groundError,
          errors: [...errors],
          claims:
            'A nonzero depth comparison is diagnostic only; independent pixel oracles and math tests establish correctness separately.',
        };
      } finally {
        await configure(saved);
        Object.assign(scene.camera, savedCamera);
        scene.camera.update();
        await step(savedTime);
      }
    }),
  verifyGlRecovery: (): Promise<Record<string, unknown>> => exclusiveCheck(() => checkGlRecovery(app, scene, step)),
  verifyGpuIntentionalLoss: (): Promise<Record<string, unknown>> =>
    exclusiveCheck(async () => {
      active = false;
      return checkGpuIntentionalLoss(app, scene, step);
    }),
  probeBaselineDepthLifetime: (): Promise<Record<string, unknown>> => exclusiveCheck(() => probeBaselineDepthLifetime(app)),
  dispose: async (): Promise<void> => {
    active = false;
    await waitGpu();
    await app.destroy();
    platform.destroy();
  },
};
(window as unknown as { spatialLab: typeof api }).spatialLab = api;

const renderControls = (): void => {
  document
    .querySelectorAll<HTMLButtonElement>('[data-mode]')
    .forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === scene.settings.mode)));
  document.querySelectorAll<HTMLInputElement>('[data-setting]').forEach(input => {
    const value = scene.settings[input.dataset.setting as keyof LabSettings];
    if (input.type === 'checkbox') input.checked = Boolean(value);
    else input.value = String(value);
  });
  const label = document.querySelector('#scene-note');
  if (label !== null)
    label.textContent =
      scene.settings.diagnostic && ['hybrid', 'mixed'].includes(scene.settings.mode)
        ? 'Orange figure above the bridge; blue figure below. Glass planes expose the limits of object sorting.'
        : `${scene.settings.count.toLocaleString()} objects · ${scene.settings.textureCount} texture identities · ${scene.settings.depth ? 'depth test' : 'painter order'}`;
};
document
  .querySelectorAll<HTMLButtonElement>('[data-mode]')
  .forEach(button => button.addEventListener('click', () => void api.configure({ mode: button.dataset.mode as LabSettings['mode'] })));
document.querySelectorAll<HTMLInputElement>('[data-setting]').forEach(input =>
  input.addEventListener('change', () => {
    const value = input.type === 'checkbox' ? input.checked : Number(input.value);
    void api.configure({ [input.dataset.setting!]: value });
  }),
);
document.querySelector<HTMLButtonElement>('#pause')?.addEventListener('click', () => {
  paused = !paused;
  document.querySelector('#pause')!.textContent = paused ? 'Resume' : 'Pause';
});
document
  .querySelector<HTMLButtonElement>('#reset-camera')
  ?.addEventListener('click', () => api.setCamera({ yaw: 0.65, pitch: 0.55, distance: 19 }));
document.querySelector<HTMLButtonElement>('#verify')?.addEventListener('click', async () => {
  document.querySelector('#result')!.textContent = 'Running independent pixel checks...';
  try {
    document.querySelector('#result')!.textContent = JSON.stringify(await api.verify(), null, 2);
  } catch (error) {
    document.querySelector('#result')!.textContent = String(error);
  }
});
document.querySelector<HTMLButtonElement>('#export')?.addEventListener('click', async () => {
  const data = { metadata: await metadata(), settings: scene.settings, sample: await step(liveTime) };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'exojs-spatial-sample.json';
  link.click();
  URL.revokeObjectURL(url);
});
let dragging = false;
let lastX = 0;
let lastY = 0;
let moved = false;
canvas.addEventListener('pointerdown', event => {
  const rect = canvas.getBoundingClientRect();
  const x = ((event.clientX - rect.left) * 960) / rect.width;
  const y = ((event.clientY - rect.top) * 600) / rect.height;
  if (
    checking ||
    ['native-2d', 'available-2d'].includes(scene.settings.mode) ||
    (scene.settings.ui && x >= 20 && x <= 165 && y >= 545 && y <= 581)
  )
    return;
  dragging = true;
  moved = false;
  lastX = event.clientX;
  lastY = event.clientY;
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', event => {
  if (!dragging || checking) return;
  const dx = event.clientX - lastX;
  const dy = event.clientY - lastY;
  moved ||= Math.abs(dx) + Math.abs(dy) > 2;
  scene.camera.yaw -= dx * 0.008;
  scene.camera.pitch = Math.max(-1.35, Math.min(1.35, scene.camera.pitch + dy * 0.008));
  scene.camera.update();
  lastX = event.clientX;
  lastY = event.clientY;
});
canvas.addEventListener('pointerup', event => {
  if (!dragging || checking) return;
  dragging = false;
  if (!moved) {
    const rect = canvas.getBoundingClientRect();
    const picked = scene.pick(((event.clientX - rect.left) * 960) / rect.width, ((event.clientY - rect.top) * 600) / rect.height);
    document.querySelector('#pick')!.textContent =
      picked.ground === null
        ? 'No ground-plane intersection'
        : `Object ${picked.id} · ground ${picked.ground.map(value => value.toFixed(2)).join(', ')}`;
  }
});
canvas.addEventListener(
  'wheel',
  event => {
    event.preventDefault();
    if (checking || ['native-2d', 'available-2d'].includes(scene.settings.mode)) return;
    scene.camera.distance = Math.max(2, Math.min(70, scene.camera.distance * Math.exp(event.deltaY * 0.001)));
    scene.camera.update();
  },
  { passive: false },
);
window.addEventListener('keydown', event => {
  if (event.code === 'Space' && !(event.target instanceof HTMLInputElement)) {
    event.preventDefault();
    document.querySelector<HTMLButtonElement>('#pause')?.click();
  }
});
document.querySelector('#backend-name')!.textContent = backendType.toUpperCase();
document.querySelector<HTMLAnchorElement>('#backend-switch')!.href = `?backend=${backendType === 'webgl2' ? 'webgpu' : 'webgl2'}`;
document.querySelector('#backend-switch')!.textContent = `Switch to ${backendType === 'webgl2' ? 'WebGPU' : 'WebGL2'}`;
renderControls();
if (!manual) {
  let previous = performance.now();
  let frame = 0;
  const loop = async (): Promise<void> => {
    if (!active) return;
    if (checking) {
      previous = performance.now();
      requestAnimationFrame(() => void loop());
      return;
    }
    const now = performance.now();
    if (!paused) liveTime += Math.min(0.1, (now - previous) / 1000);
    previous = now;
    try {
      const sample = await step(liveTime);
      if (frame++ % 15 === 0)
        document.querySelector('#live-stats')!.textContent =
          `${Number(sample.cpuMs).toFixed(2)} ms CPU · ${sample.drawCalls} draws · ${Number(sample.bufferUploadBytes).toLocaleString()} B uploaded`;
    } catch (error) {
      document.querySelector('#result')!.textContent = String(error);
      active = false;
    }
    requestAnimationFrame(() => void loop());
  };
  void loop();
} else await step(0);
