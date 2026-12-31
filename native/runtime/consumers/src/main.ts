import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { type WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { connectDesktop } from '@codexo/exojs-runtime-contracts';

import { type ConsumerScene } from './ConsumerScene.ts';
import { MeasuredBrowserPlatform, recordFeature, runOptions, telemetry } from './telemetry.ts';
import { resolveRenderingRequirement } from './renderingRequirement.ts';

const status = document.querySelector<HTMLElement>('#status')!;
let destroyed = false;
const showError = (error: unknown): void => {
  const message = error instanceof Error ? error.message : String(error);
  telemetry.errors.push(message);
  status.textContent = message;
};
window.addEventListener('error', event => showError(event.error ?? event.message));
window.addEventListener('unhandledrejection', event => showError(event.reason));
window.addEventListener('exo:shutdown-error', event => showError((event as CustomEvent).detail));

const descriptions: Record<string, [string, string]> = {
  minimal: ['Minimal application', 'A local PNG, local font and the normal ExoJS application lifecycle.'],
  advanced2d: ['Advanced 2D', 'Retained artwork, moving sprite batches, native UI, audio and live render textures.'],
  spatial: ['Native spatial', 'Two camera views share one lit world with texture arrays and dynamic instances.'],
  vfx: ['Native VFX', 'Existing particle simulation, render textures and post-processing on the selected backend.'],
  content: ['Production content', 'Split modules, module workers, streaming WASM, audio worklets and binary local I/O.'],
};
const description = descriptions[runOptions.fixture] ?? descriptions.minimal!;
document.querySelector('#fixture-title')!.textContent = description[0];
document.querySelector('#description')!.textContent = description[1];
document.querySelector('#security')!.textContent =
  `${isSecureContext ? 'Secure' : 'Insecure'} / ${crossOriginIsolated ? 'isolated' : 'not isolated'}`;

for (const link of document.querySelectorAll<HTMLAnchorElement>('nav a')) {
  const fixture = new URL(link.href).searchParams.get('fixture');

  if (fixture === runOptions.fixture) {
    link.setAttribute('aria-current', 'page');
  }

  link.search = new URLSearchParams({ fixture: fixture ?? 'minimal', backend: runOptions.backend }).toString();
}

const selector = document.querySelector<HTMLSelectElement>('#backend')!;
selector.value = runOptions.backend;
selector.addEventListener('change', () => {
  const url = new URL(location.href);
  url.searchParams.set('backend', selector.value);
  location.assign(url);
});

const desktop = await connectDesktop();
runOptions.backend = resolveRenderingRequirement(runOptions.backend, desktop?.environment.rendering.configured ?? 'auto');
telemetry.backendRequested = runOptions.backend;
selector.value = runOptions.backend;

for (const link of document.querySelectorAll<HTMLAnchorElement>('nav a')) {
  const url = new URL(link.href);
  url.searchParams.set('backend', runOptions.backend);
  link.href = url.href;
}

telemetry.host = desktop?.environment ?? null;
document.querySelector('#host')!.textContent =
  desktop === null ? 'Browser reference' : `${desktop.environment.host.name} ${desktop.environment.host.browserVersion}`;
const factories: Record<string, () => Promise<typeof ConsumerScene>> = {
  minimal: async () => (await import('./minimal.ts')).MinimalScene,
  advanced2d: async () => (await import('./advanced2d.ts')).Advanced2DScene,
  spatial: async () => (await import('./spatial.ts')).SpatialScene,
  vfx: async () => (await import('./vfx.ts')).VfxScene,
  content: async () => (await import('./minimal.ts')).MinimalScene,
};
const MainScene = await (factories[runOptions.fixture] ?? factories.minimal!)();
const canvas = document.querySelector<HTMLCanvasElement>('#game')!;
canvas.addEventListener('webglcontextlost', () => {
  telemetry.gpuLifecycle.webglLosses = Math.min(1_000_000_000, telemetry.gpuLifecycle.webglLosses + 1);
});
canvas.addEventListener('webglcontextrestored', () => {
  telemetry.gpuLifecycle.webglRestorations = Math.min(1_000_000_000, telemetry.gpuLifecycle.webglRestorations + 1);
});
const platform = new MeasuredBrowserPlatform(canvas);
const app = new Application({
  scenes: { MainScene },
  platform,
  seed: 420,
  backend: { type: runOptions.backend },
  canvas: { element: canvas, width: 960, height: 600, pixelRatio: runOptions.pixelRatio, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x10232d),
});
platform.app = app;
app.onError.add(error => showError(error));
const countInput =
  (name: keyof typeof telemetry.input): (() => void) =>
  () => {
    telemetry.input[name] = Math.min(1_000_000_000, telemetry.input[name] + 1);
  };
app.input.onKeyDown.add(countInput('keyDown'));
app.input.onKeyUp.add(countInput('keyUp'));
app.input.onPointerDown.add(countInput('pointerDown'));
app.input.onPointerUp.add(countInput('pointerUp'));
app.input.onPointerMove.add(countInput('pointerMove'));
app.input.onMouseWheel.add(countInput('wheel'));
app.input.onGamepadConnected.add(countInput('gamepadConnected'));
app.input.onGamepadDisconnected.add(countInput('gamepadDisconnected'));
app.input.onAnyGamepadButtonDown.add(countInput('gamepadButton'));
app.input.onAnyGamepadAxisChange.add(countInput('gamepadAxis'));
await app.start(MainScene);
await platform.initialFrame;
telemetry.startup.applicationStartedMs = performance.now();
telemetry.startup.assetsReadyMs = performance.now();
telemetry.backendObserved = app.backend.backendType;
document.querySelector('#rendering')!.textContent = app.backend.backendType.toUpperCase();
telemetry.gpuTimingAvailable = app.backend.setGpuTimingEnabled(true);

if (app.backend.backendType === 'webgl2') {
  const gl = (app.backend as WebGl2Backend).context;
  const extension = gl.getExtension('WEBGL_debug_renderer_info');
  telemetry.adapter = {
    source: 'actual-engine-webgl-context',
    vendor: extension === null ? null : gl.getParameter(extension.UNMASKED_VENDOR_WEBGL),
    renderer: extension === null ? null : gl.getParameter(extension.UNMASKED_RENDERER_WEBGL),
    version: gl.getParameter(gl.VERSION),
  };
} else if (app.backend.backendType === 'webgpu') {
  const device = (app.backend as WebGpuBackend).device;
  void device.lost.then(info => {
    if (!destroyed) {
      telemetry.gpuLifecycle.webgpuLosses = Math.min(1_000_000_000, telemetry.gpuLifecycle.webgpuLosses + 1);
      showError(new Error(`WebGPU device lost (${info.reason}): ${info.message}`));
    }
  });
  const info = device.adapterInfo;
  telemetry.adapter = {
    source: 'actual-engine-webgpu-device',
    vendor: info?.vendor ?? null,
    architecture: info?.architecture ?? null,
    device: info?.device ?? null,
    description: info?.description ?? null,
    fallback: info?.isFallbackAdapter ?? null,
    features: Array.from(device.features),
    maxTextureDimension2D: device.limits.maxTextureDimension2D,
  };
}

recordFeature('Engine startup', 'pass', `The requested ${runOptions.backend} configuration resolved to ${app.backend.backendType}.`);
let contentModule: typeof import('./content.ts') | undefined;

if (runOptions.fixture === 'content') {
  contentModule = await import('./content.ts');
  await contentModule.runContentChecks(desktop, app.loader);
}

const handle = (id: string, action: () => void | Promise<void>): void => {
  document.querySelector(`#${id}`)!.addEventListener('click', () => {
    void Promise.resolve().then(action).catch(showError);
  });
};
handle('audio', async () => {
  contentModule ??= await import('./content.ts');
  await contentModule.runAudioCheck();
  status.textContent = 'AudioWorklet completed after user activation.';
});
handle('fullscreen', async () => {
  if (desktop?.environment.capabilities.window.fullscreen) {
    await desktop.setFullscreen(true);
  } else {
    await document.documentElement.requestFullscreen();
  }
});
handle('pointer-lock', async () => {
  await canvas.requestPointerLock();
});
handle('reload', () => {
  location.reload();
});
handle('save', async () => {
  if (desktop === null) {
    return;
  }

  const bytes = new TextEncoder().encode(JSON.stringify({ version: 1, score: 42, checkpoint: 'desktop-consumer' }));
  await desktop.writeFile('saves', 'qualification/slot.json', bytes);
  const file = await desktop.openFile('saves', 'qualification/slot.json');

  try {
    const result = await file.read(0n, Number(file.size));

    if (new TextDecoder().decode(result) !== new TextDecoder().decode(bytes)) {
      throw new Error('Native save round trip returned different bytes.');
    }

    recordFeature('Native save round trip', 'pass', 'Bounded raw-byte PUT and ranged GET returned identical bytes.');
    status.textContent = 'Save file written and verified.';
  } finally {
    file.close();
  }
});
document.querySelector<HTMLButtonElement>('#save')!.disabled = desktop?.environment.capabilities.files.saves !== true;

const destroy = async (): Promise<void> => {
  if (destroyed) {
    return;
  }

  destroyed = true;
  await app.destroy();
  platform.destroy();
  telemetry.destroyed = true;
  status.textContent = 'Application destroyed cleanly.';
};
desktop?.onShutdown(destroy);
handle('shutdown', async () => {
  if (desktop?.environment.capabilities.shutdown) {
    await desktop.quit();
  } else {
    await destroy();
  }
});

canvas.addEventListener('pointerdown', event => {
  telemetry.pendingInputTimestamp = event.timeStamp;

  if (telemetry.inputDeliveryMs.length < 1024) {
    telemetry.inputDeliveryMs.push(performance.now() - event.timeStamp);
  }
});
document.addEventListener('pointerlockchange', () =>
  recordFeature(
    'Pointer lock',
    'pass',
    document.pointerLockElement === canvas ? 'Pointer is locked to the game canvas.' : 'Pointer lock was released.',
  ),
);
recordFeature(
  'Gamepad API',
  typeof navigator.getGamepads === 'function' ? 'pass' : 'unsupported',
  'API presence only; physical connection and latency require the hardware checklist.',
);
const media = document.querySelector<HTMLAudioElement>('#media')!;
const reportMedia = (): void =>
  recordFeature('Streamed media metadata', 'pass', `Local WAV media duration ${media.duration.toFixed(2)} seconds.`);
media.addEventListener('loadedmetadata', reportMedia);
media.addEventListener('error', () => recordFeature('Streamed media metadata', 'fail', media.error?.message ?? 'Media load failed.'));

if (media.readyState >= HTMLMediaElement.HAVE_METADATA) {
  reportMedia();
} else if (media.error !== null) {
  recordFeature('Streamed media metadata', 'fail', media.error.message);
}
telemetry.startup.interactiveMs = performance.now();
telemetry.ready = true;
status.textContent = 'Application running. Use the controls to qualify audio, input and native storage.';
let injectedContextLoss: WEBGL_lose_context | null = null;

(globalThis as typeof globalThis & { __EXO_CONSUMER__?: unknown }).__EXO_CONSUMER__ = {
  snapshot: () => ({
    ...(platform.snapshot() as Record<string, unknown>),
    io: contentModule?.ioSamples ?? null,
    backendHealth: {
      deviceLost: app.backend.backendType === 'webgpu' ? (app.backend as WebGpuBackend).deviceLost : false,
      contextLost: app.backend.backendType === 'webgl2' && !destroyed ? (app.backend as WebGl2Backend).contextLost : false,
    },
  }),
  get ready() {
    return telemetry.ready;
  },
  get complete() {
    return telemetry.complete;
  },
  freeze: () => platform.freeze(),
  startMeasurement: () => platform.startMeasurement(),
  injectGpuLoss: (): void => {
    if (destroyed) {
      throw new Error('Cannot inject GPU loss after application teardown.');
    }

    if (app.backend.backendType === 'webgpu') {
      (app.backend as WebGpuBackend).device.destroy();
    } else {
      injectedContextLoss = (app.backend as WebGl2Backend).context.getExtension('WEBGL_lose_context');

      if (injectedContextLoss === null) {
        throw new Error('WEBGL_lose_context is unavailable.');
      }

      injectedContextLoss.loseContext();
    }
  },
  restoreWebGlContext: (): void => {
    if (injectedContextLoss === null || destroyed) {
      throw new Error('No restorable injected WebGL loss is pending.');
    }

    if ((app.backend as WebGl2Backend).contextLost) {
      injectedContextLoss.restoreContext();
    }
  },
  destroy,
};
