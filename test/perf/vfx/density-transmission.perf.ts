import { Color } from '@codexo/exojs';
import { DensityMedium, LightmapLighting, PointLight } from '@codexo/exojs/lighting/2d';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { type WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { GpuField } from '@codexo/exojs/vfx';
import { expect, test } from 'vitest';
import { server } from 'vitest/browser';

declare module 'vitest/browser' {
  interface BrowserCommands {
    recordDensityBenchmark(value: unknown): Promise<void>;
  }
}

import { createContactHost } from '../../rendering/browser/_lightmapContact';

declare const __EXOJS_DENSITY_BENCHMARK__: {
  readonly backend: 'webgl2' | 'webgpu';
  readonly size: number;
  readonly lights: number;
  readonly frames: number;
  readonly warmup: number;
  readonly samples: readonly number[];
  readonly repeat: number;
};

const waitForCompletion = async (backend: WebGl2Backend | WebGpuBackend): Promise<void> => {
  if (backend.backendType === RenderBackendType.WebGpu) {
    await (backend as WebGpuBackend).device.queue.onSubmittedWorkDone();

    return;
  }

  const gl = (backend as WebGl2Backend).context;
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);

  if (fence === null) {
    throw new Error('Unable to allocate completion fence.');
  }

  gl.flush();
  const deadline = performance.now() + 30000;

  try {
    await new Promise<void>((resolve, reject) => {
      const poll = () => {
        const status = gl.clientWaitSync(fence, 0, 0);

        if (status === gl.WAIT_FAILED) {
          reject(new Error('GPU completion fence failed.'));
        } else if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
          resolve();
        } else if (performance.now() > deadline) {
          reject(new Error('GPU completion fence timed out.'));
        } else {
          setTimeout(poll, 0);
        }
      };

      setTimeout(poll, 0);
    });
  } finally {
    gl.deleteSync(fence);
  }
};

const identity = (backend: WebGl2Backend | WebGpuBackend) => {
  if (backend.backendType === RenderBackendType.WebGpu) {
    const info = (backend as WebGpuBackend).device.adapterInfo;

    return {
      backend: 'webgpu',
      source: 'webgpu-device-adapter-info',
      vendor: info.vendor,
      renderer: info.description,
      architecture: info.architecture,
      device: info.device,
      fallback: info.isFallbackAdapter ?? null,
    };
  }

  const gl = (backend as WebGl2Backend).context;
  const extension = gl.getExtension('WEBGL_debug_renderer_info');

  return {
    backend: 'webgl2',
    source: extension === null ? 'unavailable' : 'webgl-debug-renderer-info',
    vendor: extension === null ? '' : String(gl.getParameter(extension.UNMASKED_VENDOR_WEBGL)),
    renderer: extension === null ? '' : String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)),
    architecture: '',
    device: '',
    fallback: null,
  };
};

test('measures bounded density transport independently of completion observation', async () => {
  const settings = __EXOJS_DENSITY_BENCHMARK__;
  const profiles: unknown[] = [];

  for (const sampleCount of settings.samples) {
    const host = await createContactHost(settings.backend, settings.size);
    const backend = host.context.backend as WebGl2Backend | WebGpuBackend;
    const field = new GpuField({
      width: 64,
      height: 64,
      bounds: { x: settings.size * 0.25, y: 0, width: settings.size * 0.5, height: settings.size },
    });
    const medium = new DensityMedium(field, { extinction: 0.02, samples: sampleCount || 4 });
    const lighting = new LightmapLighting(host.app, {
      ambient: Color.black,
      lightResolution: 1,
      ...(sampleCount === 0 ? {} : { densityMedium: medium }),
    });
    const errors: string[] = [];
    backend.onRenderError.add(error => errors.push(error.message));

    for (let light = 0; light < settings.lights; light++) {
      const phase = (light * Math.PI * 2) / settings.lights;
      lighting.add(
        new PointLight({ color: Color.white, radius: settings.size * 1.5, intensity: 1 / settings.lights, softness: 0 }).setPosition(
          settings.size * (0.5 + Math.cos(phase) * 0.4),
          settings.size * (0.5 + Math.sin(phase) * 0.4),
        ),
      );
    }

    const observations: unknown[] = [];

    try {
      field.prepare(backend);
      backend.setRenderTarget(field.writeTexture);
      backend.clear(Color.white);
      backend.setRenderTarget(null);
      field.swap();
      await host.render(lighting);
      const gpuTimerEnabled = backend.setGpuTimingEnabled(true);
      let previousRaf: number | null = null;

      for (let frame = -settings.warmup; frame < settings.frames; frame++) {
        const raf = await new Promise<number>(resolve => requestAnimationFrame(resolve));
        backend.resetStats();
        const start = performance.now();
        lighting.update();
        backend.clear(Color.black);
        host.app.framePasses.execute(host.context);
        backend.flush();
        const submitted = performance.now();
        await waitForCompletion(backend);
        const completed = performance.now();

        if (frame >= 0) {
          observations.push({
            frame,
            cpuSubmissionMs: submitted - start,
            asyncCompletionWaitMs: completed - submitted,
            rafIntervalMs: previousRaf === null ? null : raf - previousRaf,
            latestAvailableGpuFrameMs: backend.stats.gpuFrameTimeMs,
            drawCalls: backend.stats.drawCalls,
            renderPasses: backend.stats.renderPasses,
            gpuMemoryBytes: backend.stats.gpuMemoryBytes,
          });
        }

        previousRaf = raf;
      }

      profiles.push({ sampleCount, adapter: identity(backend), gpuTimerEnabled, observations, errors });
      expect(errors).toEqual([]);
    } finally {
      lighting.destroy();
      field.destroy();
      host.destroy();
    }
  }

  await server.commands.recordDensityBenchmark({ settings, profiles });
}, 300000);
