import { Time } from '@codexo/exojs';
import { DataTexture, RenderTexture, ShaderFilter, TextureFormat } from '@codexo/exojs/rendering';
import { FluidField, FluidParticleCoupling, type GpuField, GpuParticleProgram, ParticleSystem } from '@codexo/exojs/vfx';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';

import {
  type ExchangeFluid,
  type ExchangeGrid,
  type ExchangeParticle,
  fluidMomentum,
  referenceExchange,
} from '../../../packages/exojs-vfx/test/fluidCouplingReference';
import seedFragment from '../fixtures/vfx-seed.frag';
import seedWgsl from '../fixtures/vfx-seed.wgsl';
import { createWebGpuTestBackend } from './_backendSetup';

const domain = 16;
const mass = 0.05;
const scale = 16384;
const owned: Array<{ destroy(): void }> = [];
const errors: string[] = [];

test('destroying a coupling leaves the borrowed particle system usable', async () => {
  const backend = await createWebGpuTestBackend(32);
  const fluid = new FluidField({ width: 16, height: 16 });
  const system = new ParticleSystem({ capacity: 64, gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10 }] }) });
  const coupling = new FluidParticleCoupling(system, fluid, { mass, dragRate: 1 });

  try {
    backend.device.pushErrorScope('validation');
    system.prepareParticleBackend(backend);
    coupling.attach(backend);
    const closeFrame = vi.spyOn(backend, 'flush');
    backend.resetStats();
    backend.passCoordinator.acquirePass();
    system.emitGpu(1).update(Time.seconds(1 / 60));
    coupling.destroy();
    system.update(Time.seconds(1 / 60));

    // Simulation submits the first pass, but later draws still belong to this timed frame.
    expect(backend.passCoordinator.hasActivePass).toBe(false);
    expect(closeFrame).not.toHaveBeenCalled();
    backend.passCoordinator.acquirePass();
    backend.flush();
    expect(closeFrame).toHaveBeenCalledTimes(1);
    expect((await system.readGpuDiagnostics()).alive).toBe(1);
    expect(await backend.device.popErrorScope()).toBeNull();
    expect(fluid.destroyed).toBe(false);
  } finally {
    coupling.destroy();
    system.destroy();
    fluid.destroy();
    backend.destroy();
  }
});

const half = (value: number): number => {
  const holder = new (globalThis as unknown as { Float16Array: new (length: number) => Float32Array }).Float16Array(1);

  holder[0] = value;

  return holder[0]!;
};

interface Scenario {
  readonly size: number;
  readonly steps: number;
  readonly dt: number;
  readonly solid?: boolean;
}

const run = async (scenario: Scenario) => {
  const { size, steps, dt } = scenario;
  const backend = await createWebGpuTestBackend(64);
  const device = backend.device;

  owned.push({ destroy: () => backend.destroy() });
  backend.onRenderError.add(error => errors.push(error.message));

  const own = <T extends { destroy(): void }>(resource: T): T => {
    owned.push(resource);

    return resource;
  };

  const read = async (field: GpuField): Promise<Float32Array> => {
    backend.flush();

    return backend.readPixels(field.texture, 0, 0, size, size, 'float32');
  };

  const seed = (field: GpuField, data: Float32Array): void => {
    const source = own(new DataTexture({ width: size, height: size, format: TextureFormat.Rgba32F, data }));
    const dummy = own(new RenderTexture(1, 1, { format: TextureFormat.Rgba16F }));
    const filter = own(new ShaderFilter({ glsl: { fragment: seedFragment }, wgsl: seedWgsl, uniforms: { uData: source } }));

    field.prepare(backend);
    filter.apply(backend, dummy, field.writeTexture);
    field.swap();
  };

  const fluid = own(
    new FluidField({ width: size, height: size, bounds: { x: 0, y: 0, width: domain, height: domain }, pressureIterations: 4 }),
  );
  const h = domain / size;
  const velocity = new Float32Array(size * size * 4);
  const scalars = new Float32Array(size * size * 4);
  const solids = new Float32Array(size * size * 4);
  const solidCells = new Uint8Array(size * size);

  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const at = (j * size + i) * 4;
      const fx = (i + 1) * h;
      const fy = (j + 0.5) * h;

      velocity[at] = 6 * Math.sin((2 * Math.PI * fx) / domain) * Math.cos((Math.PI * fy) / domain);
      velocity[at + 1] = 4 * Math.cos((2 * Math.PI * (i + 0.5) * h) / domain) * Math.sin((Math.PI * (j + 1) * h) / domain);
      scalars[at] = 0.25 + 0.01 * i;
      scalars[at + 1] = 0.5;
      const inside = scenario.solid === true && i * h >= 6 && i * h < 10 && j * h >= 4 && j * h < 9;

      solidCells[j * size + i] = inside ? 1 : 0;
      solids[at] = inside ? 1 : 0;
      solids[at + 3] = 1;
    }
  }

  seed(fluid.velocity, velocity);
  seed(fluid.scalars, scalars);
  seed(fluid.obstacleField, solids);

  const program = new GpuParticleProgram({
    stages: [{ lifetime: 1000, x: [1, 15], y: [1, 15], velocityX: [-6, 6], velocityY: [-6, 6], attributes: { heat: 2, smoke: 3 } }],
    attributes: { heat: 'f32', smoke: 'f32' },
  });
  const system = own(new ParticleSystem({ capacity: 512, device, gpuProgram: program }));

  system.render(backend);
  system.emitGpu(256, { seed: 12345 });
  system.update(Time.seconds(0));
  const options = { mass, dragRate: 25, carriedTemperature: 'heat', temperatureRelease: 4, carriedDensity: 'smoke', densityRelease: 2 };
  const coupling = own(new FluidParticleCoupling(system, fluid, options));

  coupling.attach(backend);

  const state = async (): Promise<ExchangeParticle[]> => {
    const { particles, attributes } = await system.gpuPopulation!.readState();
    const floats = new Float32Array(particles);
    const words = new Uint32Array(particles);
    const attribute = new Float32Array(attributes);
    const result: Array<ExchangeParticle & { slot: number }> = [];

    for (let base = 0; base < words.length; base += 20) {
      if (words[base + 15] !== 0) {
        const slot = words[base + 19]!;

        result.push({
          slot,
          x: floats[base]!,
          y: floats[base + 1]!,
          vx: floats[base + 2]!,
          vy: floats[base + 3]!,
          carried: [attribute[slot * 2 + 1]!, attribute[slot * 2]!],
        });
      }
    }

    return result.sort((a, b) => a.slot - b.slot);
  };

  const toFluid = (u: Float32Array, s: Float32Array): ExchangeFluid => {
    const cells = size * size;
    const result = {
      u: new Float64Array(cells),
      v: new Float64Array(cells),
      scalars: [new Float64Array(cells), new Float64Array(cells)] as const,
    };

    for (let cell = 0; cell < cells; cell++) {
      result.u[cell] = u[cell * 4]!;
      result.v[cell] = u[cell * 4 + 1]!;
      result.scalars[0][cell] = s[cell * 4]!;
      result.scalars[1][cell] = s[cell * 4 + 1]!;
    }

    return result;
  };

  const grid: ExchangeGrid = { width: size, height: size, extentX: domain, extentY: domain, solids: solidCells };
  const initialFluid = toFluid(await read(fluid.velocity), await read(fluid.scalars));
  const initialParticles = await state();
  const reference = initialParticles.map(particle => ({ ...particle, carried: [...particle.carried] as [number, number] }));
  const referenceFluid = toFluid(await read(fluid.velocity), await read(fluid.scalars));
  const params = { mass, density: 1, dragRate: 25, release: [2, 4] as const };
  let integerCheck: { gpu: number; expected: number } | null = null;

  for (let step = 0; step < steps; step++) {
    const before = step === 0 ? initialParticles : await state();

    system.update(Time.seconds(dt));

    if (step === 0) {
      const staging = device.createBuffer({ size: size * size * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();

      encoder.copyBufferToBuffer(coupling.accumulator!, 0, staging, 0, size * size * 16);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const accumulator = new Int32Array(staging.getMappedRange().slice(0));

      staging.destroy();
      const after = await state();
      let gained = 0;
      let faceSum = 0;

      for (const [index, particle] of after.entries()) {
        gained += mass * (particle.vx - before[index]!.vx);
      }

      for (let cell = 0; cell < size * size; cell++) {
        faceSum += accumulator[cell]!;
      }

      integerCheck = { gpu: (faceSum / scale) * (domain / size) ** 2, expected: -gained };
    }

    coupling.apply(backend);
    referenceExchange(grid, referenceFluid, reference, params, dt);

    for (const faces of [referenceFluid.u, referenceFluid.v, ...referenceFluid.scalars]) {
      for (let cell = 0; cell < faces.length; cell++) {
        faces[cell] = half(faces[cell]!);
      }
    }
  }

  const finalFluid = toFluid(await read(fluid.velocity), await read(fluid.scalars));
  const finalParticles = await state();
  const velocityAfter = await read(fluid.velocity);
  const velocityBefore = new Float32Array(size * size * 4);

  for (let cell = 0; cell < size * size; cell++) {
    velocityBefore[cell * 4] = initialFluid.u[cell]!;
    velocityBefore[cell * 4 + 1] = initialFluid.v[cell]!;
  }

  return {
    grid,
    initialFluid,
    initialParticles,
    finalFluid,
    finalParticles,
    reference,
    referenceFluid,
    integerCheck,
    velocityBefore,
    velocityAfter,
    solidCells,
  };
};

const particleMomentum = (particles: readonly ExchangeParticle[]): [number, number] => [
  mass * particles.reduce((sum, particle) => sum + particle.vx, 0),
  mass * particles.reduce((sum, particle) => sum + particle.vy, 0),
];

const total = (values: Float64Array): number => values.reduce((sum, value) => sum + value, 0);

beforeAll(() => {
  expect(typeof (globalThis as { Float16Array?: unknown }).Float16Array).toBe('function');
});

afterEach(() => {
  for (const resource of owned.splice(0).reverse()) {
    resource.destroy();
  }

  expect(errors.splice(0)).toEqual([]);
});

test('one exchange step moves exactly the integer momentum the fluid receives and matches the CPU reference', async () => {
  const result = await run({ size: 16, steps: 1, dt: 1 / 30 });

  expect(result.integerCheck!.expected).not.toBe(0);
  expect(result.integerCheck!.gpu).toBeCloseTo(result.integerCheck!.expected, 4);
  expect(result.finalParticles.length).toBe(256);

  for (const [index, particle] of result.finalParticles.entries()) {
    const expected = result.reference[index]!;

    expect(particle.vx).toBeCloseTo(expected.vx, 2);
    expect(particle.vy).toBeCloseTo(expected.vy, 2);
    expect(particle.carried[0]).toBeCloseTo(expected.carried[0], 3);
    expect(particle.carried[1]).toBeCloseTo(expected.carried[1], 3);
  }

  for (let cell = 0; cell < 256; cell++) {
    expect(Math.abs(result.finalFluid.u[cell]! - result.referenceFluid.u[cell]!)).toBeLessThan(5e-3);
    expect(Math.abs(result.finalFluid.v[cell]! - result.referenceFluid.v[cell]!)).toBeLessThan(5e-3);
    expect(Math.abs(result.finalFluid.scalars[0][cell]! - result.referenceFluid.scalars[0][cell]!)).toBeLessThan(2e-3);
  }
});

test('particle plus fluid momentum, heat and smoke totals stay constant across exchange steps without projection', async () => {
  const result = await run({ size: 16, steps: 6, dt: 1 / 30 });
  const before = [...fluidMomentum(result.grid, result.initialFluid, 1), ...particleMomentum(result.initialParticles)];
  const after = [...fluidMomentum(result.grid, result.finalFluid, 1), ...particleMomentum(result.finalParticles)];
  const scale = result.finalFluid.u.reduce((sum, value) => sum + Math.abs(value), 0);

  // Face values are RGBA16F, so published totals agree to half-float rounding of the faces.
  expect(Math.abs(after[0]! + after[2]! - (before[0]! + before[2]!))).toBeLessThan(2e-3 * scale);
  expect(Math.abs(after[1]! + after[3]! - (before[1]! + before[3]!))).toBeLessThan(2e-3 * scale);
  const carried = (particles: readonly ExchangeParticle[], channel: 0 | 1): number =>
    particles.reduce((sum, particle) => sum + particle.carried[channel], 0);
  const cellArea = 1;

  for (const channel of [0, 1] as const) {
    const fluidBefore = total(result.initialFluid.scalars[channel]) * cellArea;
    const fluidAfter = total(result.finalFluid.scalars[channel]) * cellArea;

    // The conversion to RGBA16F may round toward zero, which costs at most one half-float ulp per cell and publication.
    const bound = 6 * 256 * 2 ** -10 * Math.max(...result.finalFluid.scalars[channel]);

    expect(
      Math.abs(fluidAfter + carried(result.finalParticles, channel) - (fluidBefore + carried(result.initialParticles, channel))),
    ).toBeLessThan(bound);
    expect(fluidAfter).toBeGreaterThan(fluidBefore);
  }

  expect(Math.abs(after[2]! - before[2]!)).toBeGreaterThan(1e-3);
});

test('solid faces and cells never receive exchange and the solid share stays out of the fluid', async () => {
  const result = await run({ size: 16, steps: 3, dt: 1 / 30, solid: true });
  const size = 16;
  let changed = 0;

  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const cell = j * size + i;
      const solidFace = (x: number, y: number): boolean => x >= size || y >= size || result.solidCells[y * size + x] === 1;

      if (solidFace(i, j) || solidFace(i + 1, j)) {
        expect(result.velocityAfter[cell * 4]! + 0).toBe(result.velocityBefore[cell * 4]! + 0);
      }

      if (solidFace(i, j) || solidFace(i, j + 1)) {
        expect(result.velocityAfter[cell * 4 + 1]! + 0).toBe(result.velocityBefore[cell * 4 + 1]! + 0);
      }

      if (result.solidCells[cell] === 1) {
        expect(result.finalFluid.scalars[1][cell]).toBe(result.initialFluid.scalars[1][cell]);
      }

      changed += result.velocityAfter[cell * 4] === result.velocityBefore[cell * 4] ? 0 : 1;
    }
  }

  expect(changed).toBeGreaterThan(50);

  for (const [index, particle] of result.finalParticles.entries()) {
    expect(particle.vx).toBeCloseTo(result.reference[index]!.vx, 1);
  }
});

test('resolution and timestep sweep agrees with the reference and conserves momentum at every setting', async () => {
  for (const size of [16, 32, 64]) {
    for (const [steps, dt] of [
      [1, 0.12],
      [4, 0.03],
      [12, 0.01],
    ] as const) {
      const result = await run({ size, steps, dt });
      const before = fluidMomentum(result.grid, result.initialFluid, 1)[0] + particleMomentum(result.initialParticles)[0];
      const after = fluidMomentum(result.grid, result.finalFluid, 1)[0] + particleMomentum(result.finalParticles)[0];
      const scale = result.finalFluid.u.reduce((sum, value) => sum + Math.abs(value), 0) * (domain / size) ** 2;

      expect(Math.abs(after - before)).toBeLessThan(3e-3 * Math.max(scale, 1));

      for (const [index, particle] of result.finalParticles.entries()) {
        expect(Math.abs(particle.vx - result.reference[index]!.vx)).toBeLessThan(0.1);
      }
    }
  }
});
