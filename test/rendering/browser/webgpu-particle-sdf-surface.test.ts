import { Time } from '@codexo/exojs';
import { DataTexture, Mesh, RenderTexture, ShaderFilter, TextureFormat } from '@codexo/exojs/rendering';

import { materializeRendererBindings } from '#extensions/materialize';

import { GpuParticleProgram } from '../../../packages/exojs-particles/src/GpuParticleProgram';
import { particlesExtension } from '../../../packages/exojs-particles/src/particlesExtension';
import { ParticleSystem } from '../../../packages/exojs-particles/src/ParticleSystem';
import { GpuField } from '../../../packages/exojs-vfx/src/GpuField';
import seedFragment from '../fixtures/vfx-seed.frag';
import seedWgsl from '../fixtures/vfx-seed.wgsl';
import { createWebGpuTestBackend } from './_backendSetup';

interface Live {
  stage: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const live = (bytes: ArrayBuffer): Live[] => {
  const floats = new Float32Array(bytes);
  const words = new Uint32Array(bytes);
  const values: Live[] = [];

  for (let base = 0; base < words.length; base += 20) {
    if (words[base + 15] !== 0) {
      values.push({ stage: words[base + 12]!, x: floats[base]!, y: floats[base + 1]!, vx: floats[base + 2]!, vy: floats[base + 3]! });
    }
  }

  return values;
};

/** Barycentric containment, independent of the device sampler. */
const inside = (px: number, py: number, [ax, ay, bx, by, cx, cy]: readonly number[]): boolean => {
  const d = (by! - cy!) * (ax! - cx!) + (cx! - bx!) * (ay! - cy!);
  const u = ((by! - cy!) * (px - cx!) + (cx! - bx!) * (py - cy!)) / d;
  const v = ((cy! - ay!) * (px - cx!) + (ax! - cx!) * (py - cy!)) / d;

  return u >= -1e-4 && v >= -1e-4 && 1 - u - v >= -1e-4;
};

/** A disc of radius 8 at (32, 32) as exact signed distances at the centres of a 32x32 field over 64x64 units. */
const discField = async (
  backend: Awaited<ReturnType<typeof createWebGpuTestBackend>>,
  resources: Array<{ destroy(): void }>,
): Promise<GpuField> => {
  const field = new GpuField({ width: 32, height: 32, bounds: { x: 0, y: 0, width: 64, height: 64 } });
  const data = new Float32Array(32 * 32 * 4);

  for (let row = 0; row < 32; row++) {
    for (let column = 0; column < 32; column++) {
      data[(row * 32 + column) * 4] = Math.hypot(column * 2 + 1 - 32, row * 2 + 1 - 32) - 8;
    }
  }

  const texture = new DataTexture({ width: 32, height: 32, format: TextureFormat.Rgba32F, data });
  const input = new RenderTexture(1, 1, { format: TextureFormat.Rgba16F });
  const filter = new ShaderFilter({ glsl: { fragment: seedFragment }, wgsl: seedWgsl, uniforms: { uData: texture } });
  resources.push(field, texture, input, filter);
  field.prepare(backend);
  filter.apply(backend, input, field.writeTexture);
  field.swap();

  return field;
};

test('distance-field collision stops particles that would tunnel through an obstacle in one step', async () => {
  const backend = await createWebGpuTestBackend(64);
  const resources: Array<{ destroy(): void }> = [];
  backend.device.pushErrorScope('validation');
  materializeRendererBindings(backend, particlesExtension.renderers!);
  const system = new ParticleSystem({
    capacity: 16,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10, events: [{ on: 'collision', stage: 1 }] }, { lifetime: 10 }] }),
  });
  resources.push(system);

  try {
    system.render(backend);
    backend.flush();
    const distance = await discField(backend, resources);
    system.setGpuFields({ distance, collisionIterations: 0 });
    expect(() => system.update(Time.seconds(0))).toThrow(RangeError);
    system.setGpuFields({ distance, collisionRestitution: 0.5 });
    // 100 units per step: both end points lie beyond the disc.
    system.emitGpu(1, { x: 4, y: 32, velocityX: 400 });
    system.emitGpu(1, { x: 32, y: 4, velocityY: 400 });
    system.update(Time.seconds(0));
    system.update(Time.seconds(0.25));
    const parents = live((await system.gpuPopulation!.readState()).particles).filter(p => p.stage === 0);
    const horizontal = parents.find(p => p.y > 31 && p.y < 33)!;
    const vertical = parents.find(p => p.x > 31 && p.x < 33)!;
    // Bilinear distances of a disc sampled every 2 units differ from the exact ones by up to about h^2 / (8 r) per axis.
    expect(Math.abs(horizontal.x - 24)).toBeLessThan(0.15);
    expect(horizontal.vx).toBeCloseTo(-200, 1);
    expect(Math.abs(horizontal.vy)).toBeLessThan(0.5);
    expect(Math.abs(vertical.y - 24)).toBeLessThan(0.15);
    expect(vertical.vy).toBeCloseTo(-200, 1);
    expect(await system.readGpuDiagnostics()).toMatchObject({ alive: 4, events: 2 });
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    for (const resource of resources) {
      resource.destroy();
    }

    backend.destroy();
  }
});

test('a killing distance contact ends the particle and fires its death rule', async () => {
  const backend = await createWebGpuTestBackend(64);
  const resources: Array<{ destroy(): void }> = [];
  backend.device.pushErrorScope('validation');
  materializeRendererBindings(backend, particlesExtension.renderers!);
  const system = new ParticleSystem({
    capacity: 16,
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10, events: [{ on: 'death', stage: 1 }] }, { lifetime: 10 }] }),
  });
  resources.push(system);

  try {
    system.render(backend);
    backend.flush();
    const distance = await discField(backend, resources);
    system.setGpuFields({ distance, collisionResponse: 'kill' });
    system.emitGpu(1, { x: 4, y: 32, velocityX: 400 });
    system.update(Time.seconds(0));
    system.update(Time.seconds(0.25));
    const particles = live((await system.gpuPopulation!.readState()).particles);
    expect(particles.filter(p => p.stage === 0)).toHaveLength(0);
    expect(particles.filter(p => p.stage === 1)).toHaveLength(1);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    for (const resource of resources) {
      resource.destroy();
    }

    backend.destroy();
  }
});

test('surface emission is area-proportional, inside the triangles and follows the node transform', async () => {
  const backend = await createWebGpuTestBackend(64);
  const resources: Array<{ destroy(): void }> = [];
  backend.device.pushErrorScope('validation');
  materializeRendererBindings(backend, particlesExtension.renderers!);
  const corners = [0, 0, 1, 0, 0, 1, 2, 0, 5, 0, 2, 2];
  const system = new ParticleSystem({
    capacity: 4096,
    simulationSpace: 'world',
    gpuProgram: new GpuParticleProgram({ stages: [{ lifetime: 10 }] }),
  });
  const mesh = new Mesh({ vertices: new Float32Array(corners) }).setPosition(100, 50);
  resources.push(system, mesh);

  try {
    system.render(backend);
    backend.flush();
    system.setGpuFields({ surface: { vertices: corners, indices: null } });
    expect(() => system.emitGpu(1, { fromShape: true, fromSurface: true })).toThrow(RangeError);
    system.emitGpu(2000, { fromSurface: true, seed: 3 });
    system.update(Time.seconds(0));
    const plain = live((await system.gpuPopulation!.readState()).particles);
    expect(plain).toHaveLength(2000);
    const first = plain.filter(p => inside(p.x, p.y, corners.slice(0, 6))).length;
    const second = plain.filter(p => inside(p.x, p.y, corners.slice(6, 12))).length;
    expect(first + second).toBe(2000);
    // Areas 0.5 and 3: one binomial standard deviation of the share is about 0.008.
    expect(Math.abs(first / 2000 - 0.5 / 3.5)).toBeLessThan(0.04);

    system.clearParticles();
    system.setGpuFields({ surface: mesh });
    system.emitGpu(200, { fromSurface: true, seed: 4 });
    system.update(Time.seconds(0));
    const moved = live((await system.gpuPopulation!.readState()).particles);
    expect(moved).toHaveLength(200);
    expect(moved.every(p => inside(p.x - 100, p.y - 50, corners.slice(0, 6)) || inside(p.x - 100, p.y - 50, corners.slice(6, 12)))).toBe(
      true,
    );

    // Animated geometry: the next step samples the edited vertices.
    system.clearParticles();
    mesh.vertices.set([0, 0, -4, 0, 0, -4], 0);
    mesh.vertices.set([0, 0, -4, 0, 0, -4], 6);
    system.emitGpu(100, { fromSurface: true, seed: 5 });
    system.update(Time.seconds(0));
    const edited = live((await system.gpuPopulation!.readState()).particles);
    expect(edited.every(p => inside(p.x - 100, p.y - 50, [0, 0, -4, 0, 0, -4]))).toBe(true);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    for (const resource of resources) {
      resource.destroy();
    }

    backend.destroy();
  }
});
