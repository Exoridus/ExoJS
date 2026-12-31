import { Color } from '@codexo/exojs';
import { describe, expect, it } from 'vitest';

import { ColorGradient } from '../../../src/vfx/particles/distributions/ColorGradient';
import { Curve } from '../../../src/vfx/particles/distributions/Curve';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';
import { TrailParticles } from '../../../src/vfx/particles/renderModes/TrailParticles';

const positions = (mode: TrailParticles): number[] => {
  const data = new Float32Array(mode.data);
  const result: number[] = [];

  for (let i = 0; i < mode.count; i += 2) {
    result.push(data[i * 5]!);
  }

  return result;
};

const move = (system: ParticleSystem, mode: TrailParticles, x: number, time: number): void => {
  system._storage.posX[0] = x;
  system._storage.elapsed[0] = time;
  mode.build(system, system._storage);
};

describe('advanced TrailParticles', () => {
  it('samples equal distances under unequal frame lengths', () => {
    const mode = new TrailParticles({ distance: 3, points: 32 });
    const system = new ParticleSystem({ capacity: 1, render: mode });
    system.emit();
    move(system, mode, 0, 0);
    move(system, mode, 4, 0.04);
    move(system, mode, 23, 0.23);
    expect(positions(mode)).toEqual([23, 21, 18, 15, 12, 9, 6, 3, 0]);
  });

  it('retains only the last bounded set of samples after a large movement', () => {
    const mode = new TrailParticles({ distance: 1, points: 4 });
    const system = new ParticleSystem({ capacity: 1, render: mode });
    system.emit();
    move(system, mode, 0, 0);
    move(system, mode, 1_000_000, 0.1);
    expect(positions(mode)).toEqual([1_000_000, 999_999, 999_998, 999_997]);
  });

  it.each([
    { distance: 1, movement: 1e16 },
    { distance: 1e-16, movement: 1 },
    { distance: Number.MIN_VALUE, movement: 1 },
  ])('bounds work and preserves finite history beyond exact integer sample ranks %j', ({ distance, movement }) => {
    const mode = new TrailParticles({ distance, points: 8 });
    const system = new ParticleSystem({ capacity: 1, render: mode });
    system.emit();
    move(system, mode, 0, 0);
    move(system, mode, movement, 0.1);
    move(system, mode, movement * 2, 0.2);
    expect(mode.count).toBeLessThanOrEqual(18);
    expect(positions(mode).every(Number.isFinite)).toBe(true);
  });

  it('clips old history by time and removes a stationary wake', () => {
    const mode = new TrailParticles({ distance: 10, points: 32, duration: 0.5 });
    const system = new ParticleSystem({ capacity: 1, render: mode });
    system.emit();
    move(system, mode, 0, 0);
    move(system, mode, 20, 0.2);
    move(system, mode, 20, 0.6);
    expect(positions(mode).at(-1)).toBeCloseTo(10);
    move(system, mode, 20, 0.71);
    expect(mode.count).toBe(0);
  });

  it('resets history when particle age is rewound', () => {
    const mode = new TrailParticles({ distance: 2 });
    const system = new ParticleSystem({ capacity: 1, render: mode });
    system.emit();
    move(system, mode, 0, 0);
    move(system, mode, 10, 0.5);
    expect(mode.count).toBeGreaterThan(0);
    move(system, mode, 10, 0.1);
    expect(mode.count).toBe(0);
  });

  it('applies width curves, tint multiplication and repeat UV offset', () => {
    const mode = new TrailParticles({
      distance: 5,
      width: 4,
      fade: 1,
      widthCurve: new Curve([
        { t: 0, v: 0.5 },
        { t: 1, v: 0 },
      ]),
      colorGradient: new ColorGradient([{ t: 0, color: new Color(128, 255, 128, 0.5) }]),
      textureLength: 4,
      uvOffset: 0.25,
    });
    const system = new ParticleSystem({ capacity: 1, render: mode });
    system.emit()!.color = new Color(200, 100, 50).toRgba8();
    move(system, mode, 0, 0);
    move(system, mode, 10, 0.1);
    const floats = new Float32Array(mode.data);
    const words = new Uint32Array(mode.data);
    expect(floats[1]).toBe(1);
    expect(floats[21]).toBe(0);
    expect(floats[2]).toBe(0.25);
    expect(floats[22]).toBe(2.75);
    expect(words[4]).toBe(0x7f196464);
  });

  it('keeps bounded, finite miters at sharp turns and exact reversals', () => {
    const mode = new TrailParticles({ interval: 0.01, width: 2, miterLimit: 2 });
    const system = new ParticleSystem({ capacity: 1, render: mode });
    system.emit();
    move(system, mode, 0, 0);
    move(system, mode, 10, 0.1);
    move(system, mode, 0, 0.2);
    const floats = new Float32Array(mode.data);

    for (let vertex = 0; vertex < mode.count; vertex++) {
      expect(Number.isFinite(floats[vertex * 5])).toBe(true);
      expect(Math.abs(floats[vertex * 5 + 1]!)).toBeLessThanOrEqual(2);
    }
  });

  it.each([{ distance: 0 }, { points: Infinity }, { interval: 0 }, { duration: NaN }, { textureLength: -1 }, { miterLimit: 0 }])(
    'rejects invalid bounded geometry parameters %j',
    options => {
      expect(() => new TrailParticles(options)).toThrow(RangeError);
    },
  );
});
