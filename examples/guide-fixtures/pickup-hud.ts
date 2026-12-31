import { Application, Color, Scene, type Seconds } from '@codexo/exojs';
import { ActionMap, Keyboard, VectorAction } from '@codexo/exojs/input';
import { Graphics, Text } from '@codexo/exojs/rendering';

const radius = 18;

class CollectScene extends Scene {
  private readonly player = new Graphics();
  private readonly orb = new Graphics();
  private readonly counter = new Text('Score: 0', { fillColor: Color.white, fontSize: 24 });
  private score = 0;
  private readonly controls = new ActionMap({
    move: new VectorAction({ left: Keyboard.A, right: Keyboard.D, up: Keyboard.W, down: Keyboard.S }),
  });

  override init(): void {
    this.inputs.attach(this.controls);
    this.player.fillColor = new Color(80, 160, 255);
    this.player.drawCircle(0, 0, radius);
    this.player.setPosition(this.app.width / 2, this.app.height / 2);
    this.orb.fillColor = new Color(80, 220, 120);
    this.orb.drawCircle(0, 0, 14);
    this.orb.setPosition(560, 225);
    this.root.addChild(this.player, this.orb);
    // #region guide:hud
    this.counter.setPosition(20, 16);
    this.ui.addChild(this.counter);
    // #endregion guide:hud
  }

  override update(delta: Seconds): void {
    const { x, y } = this.controls.move.value;
    const distance = 260 * delta;

    this.player.setPosition(
      Math.max(radius, Math.min(this.app.width - radius, this.player.x + x * distance)),
      Math.max(radius, Math.min(this.app.height - radius, this.player.y + y * distance)),
    );

    if (Math.hypot(this.player.x - this.orb.x, this.player.y - this.orb.y) < radius + 14) {
      this.score++;
      this.counter.text = `Score: ${this.score}`;
      this.orb.x = this.score % 2 === 1 ? 240 : 560;
    }
  }
}

const app = new Application({
  scenes: { CollectScene },
  canvas: { width: 800, height: 450, mount: document.body, tabIndex: 0 },
  clearColor: new Color(10, 14, 26),
});

await app.start(CollectScene);
