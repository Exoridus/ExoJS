import { Color, Time } from '@codexo/exojs';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { Container, Geometry, RenderTexture, Texture, TextureFormat } from '@codexo/exojs/rendering';
import {
  ApplyForce,
  GpuParticleProgram,
  GpuTrailParticles,
  MeshParticles,
  ParticleRenderOutput,
  ParticleSystem,
  RibbonParticles,
  TrailParticles,
} from '@codexo/exojs/vfx';
import { expect, test, vi } from 'vitest';

type Backend = WebGl2Backend | WebGpuBackend;
type Mode = 'quad' | 'mesh' | 'ribbon' | 'trail' | 'gpu-trail';
type Strategy = 'cpu' | 'host-gpu' | 'device-gpu';
const particleColor = new Color(220, 160, 240, 192 / 255);
const firstTint = new Color(200, 140, 80, 0.6);
const secondTint = new Color(80, 230, 200, 0.25);
const outputTint = new Color(60, 200, 230, 0.3);

// An independently evaluated IEC sRGB transfer, not the renderer's color helper.
const linear = (byte: number): number => (byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4);

const expected = (tint: Color, fade: number): readonly number[] => {
  const alpha = (128 / 255) * particleColor.a * tint.a * fade;

  return [
    linear(128) * linear(particleColor.r) * linear(tint.r) * alpha,
    linear(192) * linear(particleColor.g) * linear(tint.g) * alpha,
    linear(64) * linear(particleColor.b) * linear(tint.b) * alpha,
    alpha,
  ];
};

const texture = (): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  const data = ctx.createImageData(16, 16);

  for (let pixel = 0; pixel < 256; pixel++) {
    data.data.set([128, 192, 64, 128], pixel * 4);
  }

  ctx.putImageData(data, 0, 0);

  return new Texture(canvas, { generateMipMap: false });
};

const geometry = (): Geometry =>
  new Geometry({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_uv', size: 2, type: 'f32', normalized: false, offset: 8 },
    ],
    vertexData: new Float32Array([-8, -8, 0, 0, 8, -8, 1, 0, 8, 8, 1, 1, -8, 8, 0, 1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    stride: 16,
  });

const make = (backend: Backend, image: Texture, mode: Mode, strategy: Strategy) => {
  const mesh = mode === 'mesh' ? geometry() : null;
  const modes = {
    ribbon: () => new RibbonParticles({ width: 8 }),
    trail: () => new TrailParticles({ width: 8, interval: 0.1, points: 4, fade: 1 }),
    'gpu-trail': () => new GpuTrailParticles({ width: 8, interval: 0.1, points: 4 }),
  };
  const render = mode === 'mesh' ? new MeshParticles({ geometry: mesh! }) : mode === 'quad' ? undefined : modes[mode]();
  const source = new ParticleSystem(image, {
    capacity: 4,
    simulation: strategy === 'cpu' ? 'cpu' : 'auto',
    ...(render === undefined ? {} : { render }),
    ...(strategy === 'device-gpu'
      ? {
          gpuProgram: new GpuParticleProgram({
            stages: [{ lifetime: 10, color: particleColor.toRgba8(), velocityX: mode === 'gpu-trail' ? 80 : 0 }],
          }),
        }
      : {}),
  });
  source.prepareParticleBackend(backend);

  if (strategy === 'device-gpu') {
    source.emitGpu(1, { x: mode === 'gpu-trail' ? 8 : 16, y: 32 });
    source.update(Time.seconds(0));

    if (mode === 'gpu-trail') {
      source.update(Time.seconds(0.2));
    }
  } else {
    if (strategy === 'host-gpu') {
      source.addUpdateModule(new ApplyForce(0, 0));
    }

    for (const x of mode === 'ribbon' ? [8, 24] : [16]) {
      const particle = source.emit()!;
      particle.position.set(x, 32);
      particle.color = particleColor.toRgba8();
      particle.lifetime = 10;
    }

    source.update(Time.seconds(0));

    if (render instanceof TrailParticles) {
      source._storage.posX[0] = 8;
      render.build(source, source._storage);
      source._storage.posX[0] = 24;
      source._storage.elapsed[0] = 0.2;
    }
  }

  return { source, mesh };
};

/** Real pixels exercise all native presentation shaders and both population contracts. */
export const particleTintSuite = (kind: 'webgl2' | 'webgpu', factory: () => Promise<Backend>): void => {
  const cases: Array<readonly [Mode, Strategy]> = [
    ['quad', 'cpu'],
    ['mesh', 'cpu'],
    ['ribbon', 'cpu'],
    ['trail', 'cpu'],
    ['quad', 'host-gpu'],
  ];

  if (kind === 'webgpu') {
    cases.push(['mesh', 'host-gpu'], ['quad', 'device-gpu'], ['gpu-trail', 'device-gpu']);
  }

  test.each(cases)(
    '%s / %s applies live linear tint and opacity per borrowed output without changing simulation',
    async (mode, strategy) => {
      const backend = await factory();
      const gpu = 'device' in backend ? backend : null;
      gpu?.device.pushErrorScope('validation');
      const image = texture();
      const { source, mesh } = make(backend, image, mode, strategy);
      const output = new ParticleRenderOutput(source, { transform: 'node' });
      output.setPosition(32, 0);
      output.setTint(outputTint);
      source.setTint(firstTint);
      const target = new RenderTexture(64, 64, { format: TextureFormat.Rgba16F });
      const population = source.gpuPopulation;
      const state = source.gpuState;
      const dispatches = source.lastDispatchCount;
      const simulationUploads = source.lastUploadCount;
      const writes = gpu === null ? null : vi.spyOn(gpu.device.queue, 'writeBuffer');
      const fade = mode === 'gpu-trail' ? 0.265625 : 1;

      try {
        expect(source.simulationBackend).toBe(strategy === 'cpu' ? 'cpu' : kind);
        backend.setRenderTarget(target);

        for (const tint of [firstTint, secondTint]) {
          source.setTint(tint);
          backend.clear(Color.transparentBlack);
          source.render(backend);
          output.render(backend);
          backend.flush();
          const sourcePixel = await backend.readPixels(target, 16, 32, 1, 1, 'float32');
          const outputPixel = await backend.readPixels(target, 48, 32, 1, 1, 'float32');

          for (let channel = 0; channel < 4; channel++) {
            expect(
              Math.abs(sourcePixel[channel]! - expected(tint, fade)[channel]!),
              `source ${Array.from(sourcePixel).join(',')}; expected ${expected(tint, fade).join(',')}`,
            ).toBeLessThan(0.003);
            expect(
              Math.abs(outputPixel[channel]! - expected(outputTint, fade)[channel]!),
              `output ${Array.from(outputPixel).join(',')}; expected ${expected(outputTint, fade).join(',')}`,
            ).toBeLessThan(0.003);
          }
        }

        expect(source.gpuPopulation).toBe(population);
        expect(source.gpuState).toBe(state);
        expect(source.lastDispatchCount).toBe(dispatches);
        expect(source.lastUploadCount).toBe(simulationUploads);

        if (writes !== null && strategy !== 'cpu') {
          const instance = population?.instanceBuffer ?? state?.instanceBuffer;
          expect(instance).toBeDefined();
          expect(writes.mock.calls.filter(call => call[0] === instance)).toHaveLength(0);
        }

        if (strategy !== 'device-gpu') {
          expect(source._storage.color[0]).toBe(particleColor.toRgba8());
        }

        if (gpu !== null) {
          expect(await gpu.device.popErrorScope()).toBeNull();
        }
      } finally {
        writes?.mockRestore();
        output.destroy();
        source.destroy();
        mesh?.destroy();
        image.destroy();
        backend.setRenderTarget(null);
        target.destroy();
        backend.destroy();
      }
    },
  );

  test('inherits ancestor modulate and alpha through the render tint', async () => {
    const backend = await factory();
    const image = texture();
    const { source, mesh } = make(backend, image, 'quad', 'cpu');
    const parent = new Container();
    const target = new RenderTexture(64, 64, { format: TextureFormat.Rgba16F });

    try {
      parent.addChild(source);
      source.setTint(firstTint);
      parent.setModulate(new Color(0, 255, 255));
      parent.alpha = 0.5;
      backend.setRenderTarget(target);
      backend.clear(Color.transparentBlack);
      source.render(backend);
      backend.flush();
      const pixel = await backend.readPixels(target, 16, 32, 1, 1, 'float32');
      const reference = expected(new Color(firstTint.r, firstTint.g, firstTint.b, firstTint.a * 0.5), 1);

      expect(pixel[0]).toBeLessThan(0.003);

      for (let channel = 1; channel < 4; channel++) {
        expect(Math.abs(pixel[channel]! - reference[channel]!), `${Array.from(pixel).join(',')}`).toBeLessThan(0.003);
      }

      expect(source.tint.a).toBe(firstTint.a);
    } finally {
      parent.destroy();
      mesh?.destroy();
      image.destroy();
      backend.setRenderTarget(null);
      target.destroy();
      backend.destroy();
    }
  });
};
