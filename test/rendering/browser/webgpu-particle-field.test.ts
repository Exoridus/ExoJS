import { Time } from '@codexo/exojs';
import { DistortionField, GpuField, GpuParticleProgram, ParticleFieldContribution, ParticleSystem } from '@codexo/exojs/vfx';

import { createWebGpuTestBackend } from './_backendSetup';

test('device particles deposit independent compact kernels in a shared field without readback or aliasing', async () => {
  const backend = await createWebGpuTestBackend(64);
  backend.device.pushErrorScope('validation');
  const field = new GpuField({ width: 64, height: 64, bounds: { x: -32, y: -32, width: 64, height: 64 } });
  const particles = new ParticleSystem({
    capacity: 4096,
    device: backend.device,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10 }] }),
  });
  const contribution = new ParticleFieldContribution(particles, field, { radius: 8, rates: [4, 800, -2, 0] });

  try {
    particles.setPosition(3, -5);
    particles.emitGpu(1, { x: 0.5, y: 0.5 });
    particles.update(Time.seconds(0));
    const before = field.texture;
    expect(contribution.deposit(backend, 0.25)).toBe(true);
    expect(field.texture).not.toBe(before);
    expect(particles.gpuDiagnostics).toBeNull();
    backend.flush();
    const result = await backend.readPixels(field.texture, 0, 0, 64, 64, 'float32');
    const center = (27 * 64 + 35) * 4;
    expect(result[center]).toBe(1);
    expect(result[center + 1]).toBe(200);
    expect(result[center + 2]).toBe(-0.5);
    // At exactly half-radius the independently evaluated kernel is (1 - 1/4)^2.
    expect(result[center + 4 * 4]).toBeCloseTo(0.5625, 3);
    expect(result[center - 4 * 4]).toBeCloseTo(0.5625, 3);
    expect(result[center + 8 * 4]).toBe(0);
    const revision = field.revision;
    expect(contribution.deposit(backend, 0)).toBe(false);
    expect(field.revision).toBe(revision);
    contribution.deposit(backend, 0.25);
    backend.flush();
    const accumulated = await backend.readPixels(field.texture, 0, 0, 64, 64, 'float32');
    expect(accumulated[center]).toBe(2);
    expect(accumulated[center + 1]).toBe(400);
    field.reset(backend);
    particles.clearParticles();
    particles.setPosition(0.5, 0.5).setScale(2).setRotation(90);
    particles.emitGpu(1, { x: 2, y: 0 });
    particles.update(Time.seconds(0));
    contribution.radius = 1;
    contribution.rates = [1, 0, 0, 0];
    contribution.deposit(backend, 1);
    backend.flush();
    const rotated = await backend.readPixels(field.texture, 0, 0, 64, 64, 'float32');
    // Native positive rotation turns local +x toward -y: (2, 0) -> (0, -4).
    expect(rotated[(28 * 64 + 32) * 4]).toBeCloseTo(1, 3);
    expect(rotated[(32 * 64 + 36) * 4]).toBe(0);
    const lastRevision = field.revision;
    particles.setPosition(1e300, 0);
    expect(() => contribution.deposit(backend, 0.1)).toThrow('relative translations');
    expect(field.revision).toBe(lastRevision);
    particles.setPosition(0, 0).setScale(1e38);
    expect(() => contribution.deposit(backend, 0.1)).toThrow('affine terms');
    expect(field.revision).toBe(lastRevision);
    particles.setScale(1);
    field.setBounds({ x: 0, y: 0, width: 1e-40, height: 1 });
    const subnormalRevision = field.revision;
    expect(() => contribution.deposit(backend, 0.1)).toThrow('normal float32 extents');
    expect(field.revision).toBe(subnormalRevision);
    contribution.destroy();
    expect(field.destroyed).toBe(false);
    expect(particles.destroyed).toBe(false);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    contribution.destroy();
    particles.destroy();
    field.destroy();
    backend.destroy();
  }
});

test('particle deposition preserves a narrow domain after a billion-unit world translation', async () => {
  const backend = await createWebGpuTestBackend(32);
  backend.device.pushErrorScope('validation');
  const local = new GpuField({ width: 32, height: 32 });
  const translated = new GpuField({ width: 32, height: 32, bounds: { x: 1e9, y: -1e9, width: 32, height: 32 } });
  const particles = new ParticleSystem({
    capacity: 4,
    device: backend.device,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10 }] }),
  });
  const localDeposit = new ParticleFieldContribution(particles, local, { radius: 3, rates: [2, 0, 0, 0] });
  const translatedDeposit = new ParticleFieldContribution(particles, translated, { radius: 3, rates: [2, 0, 0, 0] });

  try {
    particles.emitGpu(1, { x: 0.5, y: 0.5 });
    particles.update(Time.seconds(0));
    particles.setPosition(16, 16);
    localDeposit.deposit(backend, 0.5);
    particles.setPosition(1e9 + 16, -1e9 + 16);
    translatedDeposit.deposit(backend, 0.5);
    backend.flush();
    const expected = await backend.readPixels(local.texture, 0, 0, 32, 32, 'float32');
    const actual = await backend.readPixels(translated.texture, 0, 0, 32, 32, 'float32');
    expect(actual).toEqual(expected);
    expect(actual[(16 * 32 + 16) * 4]).toBe(1);
    expect(actual[(16 * 32 + 17) * 4]).toBeCloseTo((1 - 1 / 9) ** 2, 3);
    expect(particles.gpuDiagnostics).toBeNull();
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    localDeposit.destroy();
    translatedDeposit.destroy();
    particles.destroy();
    local.destroy();
    translated.destroy();
    backend.destroy();
  }
});

test('dense overlapping deposition stays finite, follows population cancellation and field reset', async () => {
  const backend = await createWebGpuTestBackend(16);
  backend.device.pushErrorScope('validation');
  const field = new GpuField({ width: 16, height: 16 });
  const particles = new ParticleSystem({
    capacity: 4096,
    device: backend.device,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10 }] }),
  });
  const contribution = new ParticleFieldContribution(particles, field, { radius: 1, rates: [4096, 4096, -4096, 4096] });

  try {
    particles.emitGpu(4096, { x: 8.5, y: 8.5 });
    particles.update(Time.seconds(0));

    for (let step = 0; step < 8; step++) {
      contribution.deposit(backend, 1);
    }

    backend.flush();
    const dense = await backend.readPixels(field.texture, 0, 0, 16, 16, 'float32');
    expect(dense.every(Number.isFinite)).toBe(true);
    expect(dense[(8 * 16 + 8) * 4]).toBeGreaterThan(0);
    expect(Math.max(...dense)).toBeLessThan(32768);
    expect(Math.min(...dense)).toBeGreaterThan(-32768);
    field.reset(backend);
    particles.clearParticles();
    contribution.deposit(backend, 1);
    backend.flush();
    const empty = await backend.readPixels(field.texture, 0, 0, 16, 16, 'float32');
    expect(empty.every(value => value === 0)).toBe(true);
    particles.destroy();
    expect(contribution.deposit(backend, 1)).toBe(false);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    contribution.destroy();
    particles.destroy();
    field.destroy();
    backend.destroy();
  }
});

test('snapshot deposits publish only current particles and drive a distortion gradient map', async () => {
  const backend = await createWebGpuTestBackend(64);
  backend.device.pushErrorScope('validation');
  const field = new GpuField({ width: 64, height: 64, bounds: { x: -32, y: -32, width: 64, height: 64 } });
  const particles = new ParticleSystem({
    capacity: 64,
    device: backend.device,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10 }] }),
  });
  const contribution = new ParticleFieldContribution(particles, field, { radius: 8, rates: [2, 0, 0, 0], accumulate: false });
  const distortion = new DistortionField({ width: 64, height: 64, bounds: field.bounds });
  const center = (32 * 64 + 32) * 4;

  try {
    particles.emitGpu(1, { x: 0.5, y: 0.5 });
    particles.update(Time.seconds(0));

    for (let step = 0; step < 2; step++) {
      expect(contribution.deposit(backend, 0.25)).toBe(true);
      backend.flush();
      // Neither scaled by delta nor added to the previous publication.
      expect((await backend.readPixels(field.texture, 0, 0, 64, 64, 'float32'))[center]).toBe(2);
    }

    distortion.setMap(field, { mode: 'gradient', strength: 1 });
    distortion.render(backend);
    backend.flush();
    const displacement = await backend.readPixels(distortion.field.texture, 0, 0, 64, 64, 'float32');
    // d/dx of 2 * (1 - r^2 / 64)^2 at four units right of the particle is -0.375.
    expect(displacement[center + 4 * 4]).toBeCloseTo(-0.375, 1);
    expect(displacement[center - 4 * 4]).toBeCloseTo(0.375, 1);
    expect(displacement[center + 4 * 4 + 1]).toBeCloseTo(0, 3);

    particles.clearParticles();
    particles.update(Time.seconds(0));
    contribution.deposit(backend, 0.25);
    backend.flush();
    expect((await backend.readPixels(field.texture, 0, 0, 64, 64, 'float32'))[center]).toBe(0);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    distortion.destroy();
    contribution.destroy();
    particles.destroy();
    field.destroy();
    backend.destroy();
  }
});

test('velocity deposits land on staggered faces and stage filters keep only their stage', async () => {
  const backend = await createWebGpuTestBackend(64);
  backend.device.pushErrorScope('validation');
  const bounds = { x: -32, y: -32, width: 64, height: 64 };
  const velocity = new GpuField({ width: 64, height: 64, bounds, layout: 'staggered', units: 'domain-per-second' });
  const scalar = new GpuField({ width: 64, height: 64, bounds });
  const particles = new ParticleSystem({
    capacity: 64,
    device: backend.device,
    gpuProgram: new GpuParticleProgram({ exportMotion: true, stages: [{ lifetime: 10, velocityX: 30, velocityY: 20 }, { lifetime: 10 }] }),
  });
  const plain = new ParticleSystem({
    capacity: 4,
    device: backend.device,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 1 }] }),
  });
  const forcing = new ParticleFieldContribution(particles, velocity, {
    mode: 'velocity',
    radius: 8,
    rates: [2, 0, 0, 0],
    accumulate: false,
  });
  const splats = new ParticleFieldContribution(particles, scalar, { stage: 1, radius: 4, rates: [1, 0, 0, 0], accumulate: false });
  const row = 32 * 64;

  try {
    particles.emitGpu(1, { x: 0.5, y: 0.5 });
    particles.emitGpu(1, { x: -15.5, y: 0.5, stage: 1 });
    particles.update(Time.seconds(0));
    expect(forcing.deposit(backend, 1 / 60)).toBe(true);
    expect(splats.deposit(backend, 1 / 60)).toBe(true);
    backend.flush();
    const field = await backend.readPixels(velocity.texture, 0, 0, 64, 64, 'float32');
    // Texel 31 holds the face at x = 0 and texel 32 the face at x = 1: both half a cell from the
    // particle, so a staggered deposit is symmetric where a centered one would peak at texel 32.
    const kernel = (1 - (0.5 / 8) ** 2) ** 2;
    expect(field[(row + 32) * 4]).toBeCloseTo(60 * kernel, 2);
    expect(field[(row + 31) * 4]).toBeCloseTo(field[(row + 32) * 4]!, 4);
    // The same holds vertically for the y component on rows 31 and 32.
    expect(field[(row + 32) * 4 + 1]).toBeCloseTo(40 * kernel, 2);
    expect(field[(row - 64 + 32) * 4 + 1]).toBeCloseTo(field[(row + 32) * 4 + 1]!, 4);
    const deposits = await backend.readPixels(scalar.texture, 0, 0, 64, 64, 'float32');
    expect(deposits[(row + 16) * 4]).toBeCloseTo(1, 3);
    expect(deposits[(row + 32) * 4]).toBe(0);

    plain.emitGpu(1);
    plain.update(Time.seconds(0));
    expect(() => new ParticleFieldContribution(plain, scalar, { stage: 0 }).deposit(backend, 1 / 60)).toThrow('exportMotion');
    expect(() => new ParticleFieldContribution(particles, scalar, { mode: 'velocity' })).toThrow(TypeError);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    forcing.destroy();
    splats.destroy();
    particles.destroy();
    plain.destroy();
    velocity.destroy();
    scalar.destroy();
    backend.destroy();
  }
});
