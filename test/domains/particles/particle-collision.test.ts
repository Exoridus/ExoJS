import { Time } from '@codexo/exojs';
import { describe, expect, it } from 'vitest';

import type { ParticleEvent } from '../../../src/vfx/particles/events/ParticleEvent';
import { ParticleEventModule } from '../../../src/vfx/particles/events/ParticleEventModule';
import { CollideWithPlane } from '../../../src/vfx/particles/modules/CollideWithPlane';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';

class Collisions extends ParticleEventModule {
  public readonly events: ParticleEvent[] = [];

  public constructor() {
    super({ type: 'collision' });
  }

  public override onEvent(_system: ParticleSystem, event: ParticleEvent): void {
    this.events.push(event);
  }
}

describe('visual particle plane collisions', () => {
  it('projects penetration and reflects/frictions velocity against an independent vector reference', () => {
    const source = new ParticleSystem({ simulation: 'cpu' });
    const collisions = new Collisions();
    source.addUpdateModule(new CollideWithPlane(3, 4, 10, { radius: 1, restitution: 0.5, friction: 0.25 }));
    source.addEventModule(collisions);
    source.emit()!.velocity.set(-5, -2);
    source.update(Time.seconds(0));
    expect(source._storage.posX[0]).toBeCloseTo(1.8);
    expect(source._storage.posY[0]).toBeCloseTo(2.4);
    // n = (0.6, 0.8), vn = -4.6, vt = (-2.24, 1.68).
    // v' = 0.75 * vt - 0.5 * vn * n = (-0.3, 3.1).
    expect(source._storage.velX[0]).toBeCloseTo(-0.3);
    expect(source._storage.velY[0]).toBeCloseTo(3.1);
    expect(collisions.events).toHaveLength(1);
    expect(collisions.events[0]!.normalX).toBeCloseTo(0.6);
    expect(collisions.events[0]!.normalY).toBeCloseTo(0.8);
    expect(collisions.events[0]!.velocityX).toBeCloseTo(-0.3);
  });

  it('keeps tangential speed without friction and does not report separating particles', () => {
    const source = new ParticleSystem({ simulation: 'cpu' });
    const collisions = new Collisions();
    source.addUpdateModule(new CollideWithPlane(0, -1, -10, { restitution: 1 }));
    source.addEventModule(collisions);
    const incoming = source.emit()!;
    incoming.position.set(0, 12);
    incoming.velocity.set(6, 4);
    const separating = source.emit()!;
    separating.position.set(20, 12);
    separating.velocity.set(6, -4);
    source.update(Time.seconds(0));
    expect(source._storage.posY[0]).toBe(10);
    expect(source._storage.velX[0]).toBe(6);
    expect(source._storage.velY[0]).toBe(-4);
    expect(source._storage.posY[1]).toBe(10);
    expect(source._storage.velY[1]).toBe(-4);
    expect(collisions.events).toHaveLength(1);
  });

  it('supports sticking and clamps restitution/friction to physical visual ranges', () => {
    const source = new ParticleSystem({ simulation: 'cpu' });
    source.addUpdateModule(new CollideWithPlane(0, -1, -10, { restitution: -1, friction: 4, radius: 2 }));
    const particle = source.emit()!;
    particle.position.set(0, 9);
    particle.velocity.set(6, 4);
    source.update(Time.seconds(0));
    expect(source._storage.posY[0]).toBe(8);
    expect(Math.abs(source._storage.velX[0]!)).toBe(0);
    expect(Math.abs(source._storage.velY[0]!)).toBe(0);
  });

  it('catches a large step across a plane and emits the contact at its resolved position', () => {
    const source = new ParticleSystem({ simulation: 'cpu' });
    const collisions = new Collisions();
    source.addUpdateModule(new CollideWithPlane(0, -1, -10, { restitution: 0.5 }));
    source.addEventModule(collisions);
    source.emit()!.velocity.set(100, 1000);
    source.update(Time.seconds(0.2));
    expect(collisions.events).toHaveLength(1);
    expect(collisions.events[0]).toMatchObject({ x: 20, y: 10, velocityX: 100, velocityY: -500 });
  });

  it('shares normalized constants and equivalent shader operations across GPU backends', () => {
    const plane = new CollideWithPlane(3, 4, 10, { radius: 1, restitution: 0.5, friction: 0.25 });
    const uniforms = new DataView(new ArrayBuffer(32));
    plane.writeUniforms(uniforms, 0);
    expect(uniforms.getFloat32(0, true)).toBeCloseTo(0.6);
    expect(uniforms.getFloat32(4, true)).toBeCloseTo(0.8);
    expect(uniforms.getFloat32(8, true)).toBe(3);
    expect(uniforms.getFloat32(12, true)).toBe(0.5);
    expect(uniforms.getFloat32(16, true)).toBe(0.75);
    expect(plane.glsl().uniforms).toEqual(plane.wgsl().uniforms);
  });

  it.each([
    [0, 0, 0],
    [Infinity, 1, 0],
    [1, 0, NaN],
  ])('rejects an unusable plane (%s, %s, %s)', (x, y, offset) => {
    expect(() => new CollideWithPlane(x, y, offset)).toThrow(RangeError);
  });
});
