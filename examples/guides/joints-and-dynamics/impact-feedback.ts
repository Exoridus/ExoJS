import { Scene, type Seconds, Signal, SystemOrder } from '@codexo/exojs';
import { type PointLike } from '@codexo/exojs/math';
import { BoxShape, CircleShape, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';

// #region guide:impact-feedback
export class ImpactScene extends Scene {
  public readonly onImpact = this.track(new Signal<[Readonly<PointLike>, number]>());
  private elapsed = 0;
  private nextImpactAt = 0;

  public override init(): void {
    const world = new PhysicsWorld({ gravity: { x: 0, y: 980 } });
    this.systems.add(world, { order: SystemOrder.Physics });
    world.add(new PhysicsBody({ type: 'static', position: { x: 200, y: 300 }, colliders: [{ shape: new BoxShape(400, 20) }] }));
    world.add(
      new PhysicsBody({ type: 'dynamic', position: { x: 200, y: 50 }, colliders: [{ shape: new CircleShape(12), restitution: 0.4 }] }),
    );

    this.track(
      world.onContactSolved.subscribe(event => {
        if (!event.began || this.elapsed < this.nextImpactAt) {
          return;
        }

        const strongest = event.points.reduce((first, point) =>
          point.incomingNormalVelocity < first.incomingNormalVelocity ? point : first,
        );
        const closingSpeed = -strongest.incomingNormalVelocity;

        if (closingSpeed < 50) {
          return;
        }

        this.nextImpactAt = this.elapsed + 0.13;
        this.onImpact.dispatch(strongest, Math.min(0.65, closingSpeed / 500));
      }),
    );
  }

  public override fixedUpdate(step: Seconds): void {
    this.elapsed += step;
  }
}
// #endregion guide:impact-feedback
