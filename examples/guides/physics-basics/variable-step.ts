import { Scene, type Seconds } from '@codexo/exojs';
import { PhysicsWorld, TimeStepper } from '@codexo/exojs/physics/2d';

class VariableStepScene extends Scene {
  private readonly world = new PhysicsWorld({ interpolation: true, gravity: { x: 0, y: 1000 } });

  // #region guide:variable-step
  private readonly clock = new TimeStepper({ fixedDelta: 1 / 120, maxSubSteps: 8 });

  public override update(delta: Seconds): void {
    for (let due = this.clock.advance(delta); due > 0; due--) {
      this.world.step(this.clock.fixedDelta);
    }

    this.world.interpolate(this.clock.alpha);
  }
  // #endregion guide:variable-step
}

export { VariableStepScene };
