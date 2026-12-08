import type { ParticleSystem } from '#ParticleSystem';

import type { ParticleEvent, ParticleEventTrigger } from './ParticleEvent';

/**
 * Owns one synchronous CPU event subscription. Register with `addEventModule`.
 * A system with an event module uses CPU simulation, including on a GPU renderer.
 * Delivery follows simulation and compaction; children begin simulation on their target's next update.
 * The system owns this module. Target systems referenced by a module remain borrowed.
 */
export abstract class ParticleEventModule {
  public readonly trigger: ParticleEventTrigger;

  public constructor(trigger: ParticleEventTrigger) {
    this.trigger = { ...trigger };
  }

  public abstract onEvent(system: ParticleSystem, event: ParticleEvent): void;

  public destroy(): void {
    // Subclasses release their owned event resources here.
  }
}
