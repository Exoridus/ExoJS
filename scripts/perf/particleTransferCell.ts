/// <reference lib="dom" />
/// <reference types="@webgpu/types" />

import type { Application, Seconds } from '@codexo/exojs';
import type { Extension } from '@codexo/exojs/extensions';
import type { RenderPlanBuilder, WebGl2Backend } from '@codexo/exojs/renderer-sdk';

export interface ParticleTransferCellOptions {
  version: 'baseline' | 'candidate';
  mode: 'cpu' | 'webgl2' | 'webgpu';
  count: number;
  scenario: 'dense' | 'sparse' | 'expiry';
  repetitions: number;
  requireHardware?: boolean;
  expectedAdapter?: string;
}

interface Sample {
  spawnMs: number;
  updateMs: number;
  emitted: number;
  live: number;
  uploadCount?: number;
  uploadBytes?: number;
}

/** Common public surface shared by the baseline and candidate build. */
interface BenchmarkSystem {
  visible: boolean;
  readonly simulationBackend: string;
  readonly aliveCount: number;
  readonly glState: { readonly instanceStride: number } | null;
  emit(): { position: { set(x: number, y: number): void }; velocity: { set(x: number, y: number): void }; lifetime: number } | null;
  update(time: Seconds): void;
  collect(plan: RenderPlanBuilder): void;
  clearParticles(): void;
  destroy(): void;
}

/** Self-contained browser callback, executed against built public module entries. */
export const runParticleTransferCell = async ({
  version,
  mode,
  count,
  scenario,
  repetitions,
  requireHardware,
  expectedAdapter,
}: ParticleTransferCellOptions) => {
  const core = (await import(`/${version}/esm/index.js`)) as typeof import('@codexo/exojs');
  const particles = (await import(`/${version}/esm/particles/index.js`)) as {
    ParticleSystem: new (options: { capacity: number; device?: GPUDevice; simulation?: 'cpu' }) => BenchmarkSystem;
    particlesExtension: Extension;
  };
  const sdk = (await import(`/${version}/esm/renderer-sdk.js`)) as typeof import('@codexo/exojs/renderer-sdk');
  let backend: WebGl2Backend | null = null;
  let device: GPUDevice | null = null;
  let gl: WebGL2RenderingContext | null = null;
  let adapterInfo: Record<string, unknown> | null = null;
  let lost: { reason: string; message: string } | null = null;
  let allocatedBufferBytes = 0;
  let restoreAllocation: (() => void) | undefined;

  if (mode === 'webgpu') {
    const adapter = await globalThis.navigator.gpu?.requestAdapter();

    if (!adapter) {
      throw new Error('No WebGPU adapter.');
    }

    adapterInfo = {
      vendor: adapter.info.vendor,
      architecture: adapter.info.architecture,
      device: adapter.info.device,
      description: adapter.info.description,
      isFallbackAdapter: adapter.info.isFallbackAdapter,
    };
    device = await adapter.requestDevice();
    device.lost.then(info => {
      lost = { reason: info.reason, message: info.message };
    });
    const original = device.createBuffer;

    device.createBuffer = function (descriptor) {
      allocatedBufferBytes += descriptor.size;

      return original.call(this, descriptor);
    };

    restoreAllocation = () => {
      device!.createBuffer = original;
    };
  } else if (mode === 'webgl2') {
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const app = {
      canvas,
      options: {
        canvas: { element: canvas, width: 64, height: 64 },
        clearColor: core.Color.black,
        rendering: {
          debug: false,
          releaseContext: true,
          webglAttributes: { antialias: false },
          spriteRendererBatchSize: 1024,
          particleRendererBatchSize: 1024,
        },
      },
    };
    backend = new sdk.WebGl2Backend(app as unknown as Application);
    await backend.initialize();

    for (const binding of particles.particlesExtension.renderers ?? []) {
      const renderer = binding.create(backend);

      if (renderer) {
        backend.rendererRegistry.bindRenderer(binding.targets, renderer);
      }
    }

    gl = backend.context;
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    adapterInfo = extension
      ? { vendor: gl.getParameter(extension.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) }
      : { renderer: gl.getParameter(gl.RENDERER) };
  }

  const adapterText = JSON.stringify(adapterInfo).toLowerCase();
  const softwareAdapter =
    mode === 'cpu' ? null : adapterInfo?.['isFallbackAdapter'] === true || /swiftshader|llvmpipe|software|lavapipe/.test(adapterText);
  const hardwareIdentity = !softwareAdapter && /nvidia|radeon|amd|intel|apple|adreno|mali|0x10de|0x1002|0x8086/.test(adapterText);

  if (
    mode !== 'cpu' &&
    ((requireHardware && !hardwareIdentity) || (expectedAdapter && !adapterText.includes(expectedAdapter.toLowerCase())))
  ) {
    restoreAllocation?.();
    backend?.destroy();
    device?.destroy();

    throw new Error(`Adapter does not satisfy requested hardware qualification: ${adapterText}`);
  }

  const system = new particles.ParticleSystem({
    capacity: count,
    ...(device ? { device } : {}),
    ...(mode === 'cpu' ? { simulation: 'cpu' } : {}),
  });
  system.visible = false;

  if (backend) {
    system.collect({ backend } as unknown as RenderPlanBuilder);
  }

  const startCompile = performance.now();
  system.update(core.Time.seconds(0));
  const firstUseMs = performance.now() - startCompile;

  if (gl) {
    allocatedBufferBytes = (system.glState?.instanceStride ?? 0) * count * 2;
  }

  if (system.simulationBackend !== mode) {
    throw new Error(`Expected ${mode}; runtime selected ${system.simulationBackend}.`);
  }

  const drain = async () => {
    if (device) {
      await device.queue.onSubmittedWorkDone();
    }

    if (gl) {
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);

      if (!fence) {
        throw new Error('WebGL2 could not create a completion fence.');
      }

      gl.flush();

      while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
        await new Promise(resolveWait => setTimeout(resolveWait, 0));
      }

      gl.deleteSync(fence);

      if (gl.isContextLost()) {
        throw new Error('WebGL2 context lost.');
      }
    }

    if (lost) {
      throw new Error(`WebGPU device lost: ${JSON.stringify(lost)}`);
    }
  };

  const fill = (amount: number, varyingLife: boolean, lifetime = 10): void => {
    for (let i = 0; i < amount; i++) {
      const particle = system.emit();

      if (!particle) {
        throw new Error('Unexpected spawn capacity rejection.');
      }

      particle.position.set(i % 256, Math.floor(i / 256));
      particle.velocity.set(3, -2);
      particle.lifetime = varyingLife ? (i % 4 === 0 ? 0.125 : lifetime) : lifetime;
    }
  };

  const sample = async (instrument: boolean): Promise<Sample> => {
    system.clearParticles();
    let amount = count;
    let delta = 1 / 64;

    if (scenario === 'sparse') {
      fill(count, true);
      system.update(core.Time.seconds(0.125));
      await drain();
      amount = Math.ceil(count / 4);
    } else if (scenario === 'expiry') {
      fill(count, false, 0.25);
      system.update(core.Time.seconds(0.125));
      await drain();
      amount = 0;
      delta = 0.125;
    }

    const counters = { uploadCount: 0, uploadBytes: 0 };
    let restore: (() => void) | undefined;

    if (instrument && device) {
      const queue = device.queue;
      const original = queue.writeBuffer;

      queue.writeBuffer = function (buffer, destinationOffset, data, dataOffset = 0, size) {
        const elementBytes = ArrayBuffer.isView(data) ? ('BYTES_PER_ELEMENT' in data ? Number(data.BYTES_PER_ELEMENT) : 1) : 1;
        counters.uploadCount++;
        counters.uploadBytes += size === undefined ? data.byteLength - dataOffset * elementBytes : size * elementBytes;

        return Reflect.apply(original, this, [buffer, destinationOffset, data, dataOffset, size]);
      };

      restore = () => {
        queue.writeBuffer = original;
      };
    } else if (instrument && gl) {
      const original = gl.bufferSubData;

      const instrumentedBufferSubData = (
        target: number,
        destinationOffset: number,
        data: AllowSharedBufferSource,
        sourceOffset = 0,
        length?: number,
      ): void => {
        const elementBytes = 'BYTES_PER_ELEMENT' in data ? Number(data.BYTES_PER_ELEMENT) : 1;
        counters.uploadCount++;
        counters.uploadBytes += length === undefined ? data.byteLength - sourceOffset * elementBytes : length * elementBytes;

        Reflect.apply(original, gl, [target, destinationOffset, data, sourceOffset, length]);
      };

      gl.bufferSubData = instrumentedBufferSubData;

      restore = () => {
        gl!.bufferSubData = original;
      };
    }

    let spawnMs;
    let updateMs;

    try {
      const startSpawn = performance.now();
      fill(amount, false);
      spawnMs = performance.now() - startSpawn;
      const startUpdate = performance.now();
      system.update(core.Time.seconds(delta));
      updateMs = performance.now() - startUpdate;
    } finally {
      restore?.();
    }

    await drain();

    return { spawnMs, updateMs, emitted: amount, live: system.aliveCount, ...(instrument ? counters : {}) };
  };

  try {
    await sample(false);
    const structural = await sample(true);
    const samples: Sample[] = [];

    for (let repeat = 0; repeat < repetitions; repeat++) {
      samples.push(await sample(false));
    }

    const percentile = (key: 'spawnMs' | 'updateMs', p: number): number => {
      const sorted = samples.map(sample => sample[key]).sort((a, b) => a - b);

      return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
    };

    return {
      version,
      mode,
      count,
      scenario,
      adapterInfo,
      softwareAdapter,
      crossOriginIsolated: globalThis.crossOriginIsolated,
      firstUseMs,
      allocatedBufferBytes,
      bufferAccounting:
        mode === 'webgpu'
          ? 'Native createBuffer allocation sizes for this particle device; textures and driver overhead excluded.'
          : mode === 'webgl2'
            ? 'Two particle transform-feedback buffers from native instanceStride; backend buffers, textures and driver overhead excluded.'
            : 'No GPU simulation buffers.',
      structural,
      samples,
      medianSpawnMs: percentile('spawnMs', 0.5),
      p95SpawnMs: percentile('spawnMs', 0.95),
      medianUpdateMs: percentile('updateMs', 0.5),
      p95UpdateMs: percentile('updateMs', 0.95),
    };
  } finally {
    restoreAllocation?.();
    system.destroy();
    backend?.destroy();
    device?.destroy();
  }
};
