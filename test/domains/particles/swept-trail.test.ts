import { Color, Time } from '@codexo/exojs';
import { Vector } from '@codexo/exojs/math';
import { Container } from '@codexo/exojs/rendering';
import { describe, expect, it } from 'vitest';

import { ColorGradient } from '../../../src/vfx/particles/distributions/ColorGradient';
import { Curve } from '../../../src/vfx/particles/distributions/Curve';
import { SweptTrail } from '../../../src/vfx/particles/trails/SweptTrail';

const sample = (trail: SweptTrail, x: number, dt = 0.1): void => {
  trail.update(Time.seconds(dt));
  trail.sample({ x, y: -2 }, { x, y: 2 });
};

const xs = (trail: SweptTrail): number[] =>
  [...new Set(Array.from(trail.vertices.subarray(0, trail.vertexCount * 2)).filter((_, index) => index % 2 === 0))].sort((a, b) => a - b);

describe('SweptTrail', () => {
  it('resamples two endpoints by distance and only draws populated triangles', () => {
    const trail = new SweptTrail({ distance: 5, duration: 1 });
    sample(trail, 0, 0);
    expect(trail.vertexCount).toBe(0);
    sample(trail, 12);
    expect(trail.vertexCount).toBe(18);
    expect(trail.indexCount).toBe(18);
    expect(xs(trail)).toEqual([0, 5, 10, 12]);
    expect(trail._renderVertexCount).toBe(18);
    expect(trail.vertices.length).toBe(64 * 12);
  });

  it('matches an independent distance-grid reference across frame partitions', () => {
    const run = (steps: number): SweptTrail => {
      const trail = new SweptTrail({ distance: 3, duration: 2 });
      sample(trail, 0, 0);

      for (let frame = 1; frame <= steps; frame++) {
        sample(trail, (23 * frame) / steps, 0.5 / steps);
      }

      return trail;
    };

    const reference = [0, 3, 6, 9, 12, 15, 18, 21, 23];
    expect(xs(run(1))).toEqual(reference);
    expect(xs(run(17))).toEqual(reference);
  });

  it('samples a rotating blade even when its midpoint stands still', () => {
    const trail = new SweptTrail({ distance: 2, duration: 1 });
    trail.sample({ x: -10, y: 0 }, { x: 10, y: 0 });
    trail.update(Time.seconds(0.1));
    trail.sample({ x: 0, y: -10 }, { x: 0, y: 10 });
    expect(trail.sampleCount).toBe(8);
    expect(trail.vertexCount).toBe(48);
    expect(Array.from(trail.vertices.subarray(0, trail.vertexCount * 2)).every(Number.isFinite)).toBe(true);
  });

  it.each([
    { distance: 1, movement: 1e16 },
    { distance: 1e-16, movement: 1 },
    { distance: Number.MIN_VALUE, movement: 1 },
  ])('bounds work and keeps finite geometry beyond exact integer sample ranks %j', ({ distance, movement }) => {
    const trail = new SweptTrail({ distance, capacity: 8, duration: 1 });
    sample(trail, 0, 0);
    sample(trail, movement);
    sample(trail, movement * 2);
    expect(trail.sampleCount).toBeLessThanOrEqual(8);
    expect(trail.vertexCount).toBeLessThanOrEqual(48);
    expect(Array.from(trail.vertices.subarray(0, trail.vertexCount * 2)).every(Number.isFinite)).toBe(true);
  });

  it('clips retention at the interpolated time boundary and expires a stopped wake', () => {
    const trail = new SweptTrail({ distance: 10, duration: 0.5 });
    sample(trail, 0, 0);
    sample(trail, 20, 0.2);
    trail.update(Time.seconds(0.4));
    expect(xs(trail)[0]).toBeCloseTo(10);
    expect(trail.colors![2]! >>> 24).toBeLessThan(255);
    trail.update(Time.seconds(0.11));
    expect(trail.vertexCount).toBe(0);
    expect(trail.sampleCount).toBe(0);
  });

  it('keeps the recent interpolated part of a step longer than retention', () => {
    const trail = new SweptTrail({ distance: 5, duration: 0.3 });
    sample(trail, 0, 0);
    sample(trail, 100, 1);
    expect(xs(trail)[0]).toBeCloseTo(70);
    expect(xs(trail).at(-1)).toBe(100);
  });

  it('does not refresh old geometry when repeated samples are stationary', () => {
    const trail = new SweptTrail({ distance: 1, duration: 0.3 });
    sample(trail, 0, 0);
    sample(trail, 5, 0.1);
    expect(trail.vertexCount).toBeGreaterThan(0);

    for (let frame = 0; frame < 5; frame++) {
      sample(trail, 5, 0.1);
    }

    expect(trail.vertexCount).toBe(0);
  });

  it('bounds a very large movement and emits no stale geometry after clear', () => {
    const trail = new SweptTrail({ capacity: 4, distance: 1, duration: 1 });
    sample(trail, 0, 0);
    sample(trail, 1_000_000);
    expect(trail.sampleCount).toBe(4);
    expect(trail.vertexCount).toBeLessThanOrEqual(24);
    expect(xs(trail)).toEqual([999_997, 999_998, 999_999, 1_000_000]);
    trail.clear();
    sample(trail, -100);
    expect(trail.vertexCount).toBe(0);
    sample(trail, -90);
    expect(xs(trail).every(x => x < 0)).toBe(true);
  });

  it('applies width, authored color, age fade and stable repeat UVs', () => {
    const trail = new SweptTrail({
      distance: 10,
      duration: 1,
      textureLength: 4,
      uvOffset: 0.25,
      widthCurve: new Curve([{ t: 0, v: 0.5 }]),
      colorGradient: new ColorGradient([{ t: 0, color: new Color(200, 80, 40, 0.5) }]),
    });
    sample(trail, 0, 0);
    sample(trail, 10, 0.25);
    expect(trail.vertices[1]).toBe(-1);
    expect(trail.vertices[3]).toBe(1);
    expect(trail.uvs![0]).toBe(2.75);
    expect(trail.uvs![4]).toBe(0.25);
    expect(trail.colors![0]! & 0x00ffffff).toBe(0x2850c8);
    expect(trail.colors![0]! >>> 24).toBe(127);
    expect(trail.colors![2]! >>> 24).toBe(95);
  });

  it('retains local geometry under transforms and reparenting, and updates bounds', () => {
    const first = new Container();
    const second = new Container();
    const trail = new SweptTrail({ distance: 5, duration: 1 });
    first.addChild(trail);
    sample(trail, 0, 0);
    sample(trail, 10);
    const before = trail.vertices.slice(0, trail.vertexCount * 2);
    second.setPosition(100, 50);
    second.addChild(trail);
    expect(trail.vertices.subarray(0, trail.vertexCount * 2)).toEqual(before);
    expect(trail.getLocalBounds().width).toBe(10);
    expect(trail.getLocalBounds().height).toBe(4);
  });

  it('copies caller points, remains idempotent and stops accepting work after destruction', () => {
    const trail = new SweptTrail({ distance: 1, duration: 1 });
    const base = new Vector(0, -2);
    const tip = new Vector(0, 2);
    trail.sample(base, tip);
    base.x = 5;
    tip.x = 5;
    trail.update(Time.seconds(0.1));
    trail.sample(base, tip);
    const before = trail.vertices.slice(0, trail.vertexCount * 2);
    trail.sample(base, tip);
    expect(trail.vertices.subarray(0, trail.vertexCount * 2)).toEqual(before);
    trail.destroy();
    trail.destroy();
    trail.sample(base, tip);
    trail.update(Time.seconds(1));
    expect(trail.vertexCount).toBe(0);
    expect(trail.destroyed).toBe(true);
  });

  it.each([{ capacity: 0 }, { capacity: 2.5 }, { capacity: Infinity }, { duration: 0 }, { distance: NaN }, { textureLength: -1 }])(
    'rejects unsafe capacity or sampling parameters %j',
    options => {
      expect(() => new SweptTrail(options)).toThrow(RangeError);
    },
  );
});
