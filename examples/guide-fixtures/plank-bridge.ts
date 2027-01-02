import { Application, Color, Scene, SystemOrder } from '@codexo/exojs';
import { BoxShape, MouseJoint, type PhysicsBody, PhysicsWorld, RevoluteJoint, WeldJoint } from '@codexo/exojs/physics/2d';
import { Graphics, Text } from '@codexo/exojs/rendering';

class BridgeScene extends Scene {
  override init(): void {
    const world = this.systems.add(new PhysicsWorld({ gravity: { x: 0, y: 680 } }), { order: SystemOrder.Physics });
    const deck: PhysicsBody[] = [];
    const links: Array<RevoluteJoint | WeldJoint> = [];
    const label = new Text('', { fontSize: 26, fillColor: Color.white });
    label.setPosition(30, 26);
    this.ui.addChild(label);

    for (let i = 0; i <= 10; i++) {
      const post = i === 0 || i === 10;
      const plank = new Graphics();
      plank.fillColor = post ? new Color(104, 151, 185) : new Color(252, 186, 86);
      plank.drawRectangle(-30, -12, 60, post ? 264 : 24);
      this.root.addChild(plank);
      deck.push(
        world.attach(plank, {
          type: post ? 'static' : 'dynamic',
          position: { x: 80 + i * 64, y: 204 },
          shape: new BoxShape(60, 24),
          density: 0.01,
        }),
      );
    }

    let welded = false;

    const join = () => {
      for (const link of links) {
        world.removeJoint(link);
      }

      links.length = 0;

      for (let i = 1; i < deck.length; i++) {
        const bodyA = deck[i - 1]!;
        const bodyB = deck[i]!;
        const anchor = { x: (bodyA.x + bodyB.x) / 2, y: (bodyA.y + bodyB.y) / 2 };
        const options = { bodyA, bodyB, anchor, collideConnected: false };
        links.push(world.addJoint(welded ? new WeldJoint(options) : new RevoluteJoint(options)));
      }

      label.text = `${welded ? 'Welds' : 'Hinges'}   /   Tap here to switch. Drag a plank.`;
    };

    join();

    let drag: MouseJoint | undefined;

    const release = () => {
      if (drag) {
        world.removeJoint(drag);
        drag = undefined;
      }
    };

    this.track(
      this.app.input.onPointerDown.subscribe(({ x, y }) => {
        release();

        if (y < 88) {
          welded = !welded;
          join();

          return;
        }

        const body = deck.slice(1, -1).find(part => Math.hypot(part.x - x, part.y - y) < 44);

        if (body) {
          drag = world.addJoint(new MouseJoint({ body, target: { x, y }, hertz: 6, dampingRatio: 0.8, maxForce: 90000 }));
        }
      }),
    );
    this.track(
      this.app.input.onPointerMove.subscribe(({ x, y }) => {
        if (drag) {
          drag.target = { x, y };
        }
      }),
    );
    this.track(this.app.input.onPointerUp.subscribe(release));
    this.track(this.app.input.onPointerCancel.subscribe(release));
    this.track(this.app.input.onPointerLeave.subscribe(release));
  }
}

const app = new Application({
  scenes: { BridgeScene },
  canvas: { width: 800, height: 450, mount: document.body },
  clearColor: new Color(19, 32, 55),
});
await app.start(BridgeScene);
