import { Time } from '@codexo/exojs';
import { Random } from '@codexo/exojs/math';
import { Mesh } from '@codexo/exojs/rendering';
import { describe, expect, it } from 'vitest';

import type { ParticleEvent } from '../../../src/vfx/particles/events/ParticleEvent';
import { ParticleEventModule } from '../../../src/vfx/particles/events/ParticleEventModule';
import { CollideWithDistanceField } from '../../../src/vfx/particles/modules/CollideWithDistanceField';
import { ParticleSpawnModule } from '../../../src/vfx/particles/modules/ParticleSpawnModule';
import { SurfaceSpawn } from '../../../src/vfx/particles/modules/SurfaceSpawn';
import type { ParticleEmitter } from '../../../src/vfx/particles/ParticleStorage';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';
import { ParticleSurfaceTriangles } from '../../../src/vfx/particles/sampling/particleSurface';

class Collisions extends ParticleEventModule {
  public readonly events: ParticleEvent[] = [];

  public constructor() {
    super({ type: 'collision' });
  }

  public override onEvent(_system: ParticleSystem, event: ParticleEvent): void {
    this.events.push(event);
  }
}

class Emit extends ParticleSpawnModule {
  public constructor(private readonly count: number) {
    super();
  }

  public override apply(emitter: ParticleEmitter): void {
    for (let i = 0; i < this.count; i++) {
      emitter.emit()!.lifetime = 10;
    }
  }
}

const circle = (cx: number, cy: number, r: number) => (x: number, y: number) => Math.hypot(x - cx, y - cy) - r;

/** Barycentric containment written independently of the sampler. */
const inside = (px: number, py: number, t: readonly number[]): boolean => {
  const [ax, ay, bx, by, cx, cy] = t as [number, number, number, number, number, number];
  const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  const u = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d;
  const v = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d;

  return u >= -1e-6 && v >= -1e-6 && 1 - u - v >= -1e-6;
};

describe('signed-distance particle collision', () => {
  it('stops a particle that crosses a whole obstacle within one step at its near surface', () => {
    const source = new ParticleSystem({ simulation: 'cpu' });
    const collisions = new Collisions();
    source.addUpdateModule(new CollideWithDistanceField(circle(0, 0, 10), { restitution: 0.5 }));
    source.addEventModule(collisions);
    const particle = source.emit()!;
    particle.position.set(-50, 0);
    particle.velocity.set(1000, 0);
    particle.lifetime = 10;
    source.update(Time.seconds(0.1));
    // The end point (50, 0) lies outside the disc; only the traced segment meets it.
    expect(source._storage.posX[0]).toBeCloseTo(-10, 5);
    expect(source._storage.posY[0]).toBeCloseTo(0, 5);
    // n = (-1, 0), vn = -1000: no tangent, the normal part reflects with restitution 0.5.
    expect(source._storage.velX[0]).toBeCloseTo(-500, 3);
    expect(collisions.events).toHaveLength(1);
    expect(collisions.events[0]!.normalX).toBeCloseTo(-1, 3);
  });

  it('reflects about the gradient normal with friction on an oblique contact', () => {
    const source = new ParticleSystem({ simulation: 'cpu' });
    source.addUpdateModule(new CollideWithDistanceField(circle(0, 0, 10), { restitution: 1, friction: 0.5, resolution: 0.01 }));
    const particle = source.emit()!;
    // Contact at 45 degrees: the surface point is (-10/sqrt2, -10/sqrt2).
    const s = Math.SQRT1_2;
    particle.position.set(-10 * s - 3, -10 * s);
    particle.velocity.set(60, 0);
    particle.lifetime = 10;
    source.update(Time.seconds(0.1));
    const n = [-s, -s];
    const vn = 60 * n[0]!;
    const tangent = [60 - n[0]! * vn, -n[1]! * vn];
    const expected = [tangent[0]! * 0.5 - n[0]! * vn, tangent[1]! * 0.5 - n[1]! * vn];
    expect(Math.hypot(source._storage.posX[0]!, source._storage.posY[0]!)).toBeCloseTo(10, 3);
    expect(source._storage.velX[0]).toBeCloseTo(expected[0]!, 1);
    expect(source._storage.velY[0]).toBeCloseTo(expected[1]!, 1);
  });

  it('samples a host grid bilinearly and kills on contact when asked', () => {
    const width = 32;
    const height = 32;
    const bounds = { x: -16, y: -16, width: 32, height: 32 };
    const data = new Float32Array(width * height);

    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        // Box of half-size 4 centred at the origin, sampled at cell centres.
        const x = bounds.x + column + 0.5;
        const y = bounds.y + row + 0.5;
        const qx = Math.abs(x) - 4;
        const qy = Math.abs(y) - 4;
        data[row * width + column] = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
      }
    }

    const source = new ParticleSystem({ simulation: 'cpu' });
    source.addUpdateModule(new CollideWithDistanceField({ width, height, data, bounds }, { response: 'kill', restitution: 0 }));
    const particle = source.emit()!;
    particle.position.set(0, -12);
    particle.velocity.set(0, 200);
    particle.lifetime = 10;
    source.update(Time.seconds(0.1));
    expect(source._storage.count).toBe(0);
  });

  it('rejects invalid configuration', () => {
    expect(() => new CollideWithDistanceField(circle(0, 0, 1), { iterations: 0 })).toThrow(RangeError);
    expect(
      () => new CollideWithDistanceField({ width: 2, height: 2, data: [0, 0, 0], bounds: { x: 0, y: 0, width: 1, height: 1 } }),
    ).toThrow(RangeError);
  });
});

describe('triangle surface sampling', () => {
  const corners = [0, 0, 1, 0, 0, 1, 2, 0, 5, 0, 2, 2] as const;

  it('chooses triangles in proportion to area and samples inside them', () => {
    const triangles = new ParticleSurfaceTriangles();
    triangles.update({ vertices: corners, indices: null });
    expect(triangles.area).toBeCloseTo(0.5 + 3);
    const random = new Random(7);
    const point = { x: 0, y: 0 };
    const counts = [0, 0];
    const samples = 20000;

    for (let i = 0; i < samples; i++) {
      expect(triangles.sample(random, point)).toBe(true);
      const first = inside(point.x, point.y, corners.slice(0, 6));
      const second = inside(point.x, point.y, corners.slice(6, 12));
      expect(first || second).toBe(true);
      counts[first ? 0 : 1]!++;
    }

    const expected = [samples * (0.5 / 3.5), samples * (3 / 3.5)];
    const chiSquare = counts.reduce((sum, count, index) => sum + (count - expected[index]!) ** 2 / expected[index]!, 0);
    // One degree of freedom: 10.83 is the 0.1 % critical value.
    expect(chiSquare).toBeLessThan(10.83);
  });

  it('is uniform within a triangle', () => {
    const triangles = new ParticleSurfaceTriangles();
    triangles.update({ vertices: [0, 0, 1, 0, 0, 1], indices: [0, 1, 2] });
    const random = new Random(3);
    const point = { x: 0, y: 0 };
    let near = 0;
    const samples = 20000;

    for (let i = 0; i < samples; i++) {
      triangles.sample(random, point);
      // The sub-triangle x + y < 0.5 holds a quarter of the area.
      near += point.x + point.y < 0.5 ? 1 : 0;
    }

    expect(Math.abs(near / samples - 0.25)).toBeLessThan(0.015);
  });

  it('follows edited geometry and rejects broken surfaces', () => {
    const vertices = new Float32Array([0, 0, 1, 0, 0, 1]);
    const triangles = new ParticleSurfaceTriangles();
    expect(triangles.update({ vertices, indices: null })).toBe(true);
    expect(triangles.update({ vertices, indices: null })).toBe(false);
    vertices[2] = 4;
    expect(triangles.update({ vertices, indices: null })).toBe(true);
    expect(triangles.area).toBeCloseTo(2);
    expect(() => triangles.update({ vertices: [0, 0, 1, 0], indices: [0, 1, 2] })).toThrow(RangeError);
  });

  it('emits deterministically on a transformed mesh and follows vertex animation', () => {
    const run = (): number[] => {
      const mesh = new Mesh({ vertices: new Float32Array([0, 0, 10, 0, 0, 10]) }).setPosition(100, 50);
      const system = new ParticleSystem({ simulation: 'cpu', simulationSpace: 'world' });
      system.addSpawnModule(new SurfaceSpawn(mesh, new Emit(64), { seed: 11 }));
      system.update(Time.seconds(0));

      for (let i = 0; i < system._storage.count; i++) {
        expect(inside(system._storage.posX[i]! - 100, system._storage.posY[i]! - 50, [0, 0, 10, 0, 0, 10])).toBe(true);
      }

      const first = Array.from(system._storage.posX.subarray(0, 64));
      mesh.vertices.set([0, 0, -10, 0, 0, -10]);
      system.update(Time.seconds(0));

      for (let i = 64; i < 128; i++) {
        expect(inside(system._storage.posX[i]! - 100, system._storage.posY[i]! - 50, [0, 0, -10, 0, 0, -10])).toBe(true);
      }

      return first;
    };

    expect(run()).toEqual(run());
  });
});
