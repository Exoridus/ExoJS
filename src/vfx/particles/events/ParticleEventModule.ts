import type { ParticleSystem } from '#vfx/particles/ParticleSystem';

import type { ParticleEvent, ParticleEventTrigger } from './ParticleEvent';
import { ParticleEventDispatcher } from './ParticleEventDispatcher';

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

  /** Systems create their dispatcher through their first module, so systems without event modules never retain it. @internal */
  public _createDispatcher(system: ParticleSystem, capacity: number, maxDepth: number): ParticleEventDispatcher {
    return new ParticleEventDispatcher(system, capacity, maxDepth);
  }

  public destroy(): void {
    // Subclasses release their owned event resources here.
  }
}
