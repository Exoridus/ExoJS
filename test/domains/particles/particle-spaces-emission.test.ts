import { Time } from '@codexo/exojs';
import { type Matrix, Vector } from '@codexo/exojs/math';
import { Container, RetainedContainer } from '@codexo/exojs/rendering';
import { describe, expect, it, vi } from 'vitest';

import { Constant } from '../../../src/vfx/particles/distributions/Constant';
import { AttachedSpawn } from '../../../src/vfx/particles/modules/AttachedSpawn';
import { BurstSpawn } from '../../../src/vfx/particles/modules/BurstSpawn';
import { DistanceSpawn } from '../../../src/vfx/particles/modules/DistanceSpawn';
import { ParticleSpawnModule } from '../../../src/vfx/particles/modules/ParticleSpawnModule';
import { SpawnOnEvent } from '../../../src/vfx/particles/modules/SpawnOnEvent';
import type { ParticleEmitter } from '../../../src/vfx/particles/ParticleStorage';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';

const transformed = (matrix: Matrix, x: number, y: number): [number, number] => [
  matrix.a * x + matrix.b * y + matrix.x,
  matrix.c * x + matrix.d * y + matrix.y,
];

class ClearDuringSpawn extends ParticleSpawnModule {
  public constructor(private readonly system: ParticleSystem) {
    super();
  }

  public override apply(emitter: ParticleEmitter): void {
    emitter.emit()!.position.x = 2;
    this.system.clearParticles();
    this.system.emit()!.position.x = 50;
  }
}

describe('particle simulation spaces', () => {
  it('keeps already-emitted world particles fixed while local particles follow their parent', () => {
    const parent = new Container();
    const world = new ParticleSystem({ simulationSpace: 'world' });
    const local = new ParticleSystem();
    parent.addChild(world, local);
    world.emit()!.position.set(4, 5);
    local.emit()!.position.set(4, 5);
    parent.setPosition(100, 50).setScale(2, 3);
    expect(transformed(world.getParticleTransform(), 4, 5)).toEqual([4, 5]);
    expect(transformed(local.getParticleTransform(), 4, 5)).toEqual([108, 65]);
    const replacement = new Container().setPosition(-200, -100);
    replacement.addChild(world);
    expect(transformed(world.getParticleTransform(), 4, 5)).toEqual([4, 5]);
    expect(world._storage.posX[0]).toBe(4);
  });

  it('bakes the complete render transform through nested retained groups', () => {
    const outer = new RetainedContainer().setPosition(100, 50).setScale(2);
    const inner = new RetainedContainer().setPosition(10, -5).setRotation(90);
    const local = new ParticleSystem().setPosition(3, 4);
    const world = new ParticleSystem({ simulationSpace: 'world' }).setPosition(3, 4);
    outer.addChild(inner);
    inner.addChild(local, world);
    const localPoint = transformed(local.getParticleTransform(), 2, 1);
    expect(localPoint[0]).toBeCloseTo(130);
    expect(localPoint[1]).toBeCloseTo(30);
    expect(transformed(world.getParticleTransform(), 130, 30)).toEqual([130, 30]);
    outer.setPosition(200, 50);
    expect(transformed(local.getParticleTransform(), 2, 1)[0]).toBeCloseTo(230);
    expect(transformed(world.getParticleTransform(), 130, 30)).toEqual([130, 30]);
  });

  it('converts source-local positions and velocity vectors with independent rotation/scale reference', () => {
    const source = new Container().setPosition(10, 20).setScale(2, 3).setRotation(90);
    const world = new ParticleSystem({ simulationSpace: 'world' });
    expect(
      world.emitFrom(source, particle => {
        particle.position.set(4, 5);
        particle.velocity.set(6, 7);
        particle.scale.set(8, 9);
        particle.rotation = 12;
      }),
    ).toBe(true);
    expect(world._storage.posX[0]).toBeCloseTo(25);
    expect(world._storage.posY[0]).toBeCloseTo(12);
    expect(world._storage.velX[0]).toBeCloseTo(21);
    expect(world._storage.velY[0]).toBeCloseTo(-12);
    expect(world._storage.scaleX[0]).toBe(8);
    expect(world._storage.rotations[0]).toBe(12);
    const local = new ParticleSystem().setPosition(2, 3).setScale(2, 4);
    local.emitFrom(source, particle => {
      particle.position.set(4, 5);
      particle.velocity.set(6, 7);
    });
    expect(local._storage.posX[0]).toBeCloseTo(11.5);
    expect(local._storage.posY[0]).toBeCloseTo(2.25);
    expect(local._storage.velX[0]).toBeCloseTo(10.5);
    expect(local._storage.velY[0]).toBeCloseTo(-3);
  });

  it('rejects singular local targets and destroyed sources without allocating slots', () => {
    const source = new Container();
    const target = new ParticleSystem({ capacity: 1 }).setScale(0, 1);
    expect(target.emitFrom(source)).toBe(false);
    expect(target.aliveCount).toBe(0);
    target.setScale(1);
    source.destroy();
    expect(target.emitFrom(source)).toBe(false);
    expect(target.aliveCount).toBe(0);
  });

  it('does not transform stale initialization after clear or destroy', () => {
    const source = new Container().setPosition(100, 50);
    const target = new ParticleSystem({ simulationSpace: 'world' });
    expect(
      target.emitFrom(source, () => {
        target.clearParticles();
      }),
    ).toBe(false);
    expect(target.aliveCount).toBe(0);
    expect(
      target.emitFrom(source, () => {
        target.destroy();
      }),
    ).toBe(false);
    expect(target.destroyed).toBe(true);
  });
});

describe('AttachedSpawn', () => {
  it('observes changing source transforms and leaves old world-space particles in place', () => {
    const source = new Container().setPosition(10, 20).setRotation(90);
    const target = new ParticleSystem({ simulationSpace: 'world' });
    const burst = new BurstSpawn({
      schedule: [{ time: 0, count: 1 }],
      position: new Constant(new Vector(2, 3)),
      velocity: new Constant(new Vector(4, 5)),
    });
    const attached = new AttachedSpawn(source, burst);
    attached._trigger(target);
    expect(target._storage.posX[0]).toBeCloseTo(13);
    expect(target._storage.posY[0]).toBeCloseTo(18);
    expect(target._storage.velX[0]).toBeCloseTo(5);
    expect(target._storage.velY[0]).toBeCloseTo(-4);
    const newParent = new Container().setPosition(100, 0);
    newParent.addChild(source);
    attached._trigger(target);
    expect(target._storage.posX[0]).toBeCloseTo(13);
    expect(target._storage.posX[1]).toBeCloseTo(113);
  });

  it('does not post-transform replaced slots after a nested clear', () => {
    const source = new Container().setPosition(100, 0);
    const target = new ParticleSystem({ simulationSpace: 'world' });
    new AttachedSpawn(source, new ClearDuringSpawn(target)).apply(target, 0);
    expect(target.aliveCount).toBe(1);
    expect(target._storage.posX[0]).toBe(50);
  });

  it('composes bounded event spawning with source attachment and explicit position inheritance', () => {
    const source = new Container().setPosition(10, 20).setRotation(90);
    const parent = new ParticleSystem({ simulationSpace: 'world' });
    const target = new ParticleSystem({ simulationSpace: 'world', capacity: 8 });
    const attached = new AttachedSpawn(
      source,
      new BurstSpawn({
        schedule: [{ time: 0, count: 10 }],
        position: new Constant(new Vector(2, 3)),
        velocity: new Constant(new Vector(4, 5)),
      }),
    );
    parent.addEventModule(
      new SpawnOnEvent(target, attached, {
        trigger: { type: 'birth' },
        inherit: { position: false, velocity: 0.5 },
        maxParticles: 2,
      }),
    );
    const particle = parent.emit()!;
    particle.position.set(1000, 2000);
    particle.velocity.set(10, 20);
    parent.update(Time.seconds(0));
    expect(target.slotUpperBound).toBe(2);
    expect(target._storage.posX[0]).toBeCloseTo(13);
    expect(target._storage.posY[0]).toBeCloseTo(18);
    expect(target._storage.velX[0]).toBeCloseTo(10);
    expect(target._storage.velY[0]).toBeCloseTo(6);
    expect(target._storage.eventDepth[0]).toBe(1);
  });

  it('owns its spawner while borrowing and checking the source lifecycle', () => {
    const source = new Container();
    const target = new ParticleSystem();
    const burst = new BurstSpawn({ schedule: [{ time: 0, count: 1 }] });
    const cleanup = vi.spyOn(burst, 'destroy');
    target.addSpawnModule(new AttachedSpawn(source, burst));
    source.destroy();
    target.update(Time.seconds(0));
    expect(target.aliveCount).toBe(0);
    target.clearSpawnModules();
    target.destroy();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});

describe('DistanceSpawn', () => {
  it('matches a distance-grid reference over variable frame partitions', () => {
    const run = (steps: number): number[] => {
      const point = new Vector();
      const spawn = new DistanceSpawn({ source: point, spacing: 3 });
      const target = new ParticleSystem({ capacity: 100 });
      spawn.apply(target, 0);

      for (let frame = 1; frame <= steps; frame++) {
        point.x = (23 * frame) / steps;
        spawn.apply(target, 0.1);
      }

      return Array.from(target._storage.posX.subarray(0, target.slotUpperBound));
    };

    expect(run(1)).toEqual([3, 6, 9, 12, 15, 18, 21]);
    expect(run(17)).toEqual(run(1));
  });

  it('drops excess samples at attempt/capacity limits without a later backlog', () => {
    const point = new Vector();
    const spawn = new DistanceSpawn({ source: point, spacing: 1, maxPerUpdate: 3 });
    const target = new ParticleSystem({ capacity: 2 });
    spawn.apply(target, 0);
    point.x = 10;
    spawn.apply(target, 1);
    expect(target.aliveCount).toBe(2);
    expect(spawn.dropped).toBe(8);
    target.clearParticles();
    point.x = 10.5;
    spawn.apply(target, 1);
    expect(target.aliveCount).toBe(0);
    point.x = 11;
    spawn.apply(target, 1);
    expect(target._storage.posX[0]).toBe(11);
  });

  it('breaks teleport and explicit reset continuity and applies configured offsets', () => {
    const point = new Vector();
    const spawn = new DistanceSpawn({ source: point, spacing: 3, teleportDistance: 10, position: new Constant(new Vector(2, 5)) });
    const target = new ParticleSystem();
    spawn.apply(target, 0);
    point.x = 100;
    spawn.apply(target, 1);
    expect(target.aliveCount).toBe(0);
    point.x = 106;
    spawn.apply(target, 1);
    expect(Array.from(target._storage.posX.subarray(0, 2))).toEqual([105, 108]);
    expect(Array.from(target._storage.posY.subarray(0, 2))).toEqual([5, 5]);
    spawn.reset();
    point.x = -100;
    spawn.apply(target, 1);
    expect(target.aliveCount).toBe(2);
  });
});
