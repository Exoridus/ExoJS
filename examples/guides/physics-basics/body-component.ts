import { Color, Scene, SystemOrder } from '@codexo/exojs';
import { CircleShape, Collider, PhysicsBodyComponent, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Graphics } from '@codexo/exojs/rendering';

// #region guide:body-component
class ArenaScene extends Scene {
  public override init(): void {
    this.systems.add(new PhysicsWorld({ gravity: { x: 0, y: 980 } }), {
      order: SystemOrder.Physics,
    });

    const floor = new Graphics();
    const [x, y, width, height] = [-350, -16, 700, 32] as const;

    floor.fillColor = new Color(90, 110, 140);
    floor.drawRectangle(x, y, width, height).setLocalBounds(x, y, width, height);
    floor.setPosition(400, 560);
    floor.addComponent(new PhysicsBodyComponent({ type: 'static', colliders: [Collider.boxFromBounds(floor)] }));

    const ball = new Graphics();

    ball.fillColor = Color.white;
    ball.drawCircle(0, 0, 12);
    ball.setPosition(400, 100);
    ball.addComponent(new PhysicsBodyComponent({ colliders: [{ shape: new CircleShape(12), restitution: 0.5 }] }));

    this.addChild(floor);
    this.addChild(ball);
  }

  public override update(): void {
    for (const [node, physics] of this.query(PhysicsBodyComponent)) {
      // Destroying the node also destroys its body.
      if (physics.body.y > 1000) {
        node.destroy();
      }
    }
  }
}
// #endregion guide:body-component

export { ArenaScene };
