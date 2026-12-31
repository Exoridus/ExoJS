import type { Scene } from '#core/scene/Scene';
import type { SystemContext } from '#core/System';

import type { PhysicsBodyComponent } from '#physics/2d/PhysicsBodyComponent';
import type { PhysicsWorld } from '#physics/2d/PhysicsWorld';
import { watchClockReset } from '#physics/TimeStepper';

/** Automatically resolved components belong to one registration of a world. @internal */
export class SceneWorldMembership {
  public readonly components = new Set<PhysicsBodyComponent>();

  private readonly _stopWatching: () => void;

  public constructor(
    private readonly _context: SystemContext,
    private readonly _world: PhysicsWorld,
  ) {
    this._stopWatching = watchClockReset(_context, () => {
      if (!_world.destroyed) {
        _world.resetInterpolation();
      }
    });
  }

  public get frameAlpha(): number {
    return this._context.systems.app?.frameAlpha ?? 1;
  }

  public belongsTo(scene: Scene): boolean {
    return !this._world.destroyed && this._context.scene === scene && this._context.systems.has(this._world);
  }

  public detach(): void {
    this._stopWatching();
    let failed = false;
    let failure: unknown;

    for (const component of this.components) {
      try {
        component.enabled = false;
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    }

    this.components.clear();

    if (failed) {
      throw failure;
    }
  }

  public removeWorld(): void {
    this.components.clear();
    this._context.systems.remove(this._world);
  }
}
