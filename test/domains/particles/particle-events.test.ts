import { Color, Time } from '@codexo/exojs';
import { Vector } from '@codexo/exojs/math';
import { describe, expect, it, vi } from 'vitest';

import { Constant } from '../../../src/vfx/particles/distributions/Constant';
import type { ParticleEvent, ParticleEventTrigger } from '../../../src/vfx/particles/events/ParticleEvent';
import { ParticleEventModule } from '../../../src/vfx/particles/events/ParticleEventModule';
import { BurstSpawn } from '../../../src/vfx/particles/modules/BurstSpawn';
import { ParticleSpawnModule } from '../../../src/vfx/particles/modules/ParticleSpawnModule';
import { ParticleUpdateModule } from '../../../src/vfx/particles/modules/ParticleUpdateModule';
import { SpawnOnEvent } from '../../../src/vfx/particles/modules/SpawnOnEvent';
import type { ParticleBatch, ParticleEmitter } from '../../../src/vfx/particles/ParticleStorage';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';

class RecordEvents extends ParticleEventModule {
  public readonly events: ParticleEvent[] = [];
  public handler: ((system: ParticleSystem, event: ParticleEvent) => void) | undefined;
  public disposed = 0;

  public constructor(trigger: ParticleEventTrigger) {
    super(trigger);
  }

  public override onEvent(system: ParticleSystem, event: ParticleEvent): void {
    this.events.push(event);
    this.handler?.(system, event);
  }

  public override destroy(): void {
    this.disposed++;
  }
}

class ReplaceDuringSpawn extends ParticleSpawnModule {
  public constructor(private readonly target: ParticleSystem) {
    super();
  }

  public override apply(emitter: ParticleEmitter): void {
    emitter.emit()!.position.x = 5;
    this.target.clearParticles();
    this.target.emit()!.position.x = 40;
  }
}

class Accelerate extends ParticleUpdateModule {
  public override apply(particles: ParticleBatch): void {
    particles.velocity.x[0] = 100;
  }
}

const burst = (count = 1): BurstSpawn => new BurstSpawn({ schedule: [{ time: 0, count }], lifetime: new Constant(10) });

describe('synchronous particle events', () => {
  it('snapshots births before integration and deaths after the terminal step in registration order', () => {
    const source = new ParticleSystem({ capacity: 4 });
    const births = new RecordEvents({ type: 'birth' });
    const deaths = new RecordEvents({ type: 'death' });
    const order: string[] = [];

    births.handler = (_system, event) => {
      order.push(`${event.type}:${event.id}`);
    };

    deaths.handler = births.handler;
    source.addEventModule(births).addEventModule(deaths);
    const particle = source.emit()!;
    particle.position.set(3, 5);
    particle.velocity.set(10, -2);
    particle.lifetime = 0.5;
    source.update(Time.seconds(0.5));
    expect(order).toEqual(['birth:1', 'death:1']);
    expect(births.events[0]).toMatchObject({ x: 3, y: 5, elapsed: 0 });
    expect(deaths.events[0]).toMatchObject({ x: 8, y: 4, elapsed: 0.5, lifetime: 0.5 });
    expect(source.slotUpperBound).toBe(0);
  });

  it('does not reenter simulation or redeliver the queue from a callback', () => {
    const source = new ParticleSystem();
    const observer = new RecordEvents({ type: 'birth' });

    observer.handler = system => {
      system.update(Time.seconds(2));
    };

    source.addEventModule(observer);
    source.emit()!.velocity.x = 10;
    source.update(Time.seconds(0.1));
    expect(observer.events).toHaveLength(1);
    expect(source._storage.elapsed[0]).toBeCloseTo(0.1);
    expect(source._storage.posX[0]).toBeCloseTo(1);
  });

  it('cancels the remainder of an event batch after clear or destroy', () => {
    for (const destroy of [false, true]) {
      const source = new ParticleSystem();
      const observer = new RecordEvents({ type: 'birth' });

      observer.handler = system => {
        if (destroy) {
          system.destroy();
        } else {
          system.clearParticles();
        }
      };

      source.addEventModule(observer);
      source.emit();
      source.emit();
      source.update(Time.seconds(0));
      expect(observer.events).toHaveLength(1);
      expect(source.aliveCount).toBe(0);
    }
  });

  it('bounds recursive explicit emission within one end-of-update batch', () => {
    const source = new ParticleSystem({ eventCapacity: 3 });
    const observer = new RecordEvents({ type: 'explicit', name: 'chain' });

    observer.handler = system => {
      system.emitEvent('chain');
    };

    source.addEventModule(observer).emitEvent('chain');
    source.update(Time.seconds(0));
    expect(observer.events).toHaveLength(3);
    expect(source.deliveredEvents).toBe(3);
    expect(source.droppedEvents).toBe(1);
  });

  it('admits a new explicit event after a previous update exhausted its budget', () => {
    const source = new ParticleSystem({ eventCapacity: 1 });
    const observer = new RecordEvents({ type: 'explicit', name: 'impact' });
    source.addEventModule(observer).emitEvent('impact', 10, 20);
    source.update(Time.seconds(0));
    source.emitEvent('impact', 30, 40);
    source.update(Time.seconds(0));
    expect(observer.events.map(event => [event.x, event.y])).toEqual([
      [10, 20],
      [30, 40],
    ]);
    expect(source.droppedEvents).toBe(0);
  });

  it('keeps new-generation explicit events queued after a callback clears old particles', () => {
    const source = new ParticleSystem();
    const observer = new RecordEvents({ type: 'explicit', name: 'reset' });

    observer.handler = system => {
      if (observer.events.length === 1) {
        system.clearParticles();
        system.emitEvent('reset', 42, 0);
      }
    };

    source.addEventModule(observer).emitEvent('reset');
    source.update(Time.seconds(0));
    expect(observer.events).toHaveLength(1);
    source.update(Time.seconds(0));
    expect(observer.events).toHaveLength(2);
    expect(observer.events[1]!.x).toBe(42);
  });

  it('limits overflow deterministically without delaying stale crossings to another step', () => {
    const source = new ParticleSystem({ eventCapacity: 2 });
    const observer = new RecordEvents({ type: 'distance', spacing: 1 });
    source.addEventModule(observer);
    source.emit()!.velocity.x = 100;
    source.update(Time.seconds(0.1));
    expect(observer.events.map(event => event.x)).toEqual([1, 2]);
    expect(source.droppedEvents).toBe(8);
    source.update(Time.seconds(0));
    expect(observer.events).toHaveLength(2);
  });

  it('interpolates periodic and distance crossings from an independent straight-line reference', () => {
    const source = new ParticleSystem({ capacity: 1 });
    const periodic = new RecordEvents({ type: 'periodic', interval: 0.25 });
    const distance = new RecordEvents({ type: 'distance', spacing: 5 });
    source.addEventModule(periodic).addEventModule(distance);
    source.emit()!.velocity.x = 20;
    source.update(Time.seconds(0.8));
    expect(periodic.events).toHaveLength(3);

    for (let index = 0; index < 3; index++) {
      expect(periodic.events[index]!.x).toBeCloseTo((index + 1) * 5, 5);
    }

    expect(distance.events.map(event => event.x)).toEqual([5, 10, 15]);
    expect(periodic.events.map(event => event.elapsed)).toEqual([0.25, 0.5, 0.75]);
  });

  it('fires a zero-lifetime threshold once despite repeated zero-delta updates', () => {
    const source = new ParticleSystem();
    const observer = new RecordEvents({ type: 'lifetime', at: 0 });
    source.addEventModule(observer);
    source.emit();
    source.update(Time.seconds(0));
    source.update(Time.seconds(0));
    source.update(Time.seconds(0.1));
    expect(observer.events).toHaveLength(1);
  });

  it('preserves accumulated movement and identities through compaction', () => {
    const source = new ParticleSystem({ capacity: 2 });
    const observer = new RecordEvents({ type: 'distance', spacing: 3 });
    source.addEventModule(observer);
    source.emit()!.lifetime = 0.1;
    const survivor = source.emit()!;
    survivor.velocity.x = 10;
    survivor.lifetime = 2;
    source.update(Time.seconds(0.2));
    source.update(Time.seconds(0.2));
    expect(observer.events).toHaveLength(1);
    expect(observer.events[0]).toMatchObject({ id: 2, x: 3 });
  });

  it('evaluates velocity and region transitions after update modules', () => {
    const source = new ParticleSystem();
    const velocity = new RecordEvents({ type: 'velocity', speed: 50 });
    const enter = new RecordEvents({ type: 'region', x: 5, y: -1, width: 10, height: 2 });
    const exit = new RecordEvents({ type: 'region', x: 5, y: -1, width: 10, height: 2, direction: 'exit' });
    source.addEventModule(velocity).addEventModule(enter).addEventModule(exit).addUpdateModule(new Accelerate());
    source.emit();
    source.update(Time.seconds(0.1));
    expect(velocity.events).toHaveLength(1);
    source.update(Time.seconds(0.1));
    expect(enter.events).toHaveLength(1);
    source.update(Time.seconds(0.1));
    expect(exit.events).toHaveLength(1);
  });

  it('forces synchronous event observation onto CPU before using an explicit device', () => {
    const device = {
      createBuffer: vi.fn(() => {
        throw new Error('GPU must not be used');
      }),
    } as unknown as GPUDevice;
    const source = new ParticleSystem({ device });
    source.addEventModule(new RecordEvents({ type: 'birth' }));
    source.emit();
    source.update(Time.seconds(0));
    expect(source.simulationBackend).toBe('cpu');
    expect(device.createBuffer).not.toHaveBeenCalled();
  });

  it('resets the update guard and discards queued snapshots when a callback throws', () => {
    const source = new ParticleSystem();
    const observer = new RecordEvents({ type: 'explicit', name: 'error' });

    observer.handler = () => {
      throw new Error('consumer');
    };

    source.addEventModule(observer).emitEvent('error');
    expect(() => source.update(Time.seconds(0))).toThrow('consumer');
    observer.handler = undefined;
    source.emitEvent('error').update(Time.seconds(0));
    expect(observer.events).toHaveLength(2);
  });
});

describe('SpawnOnEvent inheritance and ownership', () => {
  it('composes parent attributes after child initialization and caps child count', () => {
    const source = new ParticleSystem();
    const target = new ParticleSystem({ capacity: 8 });
    const spawner = new BurstSpawn({
      schedule: [{ time: 0, count: 10 }],
      position: new Constant(new Vector(2, 3)),
      velocity: new Constant(new Vector(1, 2)),
      scale: new Constant(new Vector(2, 4)),
      rotation: new Constant(0.25),
      tint: new Constant(new Color(128, 200, 80)),
    });
    source.addEventModule(
      new SpawnOnEvent(target, spawner, {
        trigger: { type: 'lifetime', at: 0.5 },
        maxParticles: 2,
        inherit: { velocity: 0.5, scale: true, rotation: true, color: 'multiply', lifetime: 'remaining', seed: true },
      }),
    );
    const parent = source.emit()!;
    parent.position.set(10, 20);
    parent.velocity.set(4, 6);
    parent.scale.set(3, 5);
    parent.rotation = 0.5;
    parent.color = new Color(200, 100, 255).toRgba8();
    parent.lifetime = 2;
    parent.seed = 123;
    source.update(Time.seconds(1));
    expect(target.slotUpperBound).toBe(2);
    expect(target._storage.posX[0]).toBe(16);
    expect(target._storage.posY[0]).toBe(29);
    expect(target._storage.velX[0]).toBe(3);
    expect(target._storage.velY[0]).toBe(5);
    expect(target._storage.scaleX[0]).toBe(6);
    expect(target._storage.scaleY[0]).toBe(20);
    expect(target._storage.rotations[0]).toBe(0.75);
    expect(target._storage.color[0]).toBe(0xff504e64);
    expect(target._storage.lifetime[0]).toBe(1);
    expect(target._storage.elapsed[0]).toBe(0);
    expect(target._storage.seed[0]).toBe(123);
  });

  it('does not apply stale slot inheritance after target clear and slot reuse inside a custom spawner', () => {
    const source = new ParticleSystem();
    const target = new ParticleSystem();
    source.addEventModule(new SpawnOnEvent(target, new ReplaceDuringSpawn(target), { trigger: { type: 'birth' } }));
    source.emit()!.position.x = 100;
    source.update(Time.seconds(0));
    expect(target.slotUpperBound).toBe(1);
    expect(target._storage.posX[0]).toBe(40);
    expect(target._storage.eventDepth[0]).toBe(0);
  });

  it('bounds self-targeting generations and starts each child on a later update', () => {
    const source = new ParticleSystem({ capacity: 2, maxEventDepth: 2 });
    source.addEventModule(
      new SpawnOnEvent(source, new BurstSpawn({ schedule: [{ time: 0, count: 1 }], lifetime: new Constant(0.1) }), {
        trigger: { type: 'death' },
      }),
    );
    source.emit()!.lifetime = 0.1;
    source.update(Time.seconds(0.2));
    expect(source.slotUpperBound).toBe(1);
    expect(source._storage.elapsed[0]).toBe(0);
    source.update(Time.seconds(0.2));
    expect(source.slotUpperBound).toBe(1);
    source.update(Time.seconds(0.2));
    expect(source.slotUpperBound).toBe(0);
    expect(source.droppedEvents).toBe(1);
  });

  it('owns its spawner exactly once while borrowing the target system', () => {
    const source = new ParticleSystem();
    const target = new ParticleSystem();
    const spawner = burst();
    const dispose = vi.spyOn(spawner, 'destroy');
    source.addEventModule(new SpawnOnEvent(target, spawner, { trigger: { type: 'death' } }));
    source.clearEventModules();
    source.destroy();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(target.destroyed).toBe(false);
  });
});
