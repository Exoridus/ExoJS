import { Time } from '@codexo/exojs';
import { Texture } from '@codexo/exojs/rendering';

import { MorphToShape } from '../../../src/vfx/particles/modules/MorphToShape';
import { uploadParticleLookup } from '../../../src/vfx/particles/modules/particleLookup';
import { ShapeSpawn } from '../../../src/vfx/particles/modules/ShapeSpawn';
import { getWgslUniformByteSize } from '../../../src/vfx/particles/modules/WgslContribution';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';
import { ParticleShape } from '../../../src/vfx/particles/sampling/ParticleShape';
import { ShapeCorrespondence } from '../../../src/vfx/particles/sampling/ShapeCorrespondence';

const system = (capacity = 8): ParticleSystem => {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;

  return new ParticleSystem(new Texture(canvas), { capacity, simulation: 'cpu' });
};

const correspondence = (): ShapeCorrespondence =>
  new ShapeCorrespondence(
    new ParticleShape([0, 0, 10, 20], [0x801e14ff, 0xffffffff]),
    new ParticleShape([100, 40, 110, 60], [0xff5a5046, 0xff000000]),
    {
      strategy: 'index',
    },
  );

describe('ShapeSpawn', () => {
  test('progressive boundary emits each sample once with its stable identity and straight-alpha color', () => {
    const shape = new ParticleShape([10, 0, 0, 0, 20, 0, 30, 0], [1, 2, 3, 4]);
    const spawner = new ShapeSpawn(shape, { progress: 0.5, order: 'x', lifetime: 10, scale: 2 });
    const particles = system();
    particles.addSpawnModule(spawner);
    particles.update(Time.seconds(0));
    expect(particles.slotUpperBound).toBe(2);
    expect(Array.from(particles._storage.seed.slice(0, 2))).toEqual([1, 0]);
    expect(Array.from(particles._storage.color.slice(0, 2))).toEqual([2, 1]);
    expect(Array.from(particles._storage.scaleX.slice(0, 2))).toEqual([2, 2]);
    spawner.progress = 1;
    particles.update(Time.seconds(0));
    particles.update(Time.seconds(0));
    expect(particles.slotUpperBound).toBe(4);
    expect(spawner.emittedCount).toBe(4);
    particles.destroy();
  });

  test('capacity and per-step limits retain bounded pending samples and resume after clear', () => {
    const spawner = new ShapeSpawn(new ParticleShape([0, 0, 1, 1, 2, 2]), { maxPerUpdate: 1 });
    const particles = system(2);
    particles.addSpawnModule(spawner);
    particles.update(Time.seconds(0));
    expect(particles.slotUpperBound).toBe(1);
    particles.update(Time.seconds(0));
    particles.update(Time.seconds(0));
    expect(spawner.emittedCount).toBe(2);
    particles.clearParticles();
    particles.update(Time.seconds(0));
    expect(particles._storage.seed[0]).toBe(2);
    spawner.reset();
    particles.clearParticles();
    particles.update(Time.seconds(0));
    expect(particles._storage.seed[0]).toBe(0);
    particles.destroy();
  });
});

describe('MorphToShape', () => {
  test('both endpoints remain exact with dispersion, offsets, color and unrelated initial velocities', () => {
    const mapping = correspondence();
    const morph = new MorphToShape(mapping, { progress: 0, dispersion: 200, seed: 37 });
    morph.sourceOffset.set(-10, 5);
    morph.targetOffset.set(30, -5);
    const particles = system();
    particles.addSpawnModule(new ShapeSpawn(mapping.source, { lifetime: 100 }));
    particles.addUpdateModule(morph);
    particles.update(Time.seconds(0));
    expect(Array.from(particles._storage.posX.slice(0, 2))).toEqual([-10, 0]);
    expect(Array.from(particles._storage.color.slice(0, 2))).toEqual([0x801e14ff, 0xffffffff]);
    particles._storage.velX[0] = 9999;
    morph.progress = 1;
    particles.update(Time.seconds(0.3));
    expect(Array.from(particles._storage.posX.slice(0, 2))).toEqual([130, 140]);
    expect(Array.from(particles._storage.posY.slice(0, 2))).toEqual([35, 55]);
    expect(Array.from(particles._storage.color.slice(0, 2))).toEqual([0xff5a5046, 0xff000000]);
    expect(particles._storage.velX[0]).toBe(0);
    particles.destroy();
  });

  test('middle point matches the independent smoothstep polynomial reference', () => {
    const mapping = correspondence();
    const morph = new MorphToShape(mapping, { progress: 0.25, dispersion: 0 });
    const particles = system();
    particles.addSpawnModule(new ShapeSpawn(mapping.source));
    particles.addUpdateModule(morph);
    particles.update(Time.seconds(0));
    const fraction = 3 * 0.25 ** 2 - 2 * 0.25 ** 3;
    expect(particles._storage.posX[0]).toBeCloseTo(100 * fraction, 6);
    expect(particles._storage.posY[0]).toBeCloseTo(40 * fraction, 6);
    particles.destroy();
  });

  test('analytic age evaluation is independent of frame partitioning and replayable', () => {
    const mapping = correspondence();
    const a = system();
    const b = system();

    for (const particles of [a, b]) {
      particles.addSpawnModule(new ShapeSpawn(mapping.source));
      particles.addUpdateModule(new MorphToShape(mapping, { duration: 2, dispersion: 40, stagger: 0.3, seed: 4 }));
    }

    a.update(Time.seconds(0.75));
    b.update(Time.seconds(0.25));
    b.update(Time.seconds(0.25));
    b.update(Time.seconds(0.25));
    expect(a._storage.posX).toEqual(b._storage.posX);
    expect(a._storage.posY).toEqual(b._storage.posY);
    expect(a._storage.color).toEqual(b._storage.color);
    a.destroy();
    b.destroy();
  });

  test('sample assignment survives CPU compaction and respects explicit large uint seeds', () => {
    const mapping = correspondence();
    const particles = system();
    const first = particles.emit()!;
    first.lifetime = 0.1;
    first.seed = 0;
    const second = particles.emit()!;
    second.lifetime = 10;
    second.seed = 0xffffffff;
    const morph = new MorphToShape(mapping, { progress: 1 });
    particles.addUpdateModule(morph);
    particles.update(Time.seconds(0.2));
    particles.update(Time.seconds(0.2));
    expect(particles.slotUpperBound).toBe(1);
    expect(particles._storage.seed[0]).toBe(0xffffffff);
    expect(particles._storage.posX[0]).toBe(110);
    expect(particles._storage.posY[0]).toBe(60);
    particles.destroy();
  });

  test('manual progress can reverse, malformed controls stay finite and color blending can be disabled', () => {
    const mapping = correspondence();
    const particles = system();
    particles.addSpawnModule(new ShapeSpawn(mapping.source));
    const morph = new MorphToShape(mapping, { progress: 1, blendColors: false });
    particles.addUpdateModule(morph);
    particles.update(Time.seconds(0));
    expect(particles._storage.color[0]).toBe(0x801e14ff);
    morph.progress = 0;
    morph.dispersion = NaN;
    morph.sourceOffset.x = Infinity;
    particles.update(Time.seconds(0));
    expect(particles._storage.posX[0]).toBe(0);
    expect(particles._storage.posY[0]).toBe(0);
    particles.destroy();
  });

  test('GPU tables exceed one row, preserve numeric/color encoding, and use matching uniforms', () => {
    const shape = ParticleShape.fromPath([0, 0, 2000, 0], { count: 1200, color: 0x804020ff });
    const mapping = new ShapeCorrespondence(shape, shape, { strategy: 'index' });
    const morph = new MorphToShape(mapping, { progress: 0.5, dispersion: 30, stagger: 0.2, seed: 0xffffffff });
    const wgsl = morph.wgsl();
    const glsl = morph.glsl();
    expect(wgsl.uniforms).toEqual(glsl.uniforms);
    expect(wgsl.textures).toEqual(glsl.textures);
    expect(wgsl.textures?.[0]).toEqual({ name: 'positions', format: 'rgba32float', width: 1024, height: 2 });
    const tables = morph.textureData();
    expect(tables.get('positions')?.byteLength).toBe(1024 * 2 * 16);
    expect(Array.from(tables.get('sourceColor')!.slice(0, 4))).toEqual([255, 32, 64, 128]);
    const view = new DataView(new ArrayBuffer(getWgslUniformByteSize(wgsl.uniforms!)));
    morph.writeUniforms(view, 0, 0);
    expect(view.byteLength).toBe(48);
    expect(view.getUint32(28, true)).toBe(0xffffffff);
    expect(view.getUint32(32, true)).toBe(1200);
    expect(view.getUint32(36, true)).toBe(1024);
    expect(view.getFloat32(20, true)).toBe(0.5);
  });
});

describe('sized numeric particle lookup uploads', () => {
  test('preserves subarray byte offsets and uses rgba32float row sizes for multirow data', () => {
    const writeTexture = vi.fn();
    const device = { queue: { writeTexture } } as unknown as GPUDevice;
    const texture = {} as GPUTexture;
    const data = new Float32Array(40).subarray(5, 29);
    uploadParticleLookup(device, texture, data, { name: 'points', format: 'rgba32float', width: 2, height: 3 });
    expect(writeTexture).toHaveBeenCalledWith(
      { texture },
      data.buffer,
      { offset: 20, bytesPerRow: 32, rowsPerImage: 3 },
      { width: 2, height: 3, depthOrArrayLayers: 1 },
    );
  });

  test('retains the legacy float curve and RGBA gradient layout', () => {
    const writeTexture = vi.fn();
    const device = { queue: { writeTexture } } as unknown as GPUDevice;
    const texture = {} as GPUTexture;
    uploadParticleLookup(device, texture, new Float32Array(256));
    uploadParticleLookup(device, texture, new Uint8Array(1024));
    expect(writeTexture).toHaveBeenCalledTimes(2);

    for (const call of writeTexture.mock.calls) {
      expect(call[2]).toEqual({ offset: 0, bytesPerRow: 1024, rowsPerImage: 1 });
      expect(call[3]).toEqual({ width: 256, height: 1, depthOrArrayLayers: 1 });
    }
  });

  test('rejects invalid dimensions, format/data mismatches and short tables before transfer', () => {
    const writeTexture = vi.fn();
    const device = { queue: { writeTexture } } as unknown as GPUDevice;
    const texture = {} as GPUTexture;
    expect(() =>
      uploadParticleLookup(device, texture, new Float32Array(4), { name: 'points', format: 'rgba32float', width: 0, height: 1 }),
    ).toThrow(RangeError);
    expect(() =>
      uploadParticleLookup(device, texture, new Uint8Array(4), { name: 'points', format: 'rgba32float', width: 1, height: 1 }),
    ).toThrow(RangeError);
    expect(() =>
      uploadParticleLookup(device, texture, new Float32Array(4), { name: 'points', format: 'rgba32float', width: 2, height: 1 }),
    ).toThrow(RangeError);
    expect(writeTexture).not.toHaveBeenCalled();
  });
});
