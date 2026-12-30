import { Time } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';

import { GpuParticleAdaptation } from '../../../packages/exojs-particles/src/GpuParticleAdaptation';
import { GpuParticleProgram } from '../../../packages/exojs-particles/src/GpuParticleProgram';
import { ParticleSystem } from '../../../packages/exojs-particles/src/ParticleSystem';
import { GpuField } from '../../../packages/exojs-vfx/src/GpuField';

const systems: ParticleSystem[] = [];
const errors: string[] = [];
let device: GPUDevice;

const make = (program: GpuParticleProgram, adaptation: GpuParticleAdaptation, capacity = 512): ParticleSystem => {
  const system = new ParticleSystem({ gpuProgram: program, gpuAdaptation: adaptation, capacity, device });

  systems.push(system);

  return system;
};

const tick = (system: ParticleSystem, dt: number): void => {
  system.update(Time.seconds(dt));
};

const settle = async (adaptation: GpuParticleAdaptation, measurements = adaptation.stats.measurements + 1): Promise<void> => {
  for (let attempt = 0; attempt < 200 && adaptation.stats.measurements < measurements; attempt++) {
    await device.queue.onSubmittedWorkDone();
    await new Promise(resolve => setTimeout(resolve, 0));
  }

  expect(adaptation.stats.measurements).toBeGreaterThanOrEqual(measurements);
};

const live = async (system: ParticleSystem): Promise<Array<{ x: number; y: number; sx: number; sy: number }>> => {
  const bytes = (await system.gpuPopulation!.readState()).particles;
  const floats = new Float32Array(bytes);
  const words = new Uint32Array(bytes);
  const values = [];

  for (let base = 0; base < words.length; base += 20) {
    if (words[base + 15] !== 0) {
      values.push({ x: floats[base]!, y: floats[base + 1]!, sx: floats[base + 4]!, sy: floats[base + 5]! });
    }
  }

  return values;
};

beforeAll(async () => {
  const adapter = await navigator.gpu.requestAdapter();

  expect(adapter).not.toBeNull();
  device = await adapter!.requestDevice();
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
});
afterEach(async () => {
  await device.queue.onSubmittedWorkDone();

  for (const system of systems) {
    system.destroy();
  }

  systems.length = 0;
  expect(errors.splice(0)).toEqual([]);
});
afterAll(() => device.destroy());

test('the device extent equals the closed-form box of the live positions grown by their quad radius', async () => {
  const adaptation = new GpuParticleAdaptation();
  const system = make(
    new GpuParticleProgram({ stages: [{ lifetime: 100, x: [-30, 30], y: [-5, 5], scaleX: [1, 3], scaleY: 2 }] }),
    adaptation,
  );

  system.emitGpu(300, { x: 10, y: 20, seed: 3 });
  tick(system, 0);
  await settle(adaptation);
  const particles = await live(system);
  const quad = Math.max(...Array.from(system.vertices, Math.abs));
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

  for (const p of particles) {
    const radius = Math.hypot(p.sx, p.sy) * quad;

    box.minX = Math.min(box.minX, p.x - radius);
    box.minY = Math.min(box.minY, p.y - radius);
    box.maxX = Math.max(box.maxX, p.x + radius);
    box.maxY = Math.max(box.maxY, p.y + radius);
  }

  const bounds = adaptation.bounds!;

  expect(particles).toHaveLength(300);
  // Provable bound = measured box plus the stage offset and the spawn radius margin, never less.
  expect(bounds.minX).toBeLessThanOrEqual(box.minX);
  expect(bounds.maxY).toBeGreaterThanOrEqual(box.maxY);
  expect(box.minX - bounds.minX).toBeLessThan(40);
  expect(bounds.maxX - box.maxX).toBeLessThan(40);
});

test('the provable bound contains every live particle while the emitter and the population move', async () => {
  const adaptation = new GpuParticleAdaptation();
  const system = make(
    new GpuParticleProgram({
      stages: [{ lifetime: 3, velocityX: [-80, 80], velocityY: [-80, 80], accelerationY: 40, drag: 0.2, curl: { strength: 30 } }],
    }),
    adaptation,
  );

  expect(adaptation.bounds).toBeNull();
  let checked = 0;

  for (let step = 0; step < 40; step++) {
    system.emitGpu(8, { x: step * 15, y: Math.sin(step) * 50, velocityX: 120, seed: step });
    tick(system, 1 / 30);

    const bounds = adaptation.bounds;

    if (bounds !== null) {
      for (const p of await live(system)) {
        expect(p.x).toBeGreaterThanOrEqual(bounds.minX);
        expect(p.x).toBeLessThanOrEqual(bounds.maxX);
        expect(p.y).toBeGreaterThanOrEqual(bounds.minY);
        expect(p.y).toBeLessThanOrEqual(bounds.maxY);
        checked++;
      }
    }

    await device.queue.onSubmittedWorkDone();
  }

  expect(adaptation.stats.measurements).toBeGreaterThan(0);
  expect(checked).toBeGreaterThan(100);
});

test('motion the program cannot bound leaves the bound unknown unless the caller declares one', async () => {
  const plane = new GpuParticleProgram({ stages: [{ lifetime: 5, velocityY: 10, plane: { normalX: 0, normalY: -1, offset: -100 } }] });
  const adaptation = new GpuParticleAdaptation();
  const system = make(plane, adaptation);

  system.emitGpu(4);
  tick(system, 0.1);
  await settle(adaptation);
  expect(adaptation.bounds).toBeNull();

  const declared = new GpuParticleAdaptation({ bounds: { x: -5, y: -6, width: 10, height: 12 } });

  make(plane, declared);
  expect(declared.bounds).toEqual({ minX: -5, minY: -6, maxX: 5, maxY: 6 });
});

test('clearing particles preserves the unknown bound while a velocity field is still bound', () => {
  const adaptation = new GpuParticleAdaptation({ cull: true });
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 100 }] }), adaptation);
  const velocity = new GpuField({ width: 8, height: 8, units: 'domain-per-second' });

  try {
    tick(system, 0);
    system.setGpuFields({ velocity });
    system.clearParticles();
    expect(adaptation.bounds).toBeNull();

    system.setGpuFields(null);
    system.clearParticles();
    expect(adaptation.bounds?.minX).toBe(Infinity);
  } finally {
    system.setGpuFields(null);
    velocity.destroy();
  }
});

test('a population outside every view runs at a reduced rate and catches up with the accumulated time', async () => {
  const adaptation = new GpuParticleAdaptation({ hidden: { interval: 0.25, maxCatchUp: 0.5, emission: 0.5 } });
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 100, velocityX: 10 }] }), adaptation);
  const far = new Rectangle(5000, 5000, 100, 100);
  const near = new Rectangle(-50, -50, 400, 400);

  system.emitGpu(1);
  tick(system, 0);
  await settle(adaptation);
  adaptation.observe(far, system, true);
  tick(system, 0.1);
  expect(adaptation.hidden).toBe(true);
  tick(system, 0.1);
  tick(system, 0.1);
  expect(adaptation.stats.skippedSteps).toBe(2);
  expect((await live(system))[0]!.x).toBeCloseTo(3, 4);

  for (let i = 0; i < 10; i++) {
    system.emitGpu(1);
  }

  expect(adaptation.stats.thinnedParticles).toBe(5);
  adaptation.observe(near, system, true);
  tick(system, 0.05);
  expect(adaptation.hidden).toBe(false);
  expect(await live(system)).toHaveLength(6);
  expect(Math.max(...(await live(system)).map(p => p.x))).toBeCloseTo(3.5, 4);
});

test('quality thins emission deterministically', async () => {
  const adaptation = new GpuParticleAdaptation({ quality: 0.25 });
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 100 }] }), adaptation);

  for (let i = 0; i < 8; i++) {
    system.emitGpu(1);
  }

  tick(system, 0);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 2 });
  adaptation.quality = 1;
  system.emitGpu(3);
  tick(system, 0);
  expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 5 });
});

test.each([
  [0.1, 0.5],
  [60, 60],
])('resuming a frozen population bounds the catch-up step with %s seconds elapsed', (delta, expected) => {
  const adaptation = new GpuParticleAdaptation({
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    hidden: { interval: Infinity, maxCatchUp: 0.5 },
  });
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 100 }] }), adaptation);

  adaptation.observe(new Rectangle(100, 100, 10, 10), system, true);
  expect(adaptation.schedule(1)).toBe(-1);
  adaptation.observe(new Rectangle(0, 0, 10, 10), system, true);
  expect(adaptation.schedule(delta)).toBe(expected);
});

test('culling follows the provable bound through the node cull area and restores drawing when it is unknown', async () => {
  const adaptation = new GpuParticleAdaptation({ cull: true });
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 100, velocityX: [-5, 5] }] }), adaptation);

  system.emitGpu(20, { x: 300, y: 200 });
  tick(system, 0);
  expect(system.cullable).toBe(false);
  await settle(adaptation);
  adaptation.observe(new Rectangle(0, 0, 10, 10), system, true);
  const first = system.cullArea!;
  const bounds = adaptation.bounds!;

  expect(system.cullable).toBe(true);
  expect([first.x, first.y, first.right, first.bottom]).toEqual([bounds.minX, bounds.minY, bounds.maxX, bounds.maxY]);
  expect(first.intersectsWith(new Rectangle(0, 0, 10, 10))).toBe(false);
  expect(first.intersectsWith(new Rectangle(290, 190, 20, 20))).toBe(true);
  tick(system, 0.5);
  expect(system.cullArea).not.toBe(first);
  system.clearParticles();
  adaptation.applyCull(system);
  expect(adaptation.bounds!.minX).toBeGreaterThan(bounds.maxX);
});

test('destroying a system with a measurement in flight is clean', async () => {
  const adaptation = new GpuParticleAdaptation();
  const system = make(new GpuParticleProgram({ stages: [{ lifetime: 1 }] }), adaptation);

  system.emitGpu(10);
  tick(system, 0.1);
  system.destroy();
  await device.queue.onSubmittedWorkDone();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(adaptation.bounds).toBeNull();
});
