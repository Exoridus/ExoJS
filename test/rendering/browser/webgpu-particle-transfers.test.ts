import { Time } from '@codexo/exojs';
import {
  DeathModule,
  type ParticleBatch,
  type ParticleDeathContext,
  particlesExtension,
  ParticleSystem,
  UpdateModule,
} from '@codexo/exojs/particles';

import { materializeRendererBindings } from '#extensions/materialize';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { CollideWithPlane } from '../../../packages/exojs-particles/src/modules/CollideWithPlane';
import { MorphToShape } from '../../../packages/exojs-particles/src/modules/MorphToShape';
import { ParticleShape } from '../../../packages/exojs-particles/src/sampling/ParticleShape';
import { ShapeCorrespondence } from '../../../packages/exojs-particles/src/sampling/ShapeCorrespondence';
import { createWebGl2TestBackend, createWebGpuTestBackend } from './_backendSetup';

class SeedColor extends UpdateModule {
  public override apply(particles: ParticleBatch): void {
    for (let i = 0; i < particles.count; i++) {
      if (particles.isAlive(i)) {
        particles.color[i] = particles.seed![i]!;
      }
    }
  }

  public override wgsl() {
    return {
      key: 'SeedColor',
      body: 'let legacyTiming = timing[idx].xy + vec2<f32>(0.0); color[idx] = seed; positions[idx] += legacyTiming * 0.0;',
    };
  }

  public override glsl() {
    return { key: 'SeedColor', body: 'color = seed;' };
  }
}

class CaptureDeaths extends DeathModule {
  public readonly records: ParticleDeathContext[] = [];

  public override onDeath(_system: ParticleSystem, death: ParticleDeathContext): void {
    this.records.push(death);
  }
}

const readInstances = async (system: ParticleSystem, gl: WebGl2Backend, gpu: WebGpuBackend, count: number): Promise<ArrayBuffer> => {
  if (system.glState) {
    const state = system.glState;
    const bytes = new ArrayBuffer(count * state.instanceStride);
    const previous = gl.context.getParameter(gl.context.COPY_READ_BUFFER_BINDING) as WebGLBuffer | null;

    gl.context.bindBuffer(gl.context.COPY_READ_BUFFER, state.instanceBuffer);
    gl.context.getBufferSubData(gl.context.COPY_READ_BUFFER, 0, new Uint8Array(bytes));
    gl.context.bindBuffer(gl.context.COPY_READ_BUFFER, previous);

    return bytes;
  }

  const bytes = count * 40;
  const staging = gpu.device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

  try {
    const encoder = gpu.device.createCommandEncoder();

    encoder.copyBufferToBuffer(system.gpuState!.instanceBuffer, 0, staging, 0, bytes);
    gpu.device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ);

    return staging.getMappedRange().slice(0);
  } finally {
    staging.destroy();
  }
};

const compareLive = (bytes: ArrayBuffer, stride: number, cpu: ParticleSystem, count: number): void => {
  const floats = new Float32Array(bytes);
  const uints = new Uint32Array(bytes);

  for (let i = 0; i < count; i++) {
    const offset = (i * stride) / 4;

    expect(Math.abs(floats[offset]! - cpu._storage.posX[i]!)).toBeLessThan(0.001);
    expect(Math.abs(floats[offset + 1]! - cpu._storage.posY[i]!)).toBeLessThan(0.001);
    const expected = cpu._storage.color[i]!;

    for (const shift of [0, 8, 16, 24]) {
      expect(Math.abs(((uints[offset + 5]! >>> shift) & 255) - ((expected >>> shift) & 255))).toBeLessThanOrEqual(1);
    }
  }
};

describe('batched particle transfer and immutable seed parity', () => {
  let gl: WebGl2Backend;
  let gpu: WebGpuBackend;

  beforeAll(async () => {
    gl = await createWebGl2TestBackend(64);
    gpu = await createWebGpuTestBackend(64);
    materializeRendererBindings(gl, particlesExtension.renderers!);
    materializeRendererBindings(gpu, particlesExtension.renderers!);
  });

  afterAll(() => {
    gl?.destroy();
    gpu?.destroy();
  });

  const attach = (systems: readonly ParticleSystem[]): void => {
    systems[1]!.render(gl);
    gl.flush();
    systems[2]!.render(gpu);
    gpu.flush();

    for (const system of systems) {
      system.update(Time.seconds(0));
    }

    expect(systems[1]!.simulationBackend).toBe('webgl2');
    expect(systems[2]!.simulationBackend).toBe('webgpu');
  };

  test('preserves arbitrary unsigned seeds across updates, contiguous bursts and clear/reuse', async () => {
    const systems = [
      new ParticleSystem({ capacity: 700, simulation: 'cpu' }),
      new ParticleSystem({ capacity: 700 }),
      new ParticleSystem({ capacity: 700 }),
    ];
    const seeds = [0, 1, 0x7f800001, 0x7fc00000, 0x80000000, 0xffffffff];

    try {
      for (const system of systems) {
        system.addUpdateModule(new SeedColor());
      }

      attach(systems);

      for (let round = 0; round < 2; round++) {
        for (const system of systems) {
          system.clearParticles();

          for (let i = 0; i < 700; i++) {
            const particle = system.emit()!;

            particle.seed = seeds[(i + round) % seeds.length]!;
            particle.position.set(i * 0.125, -i);
            particle.velocity.set(2, 4);
            particle.lifetime = 10;
          }

          system.update(Time.seconds(0.125));
        }

        expect(systems[1]!.glState!.lastUploadCount).toBe(3);
        expect(systems[1]!.glState!.lastUploadBytes).toBe(700 * 84);
        expect(systems[2]!.gpuState!.lastUploadCount).toBe(22);
        expect(systems[2]!.gpuState!.lastUploadBytes).toBe(700 * 60 + 16);

        for (const system of systems) {
          system.update(Time.seconds(0.125));
        }

        for (const system of systems.slice(1)) {
          const bytes = await readInstances(system, gl, gpu, 700);
          const stride = system.glState?.instanceStride ?? 40;
          const colors = new Uint32Array(bytes);

          compareLive(bytes, stride, systems[0]!, 700);

          for (let i = 0; i < 700; i++) {
            expect(colors[(i * stride) / 4 + 5]).toBe(seeds[(i + round) % seeds.length]);
          }
        }
      }

      expect(gl.context.getError()).toBe(gl.context.NO_ERROR);
    } finally {
      systems.forEach(system => system.destroy());
    }
  });

  test('sparse batched expiry reports terminal device state and keeps surviving holes untouched', async () => {
    const systems = [
      new ParticleSystem({ capacity: 32, simulation: 'cpu' }),
      new ParticleSystem({ capacity: 32 }),
      new ParticleSystem({ capacity: 32 }),
    ];
    const captures = systems.map(() => new CaptureDeaths());

    try {
      for (let i = 0; i < systems.length; i++) {
        systems[i]!.addUpdateModule(new SeedColor());
        systems[i]!.addDeathModule(captures[i]!);
      }

      attach(systems);

      for (const system of systems) {
        for (let i = 0; i < 32; i++) {
          const particle = system.emit()!;

          particle.seed = 0xff000000 + i;
          particle.position.set(i * 10, i);
          particle.velocity.set(i + 1, 4);
          particle.lifetime = i % 2 === 0 ? 0.2 : 10;
        }

        system.update(Time.seconds(0.125));
        system.update(Time.seconds(0.125));
      }

      expect(systems[1]!.glState!.lastUploadCount).toBe(16);
      expect(systems[2]!.gpuState!.lastDispatchCount).toBe(2);
      const deadline = performance.now() + 6000;

      while (captures.some(capture => capture.records.length < 16) && performance.now() < deadline) {
        gl.context.flush();
        await new Promise(resolve => setTimeout(resolve, 4));
      }

      for (const capture of captures) {
        expect(capture.records).toHaveLength(16);
      }

      for (let i = 0; i < 16; i++) {
        for (const capture of captures.slice(1)) {
          const actual = capture.records[i]!;
          const expected = captures[0]!.records[i]!;

          expect(actual.color).toBe(expected.color);
          expect(actual.x).toBeCloseTo(expected.x, 5);
          expect(actual.y).toBeCloseTo(expected.y, 5);
          expect(actual.elapsed).toBe(expected.elapsed);
          expect(actual.lifetime).toBe(expected.lifetime);
        }
      }

      for (const system of systems.slice(1)) {
        const bytes = await readInstances(system, gl, gpu, 32);
        const words = (system.glState?.instanceStride ?? 40) / 4;
        const positions = new Float32Array(bytes);

        for (let i = 1; i < 32; i += 2) {
          expect(positions[i * words]).toBe(i * 10 + (i + 1) * 0.25);
          expect(positions[i * words + 1]).toBe(i + 1);
          expect(positions[i * words + 2]).toBe(1);
        }
      }
    } finally {
      systems.forEach(system => system.destroy());
    }
  });

  test('morph tables cross texture rows and match CPU endpoints, scatter and authored alpha', async () => {
    const from = ParticleShape.fromPath([0, 0, 1200, 0], { count: 1200, color: 0x804020ff });
    const to = ParticleShape.fromPath([800, -500, 300, 900], { count: 1200, color: 0x20ee4080 });
    const mapping = new ShapeCorrespondence(from, to, { strategy: 'index' });
    const seeds = [0, 1023, 1024, 1199, 0xffffffff, 0x7f800001];
    const systems = [
      new ParticleSystem({ capacity: 6, simulation: 'cpu' }),
      new ParticleSystem({ capacity: 6 }),
      new ParticleSystem({ capacity: 6 }),
    ];
    const modules = systems.map(() => new MorphToShape(mapping, { progress: 0, dispersion: 40, seed: 7 }));

    try {
      for (let i = 0; i < systems.length; i++) {
        systems[i]!.addUpdateModule(modules[i]!);
      }

      attach(systems);

      for (const system of systems) {
        for (const seed of seeds) {
          const particle = system.emit()!;

          particle.seed = seed;
          particle.lifetime = 10;
        }
      }

      for (const progress of [0, 0.25, 0.5, 1]) {
        modules.forEach(module => {
          module.progress = progress;
        });
        systems.forEach(system => system.update(Time.seconds(0.125)));

        for (const system of systems.slice(1)) {
          const bytes = await readInstances(system, gl, gpu, 6);

          compareLive(bytes, system.glState?.instanceStride ?? 40, systems[0]!, 6);
        }
      }

      expect(gl.context.getError()).toBe(gl.context.NO_ERROR);
    } finally {
      systems.forEach(system => system.destroy());
    }
  });

  test('plane projection, bounce and friction match an independent terminal-state reference', async () => {
    const systems = [
      new ParticleSystem({ capacity: 1, simulation: 'cpu' }),
      new ParticleSystem({ capacity: 1 }),
      new ParticleSystem({ capacity: 1 }),
    ];
    const captures = systems.map(() => new CaptureDeaths());

    try {
      for (let i = 0; i < systems.length; i++) {
        systems[i]!.addUpdateModule(new CollideWithPlane(0, 2, 0, { radius: 2, restitution: 0.5, friction: 0.25 }));
        systems[i]!.addDeathModule(captures[i]!);
      }

      attach(systems);

      for (const system of systems) {
        const particle = system.emit()!;

        particle.position.set(0, -1);
        particle.velocity.set(4, -8);
        particle.lifetime = 0.5;
        system.update(Time.seconds(0.125));
        system.update(Time.seconds(0.125));
      }

      // First impact clamps y to radius2; reflected normal velocity is4 and tangential velocity is3.
      expect(systems[0]!._storage.posX[0]).toBe(0.875);
      expect(systems[0]!._storage.posY[0]).toBe(2.5);

      for (const system of systems.slice(1)) {
        compareLive(await readInstances(system, gl, gpu, 1), system.glState?.instanceStride ?? 40, systems[0]!, 1);
      }

      for (const system of systems) {
        system.update(Time.seconds(0.25));
      }

      const deadline = performance.now() + 6000;

      while (captures.some(capture => capture.records.length < 1) && performance.now() < deadline) {
        gl.context.flush();
        await new Promise(resolve => setTimeout(resolve, 4));
      }

      for (const capture of captures) {
        expect(capture.records).toHaveLength(1);
        expect(capture.records[0]).toMatchObject({ x: 1.625, y: 3.5, velocityX: 3, velocityY: 4, elapsed: 0.5, lifetime: 0.5 });
      }
    } finally {
      systems.forEach(system => system.destroy());
    }
  });
});
