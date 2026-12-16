/**
 * Pristine pure-2D consumer control (zero spatial imports) for verifying that
 * ordinary 2D workloads remain completely unaffected.
 */

import { Application, RenderBackendType, Scene, Sprite, Texture } from '@codexo/exojs';
import type { RenderBackend } from '@codexo/exojs/renderer-sdk';

export interface Pure2dControlResult {
  variant: 'pristine-2d' | 'unused-spatial-import';
  backend: 'webgl2' | 'webgpu';
  sprites: number;
  cpuMedianMs: number;
  cpuP95Ms: number;
  gpuMedianMs: number | null;
  drawCalls: number;
  uploadBytes: number;
  gpuMemoryBytes: number;
}

const makeSpriteTex = (): Texture => {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#3ad1b8';
  ctx.fillRect(2, 2, 28, 28);
  ctx.fillStyle = '#e7fff8';
  ctx.fillRect(8, 8, 16, 16);

  return new Texture(c);
};

export const runPure2dBenchmark = async (
  variant: 'pristine-2d' | 'unused-spatial-import',
  backendKind: 'webgl2' | 'webgpu',
): Promise<Pure2dControlResult> => {
  const canvas = document.getElementById('stage') as HTMLCanvasElement;
  const app = new Application({
    canvas: { element: canvas, width: 960, height: 600 },
    backend: { type: backendKind === 'webgpu' ? RenderBackendType.WebGpu : RenderBackendType.WebGl2 },
    hello: false,
  });

  const spriteCount = 1024;
  const tex = makeSpriteTex();

  class Bench2dScene extends Scene {
    public readonly sprites: Sprite[] = [];
    private _t = 0;

    public override init(): void {
      for (let i = 0; i < spriteCount; i++) {
        const s = new Sprite(tex);
        s.setScale(22 / 32, 22 / 32);
        s.setPosition((i % 32) * 29 + 16, Math.floor(i / 32) * 18 + 12);
        this.root.addChild(s);
        this.sprites.push(s);
      }
    }

    public override update(dt: number): void {
      this._t += dt;

      for (let i = 0; i < 128; i++) {
        const s = this.sprites[i]!;
        s.setPosition((i % 32) * 29 + 16 + Math.sin(this._t * 3 + i) * 6, Math.floor(i / 32) * 18 + 12);
      }
    }
  }

  await app.start(Bench2dScene);

  const backend: RenderBackend = app.backend;
  backend.setGpuTimingEnabled(true);

  const cpu: number[] = [];
  const gpu: number[] = [];
  let lastDraws = 0;
  let lastUploads = 0;
  let lastMem = 0;

  await new Promise<void>(resolveDone => {
    let f = 0;
    const probeSystem = {
      postFrame: () => {
        if (f >= 18) {
          cpu.push(backend.stats.frameTimeMs);

          if (backend.stats.gpuFrameTimeMs !== null && Number.isFinite(backend.stats.gpuFrameTimeMs)) {
            gpu.push(backend.stats.gpuFrameTimeMs);
          }

          lastDraws = backend.stats.drawCalls;
          lastUploads = backend.stats.bufferUploadBytes;
          lastMem = backend.stats.gpuMemoryBytes;
        }

        f++;

        if (f >= 18 + 60) {
          app.systems.remove(probeSystem);
          resolveDone();
        }
      },
    };
    app.systems.add(probeSystem);
  });

  cpu.sort((a, b) => a - b);
  gpu.sort((a, b) => a - b);
  const med = (arr: number[]): number => Math.round((arr[Math.floor(arr.length * 0.5)] ?? 0) * 1000) / 1000;
  const p95 = (arr: number[]): number => Math.round((arr[Math.floor(arr.length * 0.95)] ?? 0) * 1000) / 1000;

  tex.destroy();
  await app.destroy();

  return {
    variant,
    backend: backendKind,
    sprites: spriteCount,
    cpuMedianMs: med(cpu),
    cpuP95Ms: p95(cpu),
    gpuMedianMs: gpu.length > 0 ? med(gpu) : null,
    drawCalls: lastDraws,
    uploadBytes: lastUploads,
    gpuMemoryBytes: lastMem,
  };
};

(window as unknown as { __RUN_PURE_2D__: typeof runPure2dBenchmark }).__RUN_PURE_2D__ = runPure2dBenchmark;
