import { Time } from '@codexo/exojs';
import { describe, expect, it } from 'vitest';

import type { ParticleEvent, ParticleEventTrigger } from '../../../src/vfx/particles/events/ParticleEvent';
import { ParticleEventModule } from '../../../src/vfx/particles/events/ParticleEventModule';
import { BurstSpawn } from '../../../src/vfx/particles/modules/BurstSpawn';
import { DistanceSpawn } from '../../../src/vfx/particles/modules/DistanceSpawn';
import { ParticleSpawnModule } from '../../../src/vfx/particles/modules/ParticleSpawnModule';
import { SpawnOnEvent } from '../../../src/vfx/particles/modules/SpawnOnEvent';
import type { ParticleEmitter, ParticleWriter } from '../../../src/vfx/particles/ParticleStorage';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';

class RecordBoundaryEvents extends ParticleEventModule {
  public readonly events: ParticleEvent[] = [];

  public constructor(trigger: ParticleEventTrigger) {
    super(trigger);
  }

  public override onEvent(_system: ParticleSystem, event: ParticleEvent): void {
    this.events.push(event);
  }
}

class CancelBeforeEmission extends ParticleSpawnModule {
  public constructor(private readonly cancel: () => void) {
    super();
  }

  public override apply(emitter: ParticleEmitter): void {
    this.cancel();
    emitter.emit();
  }
}

const emit = (system: ParticleSystem): ParticleWriter => {
  const particle = system.emit();

  if (particle === null) {
    throw new Error('The boundary fixture unexpectedly exhausted its particle capacity.');
  }

  return particle;
};

describe('particle event arithmetic boundaries', () => {
  it.each<ParticleEventTrigger>([
    { type: 'periodic', interval: 1e-320 },
    { type: 'distance', spacing: 1e-320 },
  ])('keeps $type work and diagnostics bounded when the crossing quotient overflows', trigger => {
    const system = new ParticleSystem({ capacity: 1, eventCapacity: 3 });
    const observer = new RecordBoundaryEvents(trigger);
    system.addEventModule(observer);
    const particle = emit(system);
    particle.velocity.x = 1;
    particle.lifetime = 10;

    system.update(Time.seconds(0.25));
    expect(observer.events).toHaveLength(3);
    expect(system.droppedEvents).toBe(Number.MAX_SAFE_INTEGER);
    system.update(Time.seconds(0.25));
    expect(observer.events).toHaveLength(6);
    expect(system.deliveredEvents).toBe(3);
    expect(system.droppedEvents).toBe(Number.MAX_SAFE_INTEGER);

    for (const event of observer.events) {
      expect(Number.isFinite(event.x)).toBe(true);
      expect(Number.isFinite(event.y)).toBe(true);
      expect(Number.isFinite(event.elapsed)).toBe(true);
      expect(event.x).toBeGreaterThanOrEqual(0);
      expect(event.x).toBeLessThanOrEqual(0.5);
    }

    system.destroy();
  });

  it('clips crossings to the living fraction of a terminal step without changing the death snapshot', () => {
    const system = new ParticleSystem({ capacity: 1 });
    const periodic = new RecordBoundaryEvents({ type: 'periodic', interval: 0.25 });
    const distance = new RecordBoundaryEvents({ type: 'distance', spacing: 2.5 });
    const threshold = new RecordBoundaryEvents({ type: 'lifetime', at: 0.5 });
    const death = new RecordBoundaryEvents({ type: 'death' });
    system.addEventModule(periodic).addEventModule(distance).addEventModule(threshold).addEventModule(death);
    const particle = emit(system);
    particle.velocity.x = 10;
    particle.lifetime = 0.5;

    system.update(Time.seconds(1));

    // Independent constant-velocity reference: x(t) = 10t while 0 <= t <= 0.5.
    for (const observer of [periodic, distance]) {
      expect(observer.events.map(event => event.elapsed)).toEqual([0.25, 0.5]);
      expect(observer.events.map(event => event.x)).toEqual([2.5, 5]);
    }

    expect(threshold.events).toHaveLength(1);
    expect(threshold.events[0]).toMatchObject({ elapsed: 0.25, x: 2.5, lifetime: 0.5 });
    // Existing death semantics retain the integrated terminal state.
    expect(death.events[0]).toMatchObject({ elapsed: 1, x: 10, lifetime: 0.5 });
    expect(system.aliveCount).toBe(0);
    system.destroy();
  });

  it('clips a later partial terminal step after an earlier observation', () => {
    const system = new ParticleSystem({ capacity: 1 });
    const observer = new RecordBoundaryEvents({ type: 'periodic', interval: 0.25 });
    system.addEventModule(observer);
    const particle = emit(system);
    particle.velocity.x = 10;
    particle.lifetime = 0.5;

    system.update(Time.seconds(0.3));
    system.update(Time.seconds(0.4));

    expect(observer.events).toHaveLength(2);

    for (const [index, event] of observer.events.entries()) {
      const time = (index + 1) * 0.25;

      expect(event.elapsed).toBeCloseTo(time, 6);
      expect(event.x).toBeCloseTo(time * 10, 5);
    }

    system.destroy();
  });

  it('inherits the remaining lifetime and position at the threshold crossing', () => {
    const source = new ParticleSystem({ capacity: 1 });
    const target = new ParticleSystem({ capacity: 1 });
    source.addEventModule(
      new SpawnOnEvent(target, new BurstSpawn({ schedule: [{ time: 0, count: 1 }] }), {
        trigger: { type: 'lifetime', at: 0.5 },
        inherit: { lifetime: 'remaining' },
      }),
    );
    const particle = emit(source);
    particle.velocity.x = 10;
    particle.lifetime = 0.5;

    source.update(Time.seconds(1));

    expect(target.aliveCount).toBe(1);
    expect(target._storage.posX[0]).toBe(2.5);
    expect(target._storage.lifetime[0]).toBe(0.25);
    expect(target._storage.elapsed[0]).toBe(0);
    source.destroy();
    target.destroy();
  });
});

describe('DistanceSpawn arithmetic boundaries', () => {
  it('retains a finite residual and a bounded attempt count for a subnormal spacing', () => {
    const source = { x: 0, y: 0 };
    const system = new ParticleSystem({ capacity: 8 });
    const spawner = new DistanceSpawn({ source, spacing: 1e-320, maxPerUpdate: 2 });
    spawner.apply(system, 0);
    source.x = 1;
    spawner.apply(system, 0);
    source.x = 2;
    spawner.apply(system, 0);

    expect(system.aliveCount).toBe(4);
    expect(spawner.dropped).toBe(Number.MAX_SAFE_INTEGER);

    for (let index = 0; index < system.aliveCount; index++) {
      expect(Number.isFinite(system._storage.posX[index])).toBe(true);
      expect(Number.isFinite(system._storage.posY[index])).toBe(true);
    }

    system.destroy();
  });

  it('disconnects finite endpoint coordinates whose difference overflows', () => {
    const source = { x: 1e308, y: 0 };
    const system = new ParticleSystem({ capacity: 4 });
    const spawner = new DistanceSpawn({ source, spacing: 1, maxPerUpdate: 2 });
    spawner.apply(system, 0);
    source.x = -1e308;
    spawner.apply(system, 0);

    expect(system.aliveCount).toBe(0);
    expect(Number.isFinite(spawner.dropped)).toBe(true);

    spawner.reset();
    source.x = 0;
    spawner.apply(system, 0);
    source.x = 1;
    spawner.apply(system, 0);
    expect(system.aliveCount).toBe(1);
    expect(system._storage.posX[0]).toBe(1);
    system.destroy();
  });
});

describe('SpawnOnEvent cancellation boundaries', () => {
  it('does not continue emission after its owning event subscription is destroyed', () => {
    const source = new ParticleSystem({ capacity: 1 });
    const target = new ParticleSystem({ capacity: 2 });
    source.addEventModule(
      new SpawnOnEvent(target, new CancelBeforeEmission(() => source.clearEventModules()), { trigger: { type: 'birth' } }),
    );
    emit(source);
    source.update(Time.seconds(0));
    expect(target.aliveCount).toBe(0);
    source.destroy();
    target.destroy();
  });

  it('does not emit through a child scope after its target generation is cleared', () => {
    const source = new ParticleSystem({ capacity: 1 });
    const target = new ParticleSystem({ capacity: 2 });
    source.addEventModule(
      new SpawnOnEvent(target, new CancelBeforeEmission(() => target.clearParticles()), { trigger: { type: 'birth' } }),
    );
    emit(source);
    source.update(Time.seconds(0));
    expect(target.aliveCount).toBe(0);
    source.destroy();
    target.destroy();
  });
});
