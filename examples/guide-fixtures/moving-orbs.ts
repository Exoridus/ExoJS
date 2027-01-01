import { Application, Color, Scene, type Seconds } from '@codexo/exojs';
import { ActionMap, Keyboard, VectorAction } from '@codexo/exojs/input';
import { Graphics, Text } from '@codexo/exojs/rendering';

const radius = 18;

class CollectScene extends Scene {
  private readonly player = new Graphics();
  private readonly orbs: Graphics[] = [];
  private countdown = 0;
  private lane = 0;
  private readonly counter = new Text('Score: 0', { fillColor: Color.white, fontSize: 24 });
  private score = 0;
  private target?: { x: number; y: number };
  private readonly controls = new ActionMap({
    move: new VectorAction({ left: Keyboard.A, right: Keyboard.D, up: Keyboard.W, down: Keyboard.S }),
  });

  override init(): void {
    this.inputs.attach(this.controls);
    this.track(
      this.app.input.onPointerDown.subscribe(({ x, y }) => {
        this.target = { x, y };
      }),
    );
    this.player.fillColor = new Color(80, 160, 255);
    this.player.drawCircle(0, 0, radius);
    this.player.setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(this.player);
    this.counter.setPosition(20, 16);
    this.ui.addChild(this.counter);
  }

  override update(delta: Seconds): void {
    let { x, y } = this.controls.move.value;

    if (x || y) {
      this.target = undefined;
    } else if (this.target) {
      const dx = this.target.x - this.player.x;
      const dy = this.target.y - this.player.y;
      const length = Math.max(Math.hypot(dx, dy), 260 * delta, 1);
      x = dx / length;
      y = dy / length;
    }

    const distance = 260 * delta;

    this.player.setPosition(
      Math.max(radius, Math.min(this.app.width - radius, this.player.x + x * distance)),
      Math.max(radius, Math.min(this.app.height - radius, this.player.y + y * distance)),
    );

    // #region guide:orbs
    this.countdown -= delta;

    if (this.countdown <= 0) {
      this.countdown += 1.2;
      const orb = new Graphics();
      orb.fillColor = new Color(80, 220, 120);
      orb.drawCircle(0, 0, 14);
      orb.setPosition(780, 225 + this.lane * 115);
      this.lane = this.lane === 1 ? -1 : this.lane + 1;
      this.root.addChild(orb);
      this.orbs.push(orb);
    }

    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const orb = this.orbs[i]!;
      orb.move(-150 * delta, 0);
      const caught = Math.hypot(this.player.x - orb.x, this.player.y - orb.y) < radius + 14;

      if (caught) {
        this.counter.text = `Score: ${++this.score}`;
      }

      if (caught || orb.x < -14) {
        this.orbs.splice(i, 1);
        orb.destroy();
      }
    }
    // #endregion guide:orbs
  }
}

const app = new Application({
  scenes: { CollectScene },
  canvas: { width: 800, height: 450, mount: document.body, tabIndex: 0 },
  clearColor: new Color(10, 14, 26),
});

await app.start(CollectScene);
