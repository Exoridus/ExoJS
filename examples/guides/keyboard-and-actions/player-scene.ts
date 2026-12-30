import { Color, Scene, type Seconds } from '@codexo/exojs';
import { ActionMap, GamepadAxis, Keyboard, VectorAction } from '@codexo/exojs/input';
import { Graphics } from '@codexo/exojs/rendering';

// #region guide:two-device-scene
class PlayerScene extends Scene {
  private readonly player = new Graphics();
  private readonly controls = new ActionMap({
    move: new VectorAction([
      { left: Keyboard.A, right: Keyboard.D, up: Keyboard.W, down: Keyboard.S },
      { x: GamepadAxis.LeftStickX, y: GamepadAxis.LeftStickY },
    ]),
  });

  override init(): void {
    this.inputs.attach(this.controls);
    this.player.fillColor = Color.white;
    this.player.drawCircle(0, 0, 16).setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(this.player);
  }

  override update(delta: Seconds): void {
    const { x, y } = this.controls.move.value;

    this.player.move(x * 260 * delta, y * 260 * delta);
  }
}
// #endregion guide:two-device-scene

export { PlayerScene };
