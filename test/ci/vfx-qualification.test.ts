// @vitest-environment node
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { buildSync } from 'esbuild';
import { describe, expect, test } from 'vitest';

import { runVfxPerformance } from '../../scripts/qualification/vfx-performance.ts';
import type { VfxBrowserObservation, VfxObserverOptions } from '../../scripts/qualification/vfx-performance-browser.ts';
import {
  type AdapterIdentity,
  getVfxLaunchArgs,
  summarizeVfxSamples,
  verifyVfxAdapter,
} from '../../scripts/qualification/vfx-performance-report.ts';

const device = (changes: Partial<AdapterIdentity> = {}): AdapterIdentity => ({
  backend: 'webgpu',
  source: 'webgpu-device-adapter-info',
  vendor: 'nvidia',
  renderer: 'NVIDIA GeForce RTX 5070 Ti',
  architecture: 'blackwell',
  device: 'device-id',
  fallback: false,
  ...changes,
});

const compileObserver = (): string =>
  buildSync({
    entryPoints: [fileURLToPath(new URL('../../scripts/qualification/vfx-performance-browser.ts', import.meta.url))],
    bundle: true,
    format: 'iife',
    globalName: 'ExoVfxObserver',
    platform: 'browser',
    target: 'es2022',
    keepNames: false,
    write: false,
  }).outputFiles[0].text;

describe('native VFX hardware qualification policy', () => {
  test('preserves hardware and standard software launch defaults', () => {
    expect(getVfxLaunchArgs('webgl2', false)).toEqual(['--enable-webgl']);
    expect(getVfxLaunchArgs('webgpu', false)).toEqual(['--enable-webgpu-developer-features']);
    expect(getVfxLaunchArgs('webgl2', true)).toEqual(['--enable-webgl', '--use-angle=swiftshader']);
    expect(getVfxLaunchArgs('webgpu', true)).toEqual(['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']);
  });

  test('applies the explicit Vulkan software recipe only to WebGPU launches', () => {
    expect(getVfxLaunchArgs('webgpu', true, true)).toEqual([
      '--enable-unsafe-webgpu',
      '--ignore-gpu-blocklist',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--use-vulkan=swiftshader',
      '--enable-features=Vulkan',
    ]);
    expect(getVfxLaunchArgs('webgl2', true, true)).toEqual(['--enable-webgl', '--use-angle=swiftshader']);
    expect(getVfxLaunchArgs('webgpu', true)).toEqual(['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']);
  });

  test('rejects the Vulkan recipe outside explicit software mode before any run starts', async () => {
    expect(() => getVfxLaunchArgs('webgl2', false, true)).toThrow('--software-vulkan requires --software.');
    expect(() => getVfxLaunchArgs('webgpu', false, true)).toThrow('--software-vulkan requires --software.');
    await expect(runVfxPerformance(['--sha', '0'.repeat(40), '--software-vulkan'])).rejects.toThrow(
      '--software-vulkan requires --software.',
    );
  });

  test('qualifies only an explicit active-device target label', () => {
    expect(verifyVfxAdapter(device(), 'RTX 5070 Ti', false).verified).toBe(true);
    expect(
      verifyVfxAdapter(
        device({
          backend: 'webgl2',
          source: 'webgl-debug-renderer-info',
          renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti Direct3D11)',
        }),
        'RTX5070Ti',
        false,
      ).verified,
    ).toBe(true);
    expect(verifyVfxAdapter(device({ renderer: 'NVIDIA GeForce RTX 5070' }), 'RTX 5070 Ti', false).verified).toBe(false);
    expect(verifyVfxAdapter(device({ renderer: '', device: 'RTX 5070 Ti' }), 'RTX 5070 Ti', false).verified).toBe(false);
    expect(verifyVfxAdapter(device({ source: 'unavailable' }), 'RTX 5070 Ti', false).verified).toBe(false);
    expect(verifyVfxAdapter(device(), '---', false).verified).toBe(false);
    expect(verifyVfxAdapter(device(), 'R T', false).verified).toBe(false);
  });

  test.each(['SwiftShader', 'llvmpipe', 'lavapipe', 'Microsoft Basic Render Driver', 'WARP'])(
    'rejects %s even if the target text is also present',
    renderer => {
      const result = verifyVfxAdapter(device({ renderer: `${renderer} RTX 5070 Ti` }), 'RTX 5070 Ti', false);

      expect(result.softwareDetected).toBe(true);
      expect(result.verified).toBe(false);
    },
  );

  test('rejects fallback adapters and never upgrades explicit diagnostics to hardware qualification', () => {
    expect(verifyVfxAdapter(device({ fallback: true }), 'RTX 5070 Ti', false).verified).toBe(false);
    expect(verifyVfxAdapter(device(), 'RTX 5070 Ti', true)).toMatchObject({ verified: false, classification: 'software-diagnostic' });
  });

  test('keeps absent hardware timings null and reports nearest-rank observed percentiles', () => {
    expect(summarizeVfxSamples([null, null])).toBeNull();
    expect(summarizeVfxSamples([4, 1, null, 3, 2])).toEqual({ count: 4, min: 1, mean: 2.5, median: 2, p95: 4, p99: 4, max: 4 });
    expect(summarizeVfxSamples([0])).toEqual({ count: 1, min: 0, mean: 0, median: 0, p95: 0, p99: 0, max: 0 });
  });

  test('compiled observer is closure-free and records completed, distinct native frames after initialization', () => {
    const compiled = compileObserver();
    const callbacks: Array<(time: number) => void> = [];
    const target: { __VFX_QUALIFICATION__?: VfxBrowserObservation; __EXO_VFX_EXAMPLE__?: unknown } = {};
    const globals = {
      window: target,
      navigator: { userAgent: 'test', hardwareConcurrency: 8 },
      performance: { now: () => 10 },
      requestAnimationFrame: (callback: (time: number) => void) => callbacks.push(callback),
      setTimeout: () => 1,
      clearTimeout: () => undefined,
      document: { querySelector: () => ({ width: 1200, height: 720 }) },
      innerWidth: 1200,
      innerHeight: 720,
      devicePixelRatio: 1,
    };

    runInNewContext(compiled, globals);
    const observer = (globals as unknown as { ExoVfxObserver: { installVfxObserver(options: VfxObserverOptions): void } }).ExoVfxObserver;

    observer.installVfxObserver({
      backend: 'webgl2',
      quality: 'Low',
      warmupFrames: 1,
      frames: 2,
      timeoutMs: 1000,
      sourceCount: null,
      transport: 'native',
    });
    const controls: string[] = [];
    const values: Record<string, string> = {};
    const stats = {
      frame: 7,
      frameTimeMs: 90,
      rawFrameDeltaMs: 16,
      gpuFrameTimeMs: null,
      drawCalls: 9,
      renderPasses: 3,
      renderTargetChanges: 3,
      batches: 9,
      gpuMemoryBytes: 1000,
      textureUploadBytes: 0,
      bufferUploadBytes: 0,
      downloadBytes: 0,
      downloadCount: 0,
    };

    target.__EXO_VFX_EXAMPLE__ = {
      mode: 'black-hole',
      app: {
        backend: {
          backendType: 'webgl2',
          stats,
          context: {
            getExtension: () => ({ UNMASKED_VENDOR_WEBGL: 1, UNMASKED_RENDERER_WEBGL: 2 }),
            getParameter: (key: number) => (key === 1 ? 'NVIDIA' : 'RTX 5070 Ti'),
          },
          setGpuTimingEnabled: () => false,
        },
        recentErrors: [],
        onError: { add: () => undefined },
        onBackendLost: { add: () => undefined },
        onBackendRestored: { add: () => undefined },
      },
      scene: {
        panel: {
          values,
          set: (key: string, value: string) => {
            controls.push(`${key}:${value}`);
            values[key] = value;
          },
        },
        elapsed: 0,
        fluid: null,
        reset: () => controls.push('reset'),
        getQualificationMetrics: () => ({ activeDistortionSources: 2 }),
      },
    };
    expect(controls).toEqual(['quality:Low', 'view:Showcase', 'reset']);
    callbacks.shift()!(0);
    expect(target.__VFX_QUALIFICATION__!.firstFrames).toHaveLength(0);
    stats.frame = 8;
    stats.frameTimeMs = 14;
    callbacks.shift()!(16);
    callbacks.shift()!(20);
    expect(target.__VFX_QUALIFICATION__!.warmupObserved).toBe(1);
    stats.frame = 9;
    stats.frameTimeMs = 4;
    callbacks.shift()!(32);
    stats.frame = 10;
    stats.frameTimeMs = 5;
    callbacks.shift()!(48);
    const observation = target.__VFX_QUALIFICATION__!;

    expect(observation.done).toBe(true);
    expect(observation.failure).toBeNull();
    expect(observation.samples.map(sample => sample.frame)).toEqual([9, 10]);
    expect(observation.samples.map(sample => sample.cpuFrameMs)).toEqual([4, 5]);
    expect(observation.samples.map(sample => sample.latestAvailableGpuFrameMs)).toEqual([null, null]);
    expect(callbacks).toHaveLength(0);
  });

  test('retains the actual device loss reason after the generic application loss signal', async () => {
    let resolveLoss!: (info: { reason: string; message: string }) => void;
    const loss = new Promise<{ reason: string; message: string }>(resolve => {
      resolveLoss = resolve;
    });
    const target: { __VFX_QUALIFICATION__?: VfxBrowserObservation; __EXO_VFX_EXAMPLE__?: unknown } = {};
    const globals = {
      window: target,
      navigator: { userAgent: 'test', hardwareConcurrency: 8 },
      performance: { now: () => 10 },
      requestAnimationFrame: () => 1,
      setTimeout: () => 1,
      clearTimeout: () => undefined,
      document: { querySelector: () => ({ width: 1200, height: 720 }) },
      innerWidth: 1200,
      innerHeight: 720,
      devicePixelRatio: 1,
    };

    runInNewContext(compileObserver(), globals);
    const observer = (globals as unknown as { ExoVfxObserver: { installVfxObserver(options: VfxObserverOptions): void } }).ExoVfxObserver;

    observer.installVfxObserver({
      backend: 'webgpu',
      quality: 'Low',
      warmupFrames: 24,
      frames: 8,
      timeoutMs: 1000,
      sourceCount: null,
      transport: 'native',
    });
    const values: Record<string, string> = {};
    const stats = { frame: 27 };
    let applicationLoss = (): void => undefined;

    target.__EXO_VFX_EXAMPLE__ = {
      mode: 'inferno',
      app: {
        backend: {
          backendType: 'webgpu',
          stats,
          device: {
            lost: loss,
            adapterInfo: { vendor: 'google', description: '', architecture: 'swiftshader', device: '', isFallbackAdapter: true },
          },
          setGpuTimingEnabled: () => true,
        },
        recentErrors: [],
        onError: { add: () => undefined },
        onBackendLost: {
          add: (callback: () => void) => {
            applicationLoss = callback;
          },
        },
        onBackendRestored: { add: () => undefined },
      },
      scene: {
        panel: {
          values,
          set: (key: string, value: string) => {
            values[key] = value;
          },
        },
        elapsed: 0,
        fluid: null,
        reset: () => undefined,
        getQualificationMetrics: () => ({}),
      },
    };
    const observation = target.__VFX_QUALIFICATION__!;

    expect(observation.ready).toBe(true);
    applicationLoss();
    stats.frame = 0;
    resolveLoss({ reason: 'unknown', message: 'Independent test device failure.' });
    await loss;
    expect(observation.failure).toBe('Backend loss invalidated the measurement.');
    expect(observation.metadata['deviceLoss']).toEqual({
      reason: 'unknown',
      message: 'Independent test device failure.',
      observedAtMs: 10,
      lastObservedEngineFrame: 27,
    });
    expect(observation.samples).toHaveLength(0);
    expect(observation.done).toBe(true);
  });
});
