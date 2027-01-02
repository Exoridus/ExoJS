// #region guide:first-movement
import { Application, Color, Scene, type Seconds } from '@codexo/exojs';
import { ActionMap, Keyboard, VectorAction } from '@codexo/exojs/input';
import { Graphics } from '@codexo/exojs/rendering';

const radius = 18;

class MovementScene extends Scene {
  private readonly player = new Graphics();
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
  }
}

const app = new Application({
  scenes: { MovementScene },
  canvas: { width: 800, height: 450, mount: document.body, tabIndex: 0 },
  clearColor: new Color(10, 14, 26),
});

await app.start(MovementScene);
// #endregion guide:first-movement
