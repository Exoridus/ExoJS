import { Color, RenderTexture, type Application } from '@codexo/exojs';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import type { LabScene } from './LabScene';

type Step = (time: number) => Promise<Record<string, unknown>>;

/** Run in a disposable page: this intentionally reproduces a baseline leak. */
export const probeBaselineDepthLifetime = async (app: Application): Promise<Record<string, unknown>> => {
  if (!(app.backend instanceof WebGpuBackend)) return { supported: false, reason: 'WebGPU baseline probe only.' };
  const backend = app.backend;
  const coordinator = backend.passCoordinator as typeof backend.passCoordinator & { beginDepthWrites(): void; endDepthWrites(): void };
  const previousTarget = backend.renderTarget;
  const previousView = backend.view;
  const cycles: Array<{ before: number; after: number; leakedBytes: number }> = [];
  for (let cycle = 0; cycle < 4; cycle++) {
    const before = backend.stats.gpuMemoryBytes;
    const target = new RenderTexture(32, 32, { depth: true });
    backend.setRenderTarget(target).setView(target.view);
    backend.clear(Color.transparentBlack);
    coordinator.beginDepthWrites();
    coordinator.acquirePass();
    coordinator.endDepthWrites();
    backend.setRenderTarget(previousTarget).setView(previousView);
    await backend.device.queue.onSubmittedWorkDone();
    target.destroy();
    const after = backend.stats.gpuMemoryBytes;
    cycles.push({ before, after, leakedBytes: after - before });
  }
  return {
    supported: true,
    passed: cycles.every(cycle => cycle.leakedBytes === 0),
    cycles,
    expectedLeakedBytes: 0,
    depthAttachmentBytes: 32 * 32 * 4,
    baseline: 'cedc958828a39bbb8fcebd88dfae169e0a5e6907',
    explanation:
      'Stock backend pass coordination, no spatial geometry/shader. Unbinding removes the only depth/stencil target destruction listener. Closing this page destroys the backend and releases the retained allocations.',
  };
};

/** Actual WEBGL_lose_context cycle; no synthetic event or mocked GPU state. */
export const checkGlRecovery = async (app: Application, scene: LabScene, step: Step): Promise<Record<string, unknown>> => {
  if (!(app.backend instanceof WebGl2Backend))
    return { supported: false, reason: 'Real recoverable loss is exposed by WEBGL_lose_context only.' };
  const backend = app.backend;
  const extension = backend.context.getExtension('WEBGL_lose_context');
  if (extension === null) return { supported: false, reason: 'WEBGL_lose_context unavailable.' };
  if (scene.spatial === null) throw new Error('Choose a spatial mode before checking recovery.');
  await step(scene.time);
  const before = await backend.readPixels(scene.spatial.target, 0, 0, app.width, app.height);
  const generation = scene.spatial.generation;
  const bytesBefore = backend.stats.gpuMemoryBytes;
  let lost = 0;
  const unlistenLost = backend.onContextLost.subscribe(() => {
    lost++;
  });
  let unlistenRestored = (): void => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      unlistenRestored = backend.onContextRestored.subscribe(resolve);
      timer = setTimeout(() => reject(new Error('WebGL context restoration exceeded 10 seconds.')), 10_000);
      extension.loseContext();
    });
    await step(scene.time);
    const after = await backend.readPixels(scene.spatial.target, 0, 0, app.width, app.height);
    let differingChannels = 0;
    let maxDifference = 0;
    for (let i = 0; i < before.length; i++) {
      const difference = Math.abs(before[i]! - after[i]!);
      maxDifference = Math.max(maxDifference, difference);
      if (difference > 3) differingChannels++;
    }
    return {
      supported: true,
      passed: lost === 1 && scene.spatial.generation === generation + 1 && differingChannels === 0,
      lostEvents: lost,
      generations: [generation, scene.spatial.generation],
      differingChannels,
      maxDifference,
      gpuMemoryBytes: [bytesBefore, backend.stats.gpuMemoryBytes],
      scope:
        'Restores the same authored scene, owned GPU buffers and managed target/textures; compares every spatial-target channel. Shader cache/timer warmup can change accounting.',
    };
  } finally {
    clearTimeout(timer);
    unlistenLost();
    unlistenRestored();
  }
};

/** Terminal check. Reload afterwards; deliberate destruction must not auto-recover. */
export const checkGpuIntentionalLoss = async (app: Application, scene: LabScene, step: Step): Promise<Record<string, unknown>> => {
  if (!(app.backend instanceof WebGpuBackend)) return { supported: false, reason: 'WebGPU device destruction probe only.' };
  await step(scene.time);
  const backend = app.backend;
  const device = backend.device;
  const generation = scene.spatial?.generation ?? 0;
  let restored = 0;
  const unlisten = backend.onDeviceRestored.subscribe(() => {
    restored++;
  });
  const bytesBefore = backend.stats.gpuMemoryBytes;
  try {
    device.destroy();
    const info = await device.lost;
    // Let the backend's previously registered loss handler finish dispatching.
    await Promise.resolve();
    return {
      supported: true,
      passed: info.reason === 'destroyed' && restored === 0 && scene.spatial?.generation === generation + 1,
      reason: info.reason,
      restoredEvents: restored,
      generations: [generation, scene.spatial?.generation],
      gpuMemoryBytes: [bytesBefore, backend.stats.gpuMemoryBytes],
      limitation:
        'Intentional destruction is terminal by native backend contract. Recovery from an unknown driver/device loss is not qualified by this check.',
    };
  } finally {
    unlisten();
  }
};
