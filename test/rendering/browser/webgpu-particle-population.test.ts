import { Color, Time } from '@codexo/exojs';
import { DataTexture, RenderTexture, ShaderFilter, TextureFormat } from '@codexo/exojs/rendering';

import { materializeRendererBindings } from '#extensions/materialize';

import { GpuParticleProgram } from '../../../packages/exojs-particles/src/GpuParticleProgram';
import { CurlNoise } from '../../../packages/exojs-particles/src/modules/CurlNoise';
import { ParticleRenderOutput } from '../../../packages/exojs-particles/src/ParticleRenderOutput';
import { particlesExtension } from '../../../packages/exojs-particles/src/particlesExtension';
import { ParticleSystem } from '../../../packages/exojs-particles/src/ParticleSystem';
import { GpuTrailParticles } from '../../../packages/exojs-particles/src/renderModes/GpuTrailParticles';
import { QuadParticles } from '../../../packages/exojs-particles/src/renderModes/QuadParticles';
import { GpuParticleEffectLayerType } from '../../../packages/exojs-vfx/src/composition/GpuParticleEffectLayerType';
import { VisualEffect } from '../../../packages/exojs-vfx/src/composition/VisualEffect';
import { VisualEffectInstance } from '../../../packages/exojs-vfx/src/composition/VisualEffectInstance';
import { GpuField } from '../../../packages/exojs-vfx/src/GpuField';
import seedFragment from '../fixtures/vfx-seed.frag';
import seedWgsl from '../fixtures/vfx-seed.wgsl';
import { createWebGpuTestBackend } from './_backendSetup';

const systems: ParticleSystem[] = [];
let device: GPUDevice;
const errors: string[] = [];

const make = (program: GpuParticleProgram, capacity = 128): ParticleSystem => {
  const system = new ParticleSystem({ gpuProgram: program, capacity, device });

  systems.push(system);

  return system;
};

const tick = (system: ParticleSystem, dt: number): void => {
  system.update(Time.seconds(dt));
};

const live = (
  bytes: ArrayBuffer,
): Array<{
  slot: number;
  generation: number;
  stage: number;
  depth: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  parentSlot: number;
  parentGeneration: number;
}> => {
  const floats = new Float32Array(bytes);
  const words = new Uint32Array(bytes);
  const values = [];

  for (let base = 0; base < words.length; base += 20) {
    if (words[base + 15] !== 0) {
      values.push({
        slot: words[base + 19]!,
        generation: words[base + 13]!,
        stage: words[base + 12]!,
        depth: words[base + 14]!,
        x: floats[base]!,
        y: floats[base + 1]!,
        vx: floats[base + 2]!,
        vy: floats[base + 3]!,
        parentSlot: words[base + 17]!,
        parentGeneration: words[base + 18]!,
      });
    }
  }

  return values;
};

beforeAll(async () => {
  const adapter = await navigator.gpu.requestAdapter();

  expect(adapter, 'A real WebGPU adapter is required for allocator qualification.').not.toBeNull();
  device = await adapter!.requestDevice();
  device.addEventListener('uncapturederror', event => {
    errors.push(event.error.message);
  });
});
afterEach(async () => {
  await device.queue.onSubmittedWorkDone();

  for (const system of systems) {
    system.destroy();
  }

  systems.length = 0;
  expect(errors.splice(0)).toEqual([]);
});
afterAll(() => {
  device.destroy();
});

test('device allocation, exact capacity, lifetime recycling and indirect counts agree independently', async () => {
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 0.25, velocityX: 4 }] }), 129);

  system.emitGpu(129, { x: 10, seed: 0xffffffff });
  tick(system, 0);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 129, free: 0, born: 129 });
  const first = live((await system.gpuPopulation!.readState()).particles);

  expect(new Set(first.map(p => p.slot)).size).toBe(129);
  expect(first.every(p => p.generation === 1)).toBe(true);
  system.emitGpu(129);
  tick(system, 0.125);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 129, free: 0, droppedAllocations: 129 });
  const advanced = live((await system.gpuPopulation!.readState()).particles);

  expect(advanced.every(p => Math.abs(p.x - 10.5) < 1e-6)).toBe(true);
  tick(system, 0.125);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 0, free: 129, died: 129 });
  system.emitGpu(5);
  tick(system, 0);
  const recycled = await system.gpuPopulation!.readState();

  expect(live(recycled.particles).every(p => p.generation === 2)).toBe(true);
  expect(new Uint32Array(recycled.arena)[17]).toBe(5);
  expect(system._storage.capacity).toBe(1);
  expect(system.lastUploadCount).toBe(1);
});

test('one step places 256 emitter commands at their own positions in one population', async () => {
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 10 }] }), 1024);

  for (let emitter = 0; emitter < 256; emitter++) {
    system.emitGpu(1 + (emitter % 3), { x: emitter * 10, y: -emitter, seed: emitter });
  }

  expect(() => system.emitGpu(1)).toThrow('per-step command');
  tick(system, 0);
  const expected = Array.from({ length: 256 }, (_, emitter) => 1 + (emitter % 3)).reduce((sum, count) => sum + count, 0);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: expected, born: expected });
  const particles = live((await system.gpuPopulation!.readState()).particles);
  const perEmitter = new Map<number, number>();

  for (const particle of particles) {
    const emitter = Math.round(particle.x / 10);
    expect(particle.y).toBeCloseTo(-emitter, 4);
    perEmitter.set(emitter, (perEmitter.get(emitter) ?? 0) + 1);
  }

  expect([...perEmitter].every(([emitter, count]) => count === 1 + (emitter % 3))).toBe(true);
  expect(system.lastUploadBytes).toBeLessThan(9000);
});

test('occupancy collision blocks each axis, reflects with restitution and fires collision events', async () => {
  const backend = await createWebGpuTestBackend(64);
  const resources: Array<{ destroy(): void }> = [];
  backend.device.pushErrorScope('validation');
  materializeRendererBindings(backend, particlesExtension.renderers!);
  const occupancy = new GpuField({ width: 4, height: 4, bounds: { x: 0, y: 0, width: 64, height: 64 } });
  const data = new Float32Array(4 * 4 * 4);

  // Column 2 and row 3 are solid.
  for (let index = 0; index < 16; index++) {
    data[index * 4] = index % 4 === 2 || index >> 2 === 3 ? 1 : 0;
  }

  const texture = new DataTexture({ width: 4, height: 4, format: TextureFormat.Rgba32F, data });
  const input = new RenderTexture(1, 1, { format: TextureFormat.Rgba16F });
  const filter = new ShaderFilter({ glsl: { fragment: seedFragment }, wgsl: seedWgsl, uniforms: { uData: texture } });
  const system = new ParticleSystem({
    capacity: 16,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10, events: [{ on: 'collision', stage: 1 }] }, { lifetime: 10 }] }),
  });
  resources.push(occupancy, texture, input, filter, system);

  try {
    system.render(backend);
    backend.flush();
    occupancy.prepare(backend);
    filter.apply(backend, input, occupancy.writeTexture);
    occupancy.swap();
    system.setGpuFields({ collision: occupancy, collisionRestitution: 2 });
    expect(() => tick(system, 0)).toThrow(RangeError);
    system.setGpuFields({ collision: occupancy, collisionRestitution: 0.5 });
    system.emitGpu(1, { x: 24, y: 8, velocityX: 40 });
    system.emitGpu(1, { x: 8, y: 40, velocityY: 40 });
    tick(system, 0);
    tick(system, 0.25);
    const parents = live((await system.gpuPopulation!.readState()).particles).filter(p => p.stage === 0);
    const wall = parents.find(p => p.y < 20)!;
    const floor = parents.find(p => p.y > 20)!;
    expect([wall.x, wall.y, wall.vx, wall.vy]).toEqual([24, 8, -20, 0]);
    expect([floor.x, floor.y, floor.vx, floor.vy]).toEqual([8, 40, 0, -20]);
    expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 4, events: 2 });
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    for (const resource of resources) {
      resource.destroy();
    }

    backend.destroy();
  }
});

test('shape emission samples covered texels by weight and expires uncovered particles unseen', async () => {
  const backend = await createWebGpuTestBackend(64);
  const resources: Array<{ destroy(): void }> = [];
  backend.device.pushErrorScope('validation');
  materializeRendererBindings(backend, particlesExtension.renderers!);
  const shape = new GpuField({ width: 4, height: 4, bounds: { x: 100, y: 0, width: 64, height: 64 } });
  const data = new Float32Array(4 * 4 * 4);

  // Full weight in texel (1, 2), a quarter in texel (3, 0).
  data[(2 * 4 + 1) * 4] = 1;
  data[3 * 4] = 0.25;
  const texture = new DataTexture({ width: 4, height: 4, format: TextureFormat.Rgba32F, data });
  const input = new RenderTexture(1, 1, { format: TextureFormat.Rgba16F });
  const filter = new ShaderFilter({ glsl: { fragment: seedFragment }, wgsl: seedWgsl, uniforms: { uData: texture } });
  const system = new ParticleSystem({
    capacity: 4096,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10, events: [{ on: 'death', stage: 0 }] }] }),
  });
  resources.push(shape, texture, input, filter, system);

  try {
    system.render(backend);
    backend.flush();
    shape.prepare(backend);
    filter.apply(backend, input, shape.writeTexture);
    shape.swap();
    system.setGpuFields({ shape });
    system.emitGpu(2000, { fromShape: true, x: 1, y: -1, seed: 9 });
    tick(system, 0);
    const particles = live((await system.gpuPopulation!.readState()).particles);
    // Uncovered particles stay at the command offset with zero scale.
    const visible = particles.filter(p => p.x !== 1 || p.y !== -1);
    const inFull = visible.filter(p => p.x >= 117 && p.x < 133 && p.y >= 31 && p.y < 47).length;
    const inQuarter = visible.filter(p => p.x >= 149 && p.x < 165 && p.y >= -1 && p.y < 15).length;
    const diagnostics = await system.readGpuDiagnostics();

    expect(inFull + inQuarter).toBe(visible.length);
    expect(inQuarter / inFull).toBeGreaterThan(0.17);
    expect(inQuarter / inFull).toBeLessThan(0.33);
    expect(visible.length + diagnostics.uncoveredShapeSamples).toBe(2000);
    // Acceptance per attempt is 1.25 / 16, so about (1 - 0.078)^32 = 7% of particles find nothing.
    expect(diagnostics.uncoveredShapeSamples).toBeGreaterThan(60);
    expect(diagnostics.uncoveredShapeSamples).toBeLessThan(250);
    tick(system, 1 / 60);
    expect(await system.readGpuDiagnostics()).toMatchObject({ alive: visible.length, events: 0, uncoveredShapeSamples: 0 });
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    for (const resource of resources) {
      resource.destroy();
    }

    backend.destroy();
  }
});

test('populations share a compiled specialization only while one of them is alive', () => {
  const program = new GpuParticleProgram({ stages: [{ lifetime: 1 }] });
  const shared = (system: ParticleSystem): unknown => (system.gpuPopulation as unknown as { _shared: unknown })._shared;
  const first = make(program, 8);
  const second = make(program, 16);
  tick(first, 0);
  tick(second, 0);
  const specialization = shared(first);

  expect(shared(second)).toBe(specialization);
  first.destroy();
  const third = make(program, 8);
  tick(third, 0);
  expect(shared(third)).toBe(specialization);
  second.destroy();
  third.destroy();
  const fourth = make(program, 8);
  tick(fourth, 0);
  expect(shared(fourth)).not.toBe(specialization);
});

test('GPU events inherit snapshots even when source slots are recycled before children render', async () => {
  const program = new GpuParticleProgram({
    attributes: { temperature: 'f32', material: 'u32' } as const,
    stages: [
      {
        lifetime: 0.5,
        velocityX: 8,
        attributes: { temperature: 1200, material: 0xffffffff },
        events: [{ on: 'death', stage: 1, count: 2, inheritVelocity: 0.5, inheritAttributes: ['temperature', 'material'] }],
      },
      { lifetime: 1, attributes: { temperature: 0, material: 0 } },
    ],
  });
  const system = make(program, 16);

  system.emitGpu(4, { x: 2 });
  tick(system, 0);
  tick(system, 0.5);
  const state = await system.gpuPopulation!.readState();
  const children = live(state.particles);
  const attributeWords = new Uint32Array(state.attributes);
  const attributeFloats = new Float32Array(state.attributes);

  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 8, free: 8, died: 4, events: 4, born: 8 });
  expect(children.every(p => p.stage === 1 && p.depth === 1 && p.parentGeneration === 1 && p.x === 6 && p.vx === 4)).toBe(true);

  for (const child of children) {
    expect(attributeWords[child.slot * 2]).toBe(0xffffffff);
    expect(attributeFloats[child.slot * 2 + 1]).toBe(1200);
  }
});

test('event queues, allocation capacity and recursive depth remain bounded', async () => {
  const system = make(
    new GpuParticleProgram({ eventCapacity: 2, maxDepth: 1, stages: [{ lifetime: 0.5, events: [{ on: 'death', stage: 0, count: 32 }] }] }),
    16,
  );

  system.emitGpu(16);
  tick(system, 0);
  tick(system, 0.5);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 16, free: 0, events: 2, droppedEvents: 14, droppedAllocations: 48 });
  tick(system, 0.5);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 0, free: 16, depthLimitedEvents: 16 });
});

test('sparse births, interval events and collision events produce independent bounded children', async () => {
  const system = make(
    new GpuParticleProgram({
      stages: [
        {
          lifetime: 2,
          velocityY: -10,
          plane: { normalX: 0, normalY: 1, offset: 0, restitution: 1 },
          events: [
            { on: 'birth', stage: 1 },
            { on: 'collision', stage: 1 },
            { on: 'periodic', interval: 0.1, stage: 1 },
          ],
        },
        { lifetime: 10 },
      ],
    }),
    10000,
  );

  system.emitGpu(1, { y: 1 });
  tick(system, 0);
  tick(system, 0.2);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 5, free: 9995, events: 4 });
  expect(system.lastDispatchCount).toBe(5);
  // The frame header only; this step queued no emission commands.
  expect(system.lastUploadBytes).toBe(288);
});

test('clear cancels pending commands and inspections while preserving slot generations', async () => {
  const program = new GpuParticleProgram({ stages: [{ lifetime: 1 }] });
  const system = make(program, 4);
  const other = make(program, 4);

  system.emitGpu(4);
  other.emitGpu(1);
  tick(system, 0);
  tick(other, 0);
  const pending = system.readGpuDiagnostics();

  system.clearParticles();
  await expect(pending).rejects.toThrow('cancelled');
  system.emitGpu(4);
  tick(system, 0);
  expect(live((await system.gpuPopulation!.readState()).particles).every(p => p.generation === 2)).toBe(true);
  expect(await other.readGpuDiagnostics()).toMatchObject({ alive: 1, free: 3 });
});

test('native rendering consumes GPU indirect counts and live scalar/velocity field publications', async () => {
  const backend = await createWebGpuTestBackend(64);
  const resources: Array<{ destroy(): void }> = [];
  backend.device.pushErrorScope('validation');
  materializeRendererBindings(backend, particlesExtension.renderers!);
  const velocity = new GpuField({
    width: 4,
    height: 4,
    bounds: { x: 0, y: 0, width: 64, height: 64 },
    layout: 'staggered',
    units: 'domain-per-second',
  });
  const scalars = new GpuField({ width: 4, height: 4, bounds: { x: 0, y: 0, width: 64, height: 64 } });
  resources.push(velocity, scalars);

  const seed = (field: GpuField, values: readonly number[]): void => {
    field.prepare(backend);
    const data = new Float32Array(4 * 4 * 4);

    for (let index = 0; index < 16; index++) {
      data.set(values, index * 4);
    }

    const texture = new DataTexture({ width: 4, height: 4, format: TextureFormat.Rgba32F, data });
    const input = new RenderTexture(1, 1, { format: TextureFormat.Rgba16F });
    const filter = new ShaderFilter({ glsl: { fragment: seedFragment }, wgsl: seedWgsl, uniforms: { uData: texture } });
    resources.push(texture, input, filter);
    filter.apply(backend, input, field.writeTexture);
    field.swap();
  };

  const system = new ParticleSystem({
    capacity: 64,
    gpuProgram: new GpuParticleProgram({
      attributes: { density: 'f32', temperature: 'f32' },
      stages: [{ lifetime: 10, scaleX: 16, scaleY: 16, color: 0xff0000ff }],
    }),
  });
  resources.push(system);
  const target = new RenderTexture(64, 64);
  resources.push(target);

  try {
    system.render(backend);
    backend.flush();
    seed(velocity, [8, 0, 0, 0]);
    seed(scalars, [2, 900, 0, 0]);
    system.setGpuFields({ velocity, scalars, densityAttribute: 'density', temperatureAttribute: 'temperature', velocityInfluence: 1 });
    system.emitGpu(1, { x: 32, y: 32 });
    tick(system, 0);
    tick(system, 0.25);
    const state = await system.gpuPopulation!.readState();
    const particle = live(state.particles)[0]!;
    expect(particle.vx).toBeCloseTo(8 * (1 - Math.exp(-0.25)), 5);
    expect(new Float32Array(state.attributes)[particle.slot * 2]).toBe(2);
    expect(new Float32Array(state.attributes)[particle.slot * 2 + 1]).toBe(900);
    seed(scalars, [4, 600, 0, 0]);
    tick(system, 0);
    const changed = await system.gpuPopulation!.readState();
    expect(new Float32Array(changed.attributes)[particle.slot * 2]).toBe(4);
    backend.setRenderTarget(target);
    backend.clear(Color.black);
    system.render(backend);
    backend.flush();
    const pixel = await backend.readPixels(target, 32, 32, 1, 1);
    expect(pixel[0]).toBeGreaterThan(240);
    expect(pixel[1]).toBeLessThan(5);
    expect(pixel[2]).toBeLessThan(5);
    expect(await backend.device.popErrorScope()).toBeNull();
    system.destroy();
    expect(velocity.destroyed).toBe(false);
    expect(scalars.destroyed).toBe(false);
  } finally {
    backend.setRenderTarget(null);

    for (const resource of resources.reverse()) {
      resource.destroy();
    }

    backend.destroy();
  }
});

test('pooled effect layers emit every instance into one world-space population', async () => {
  const stages = [{ lifetime: 10 }];
  const pool = new ParticleSystem({ capacity: 256, simulationSpace: 'world', device, gpuProgram: new GpuParticleProgram({ stages }) });
  systems.push(pool);
  const effect = (programStages: typeof stages): VisualEffect =>
    new VisualEffect({
      id: 'pooled-burst',
      layerTypes: [new GpuParticleEffectLayerType({ pools: [pool] })],
      timeline: [
        {
          id: 'burst',
          at: 0,
          duration: 0.2,
          position: { x: 32, y: 4 },
          layer: { type: 'gpu-particles', program: { stages: programStages }, emissions: [{ at: 0, count: 3, x: 1 }] },
        },
      ],
    });
  const pooled = effect(stages);
  const instances = [100, 200, 300].map(x => {
    const instance = new VisualEffectInstance(pooled, { seed: x });
    instance.position.set(x, 0);

    return instance;
  });

  try {
    for (const instance of instances) {
      instance.update(0);
    }

    tick(pool, 0);
    const xs = live((await pool.gpuPopulation!.readState()).particles)
      .map(p => [p.x, p.y])
      .sort((a, b) => a[0]! - b[0]!);
    expect(xs).toEqual([...Array(3).fill([133, 4]), ...Array(3).fill([233, 4]), ...Array(3).fill([333, 4])]);
    // A different program keeps a private population; the pool gains nothing.
    const unmatched = new VisualEffectInstance(effect([{ lifetime: 5 }])).update(0);
    expect(unmatched.layer('burst')).toBeInstanceOf(ParticleSystem);
    tick(pool, 0);
    expect(await pool.readGpuDiagnostics()).toMatchObject({ alive: 9 });
    unmatched.destroy();
  } finally {
    for (const instance of instances) {
      instance.destroy();
    }
  }

  expect(pool.destroyed).toBe(false);
});

test('visual effects play scheduled device-owned populations through native rendering', async () => {
  const backend = await createWebGpuTestBackend(64);
  backend.device.pushErrorScope('validation');
  materializeRendererBindings(backend, particlesExtension.renderers!);
  const effect = new VisualEffect({
    id: 'device-burst',
    layerTypes: [new GpuParticleEffectLayerType()],
    timeline: [
      {
        id: 'burst',
        at: 0,
        duration: 0.2,
        position: { x: 32, y: 32 },
        layer: {
          type: 'gpu-particles',
          capacity: 32,
          program: { stages: [{ lifetime: 10, scaleX: 16, scaleY: 16, color: 0xff0000ff }] },
          emissions: [
            { at: 0, count: 3 },
            { at: 0.1, count: 2 },
          ],
        },
      },
    ],
  });
  const instance = new VisualEffectInstance(effect, { seed: 3 });
  const target = new RenderTexture(64, 64);

  try {
    instance.update(0);
    instance.render(backend);
    backend.flush();
    instance.update(1 / 20);
    const burst = instance.layer('burst') as ParticleSystem;
    expect(await burst.readGpuDiagnostics()).toMatchObject({ alive: 3 });
    instance.update(1 / 10);
    expect(await burst.readGpuDiagnostics()).toMatchObject({ alive: 5 });
    backend.setRenderTarget(target);
    backend.clear(Color.black);
    instance.render(backend);
    backend.flush();
    const pixel = await backend.readPixels(target, 32, 32, 1, 1);
    expect(pixel[0]).toBeGreaterThan(240);
    expect(pixel[1]).toBeLessThan(5);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    backend.setRenderTarget(null);
    instance.destroy();
    target.destroy();
    backend.destroy();
  }
});

test('curl stages accelerate like the host CurlNoise module', async () => {
  const curl = { strength: 40, frequency: 0.37, timeScale: 0.8 };
  const points = [
    [3.25, -1.5],
    [17.75, 9.125],
    [-6.5, 22.25],
    [41, -13.75],
  ] as const;
  const dt = 1 / 30;

  for (const [x, y] of points) {
    const host = new ParticleSystem({ capacity: 1, simulation: 'cpu' });
    systems.push(host);
    host.addUpdateModule(new CurlNoise(curl.strength, curl.frequency, curl.timeScale));
    const particle = host.emit()!;
    particle.position.set(x, y);
    particle.velocity.set(0, 0);
    particle.lifetime = 100;
    host.update(Time.seconds(dt));

    const device = make(new GpuParticleProgram({ stages: [{ lifetime: 100, curl }] }), 4);
    device.emitGpu(1, { x, y });
    tick(device, 0);
    tick(device, dt);
    const [state] = live((await device.gpuPopulation!.readState()).particles);
    const floats = new Float32Array((await device.gpuPopulation!.readState()).particles);
    const hostVelocity = [host._storage.velX[0]!, host._storage.velY[0]!];
    const deviceVelocity = [floats[state!.slot * 20 + 2]!, floats[state!.slot * 20 + 3]!];

    expect(Math.hypot(...hostVelocity)).toBeGreaterThan(0.05);
    expect(deviceVelocity[0]).toBeCloseTo(hostVelocity[0]!, 4);
    expect(deviceVelocity[1]).toBeCloseTo(hostVelocity[1]!, 4);
  }
});

test('detached ribbons outlive their particle, retract into the death position and then free the slot', async () => {
  const system = new ParticleSystem({
    device,
    capacity: 4,
    render: new GpuTrailParticles({ points: 4, width: 2, interval: 0.1, detach: true }),
    gpuProgram: new GpuParticleProgram({
      stages: [{ lifetime: 0.4, velocityX: 10, events: [{ on: 'death', stage: 1 }] }, { lifetime: 0.01 }],
    }),
  });
  systems.push(system);
  const segments = 4 * 6;

  const readRibbon = async (): Promise<Float32Array> => {
    const size = segments * 20;
    const staging = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    system.gpuPopulation!.publish();
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(system.gpuPopulation!.trailBuffer, 0, staging, 0, size);
    device.queue.submit([encoder.finish()]);

    try {
      await staging.mapAsync(GPUMapMode.READ);

      return new Float32Array(staging.getMappedRange().slice(0));
    } finally {
      staging.destroy();
    }
  };

  const ribbonLength = (ribbon: Float32Array): number => {
    let minX = Infinity;
    let maxX = -Infinity;

    for (let vertex = 0; vertex < segments; vertex++) {
      minX = Math.min(minX, ribbon[vertex * 5]!);
      maxX = Math.max(maxX, ribbon[vertex * 5]!);
    }

    return maxX - minX;
  };

  system.emitGpu(1);
  tick(system, 0);

  for (let step = 0; step < 4; step++) {
    tick(system, 0.1);
  }

  // Died at x = 4 this step: one death event; the particle lingers for its ribbon beside the new child.
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 2, events: 1 });
  const lingering = live((await system.gpuPopulation!.readState()).particles).find(p => p.stage === 0)!;
  expect(lingering.x).toBeCloseTo(4, 5);
  const full = ribbonLength(await readRibbon());
  expect(full).toBeGreaterThan(2.5);
  tick(system, 0.1);
  tick(system, 0.1);
  const stopped = live((await system.gpuPopulation!.readState()).particles).find(p => p.stage === 0)!;
  expect(stopped.x).toBeCloseTo(4, 5);
  expect(stopped.vx).toBe(0);
  expect(await system.readGpuDiagnostics()).toMatchObject({ events: 0 });
  expect(ribbonLength(await readRibbon())).toBeLessThan(full);
  tick(system, 0.1);
  tick(system, 0.1);
  tick(system, 0.1);
  // The child died one step later and lingers one step longer.
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 1, events: 0 });
  tick(system, 0.1);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 0, free: 4, events: 0 });
});

test('GPU ribbon history follows stable slots through compaction and starts fresh after reuse', async () => {
  const system = new ParticleSystem({
    device,
    capacity: 4,
    render: new GpuTrailParticles({ points: 4, width: 2, interval: 0.1 }),
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 1, velocityX: 10 }] }),
  });
  systems.push(system);
  system.emitGpu(2);
  tick(system, 0);
  tick(system, 0.25);
  tick(system, 0.25);
  const state = await system.gpuPopulation!.readState();
  expect(new Uint32Array(state.arena)[32]).toBe(2 * 4 * 6);

  const readRibbon = async (): Promise<Float32Array> => {
    const size = 2 * 4 * 6 * 20;
    const staging = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    // Direct buffer consumers publish recorded population steps before their own submission.
    system.gpuPopulation!.publish();
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(system.gpuPopulation!.trailBuffer, 0, staging, 0, size);
    device.queue.submit([encoder.finish()]);

    try {
      await staging.mapAsync(GPUMapMode.READ);

      return new Float32Array(staging.getMappedRange().slice(0));
    } finally {
      staging.destroy();
    }
  };

  const ribbons = await readRibbon();
  const positions = Array.from({ length: 48 }, (_, index) => ribbons[index * 5]!);
  expect(Math.min(...positions)).toBe(0);
  expect(Math.max(...positions)).toBe(5);
  expect(
    Array.from(ribbons)
      .filter((_, index) => index % 5 !== 4)
      .every(Number.isFinite),
  ).toBe(true);
  tick(system, 0.5);
  system.emitGpu(2, { x: 100 });
  tick(system, 0);
  const replacement = await readRibbon();
  expect(Array.from({ length: 48 }, (_, index) => replacement[index * 5]!).every(x => x === 100)).toBe(true);
  expect(live((await system.gpuPopulation!.readState()).particles).every(p => p.generation === 2)).toBe(true);
});

test('native quad and ribbon outputs share one renderer and population with independent draw order and ownership', async () => {
  const backend = await createWebGpuTestBackend(64);
  backend.device.pushErrorScope('validation');
  const source = new ParticleSystem({
    capacity: 16,
    device: backend.device,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10, velocityX: 20, scaleX: 4, scaleY: 4, color: 0xff0000ff }] }),
    render: new GpuTrailParticles({ points: 8, interval: 0.1, width: 1 }),
  });
  const output = new ParticleRenderOutput(source, { render: new QuadParticles(), transform: 'node' });
  output.setPosition(20, 0);
  const target = new RenderTexture(64, 64);

  try {
    source.emitGpu(1, { x: 10, y: 32 });
    tick(source, 0);
    tick(source, 0.25);
    const population = source.gpuPopulation;
    const dispatches = source.lastDispatchCount;
    // First attachment to the same explicitly selected device must retain the live population.
    output.render(backend);
    backend.flush();
    expect(source.gpuPopulation).toBe(population);
    expect(backend.rendererRegistry.resolve(source)).toBe(backend.rendererRegistry.resolve(output));
    backend.setRenderTarget(target);
    backend.clear(Color.black);
    source.render(backend);
    output.render(backend);
    backend.flush();
    const quadPixel = await backend.readPixels(target, 35, 32, 1, 1);
    expect(quadPixel[0]).toBeGreaterThan(240);
    expect(source.gpuPopulation).toBe(population);
    expect(source.lastDispatchCount).toBe(dispatches);
    output.destroy();
    expect(source.destroyed).toBe(false);
    expect(await source.readGpuDiagnostics()).toMatchObject({ alive: 1 });
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    output.destroy();
    source.destroy();
    backend.setRenderTarget(null);
    target.destroy();
    backend.destroy();
  }
});

test('independent cohort reference preserves the active/free partition through repeated sparse reuse', async () => {
  const capacity = 37;
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 0.125 }, { lifetime: 0.5 }] }), capacity);
  let cohorts: Array<{ remaining: number; count: number }> = [];

  for (let step = 0; step < 24; step++) {
    const dt = [0.0625, 0.125, 0][step % 3]!;
    const requested = (step * 7 + 11) % capacity;
    const stage = step % 2;
    cohorts = cohorts.map(cohort => ({ ...cohort, remaining: cohort.remaining - dt })).filter(cohort => cohort.remaining > 0);
    const surviving = cohorts.reduce((sum, cohort) => sum + cohort.count, 0);
    const accepted = Math.min(requested, capacity - surviving);
    cohorts.push({ remaining: stage === 0 ? 0.125 : 0.5, count: accepted });
    system.emitGpu(requested, { stage, seed: step });
    tick(system, dt);
    const state = await system.gpuPopulation!.readState();
    const arena = new Uint32Array(state.arena);
    const aliveCount = surviving + accepted;
    expect(arena[0]).toBe(aliveCount);
    expect(arena[2]).toBe(capacity - aliveCount);
    const free = Array.from(arena.subarray(40, 40 + arena[2]!));
    const bank = (step + 1) % 2;
    const activeBase = 40 + capacity * (bank + 1);
    const active = Array.from(arena.subarray(activeBase, activeBase + aliveCount));
    expect(new Set(free).size).toBe(free.length);
    expect(new Set(active).size).toBe(active.length);
    expect(new Set([...free, ...active]).size).toBe(capacity);
    expect(new Set(live(state.particles).map(p => p.slot))).toEqual(new Set(active));
  }
});

test('invalid steps and unavailable field bindings preserve the bounded host command queue for retry', async () => {
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 1 }] }), 4);

  system.emitGpu(4);
  expect(() => tick(system, NaN)).toThrow(RangeError);
  expect(() => system.emitGpu(1)).toThrow('budget');
  tick(system, 0);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 4, born: 4 });
  system.clearParticles();
  system.emitGpu(4);
  system.setGpuFields({ velocityInfluence: 1 });
  expect(() => tick(system, 0)).toThrow('same native WebGPU backend');
  expect(() => system.emitGpu(1)).toThrow('budget');
  system.setGpuFields(null);
  tick(system, 0);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 4, born: 4 });
});

test('absolute particle field sampling validates its own Float32 domain and preserves representable translated sampling', async () => {
  const backend = await createWebGpuTestBackend(64);
  backend.device.pushErrorScope('validation');
  // Such a narrow translated domain is legal for camera-relative field consumers.
  // This particle strategy uploads absolute Float32 origins, so it must reject it locally.
  const field = new GpuField({ width: 4, height: 4, bounds: { x: 1e9, y: 1e9, width: 32, height: 32 } });
  const system = new ParticleSystem({
    capacity: 4,
    gpuProgram: new GpuParticleProgram({ attributes: { density: 'f32', temperature: 'f32' }, stages: [{ lifetime: 10 }] }),
  });
  const values = new Float32Array(64);

  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      values.set([x + 1 + 10 * (y + 1), 100 + 2 * x + 3 * y, 0, 0], (y * 4 + x) * 4);
    }
  }

  const data = new DataTexture({ width: 4, height: 4, format: TextureFormat.Rgba32F, data: values });
  const input = new RenderTexture(1, 1, { format: TextureFormat.Rgba16F });
  const seed = new ShaderFilter({ glsl: { fragment: seedFragment }, wgsl: seedWgsl, uniforms: { uData: data } });

  try {
    system.prepareParticleBackend(backend);
    system.setGpuFields({ scalars: field, densityAttribute: 'density', temperatureAttribute: 'temperature' });
    system.emitGpu(4, { x: 1e9 + 64, y: 1e9 + 64 });
    expect(() => tick(system, 0)).toThrow('Particle field domain');
    expect(() => system.emitGpu(1)).toThrow('budget');
    field.setBounds({ x: 0, y: 0, width: 1e-40, height: 1e-40 });
    expect(() => tick(system, 0)).toThrow('positive normal extents');
    expect(() => system.emitGpu(1)).toThrow('budget');
    field.setBounds({ x: 1e9, y: 1e9, width: 256, height: 256 });
    field.prepare(backend);
    seed.apply(backend, input, field.writeTexture);
    field.swap();
    tick(system, 0);
    tick(system, 0);
    const state = await system.gpuPopulation!.readState();
    const attributes = new Float32Array(state.attributes);

    expect(live(state.particles)).toHaveLength(4);

    for (const particle of live(state.particles)) {
      expect(particle.x).toBe(1e9 + 64);
      expect(particle.y).toBe(1e9 + 64);
      // u=v=1/4 -> centered texel index (1/2,1/2), independently bilinearly interpolated.
      expect(attributes[particle.slot * 2]).toBe(16.5);
      expect(attributes[particle.slot * 2 + 1]).toBe(102.5);
    }

    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    system.destroy();
    seed.destroy();
    input.destroy();
    data.destroy();
    field.destroy();
    backend.destroy();
  }
});
