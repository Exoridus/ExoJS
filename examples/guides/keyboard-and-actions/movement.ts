import { Scene, type Seconds } from '@codexo/exojs';
import { ActionMap, ButtonAction, GamepadButton, Keyboard } from '@codexo/exojs/input';
import { Sprite } from '@codexo/exojs/rendering';

interface Player {
  onGround: boolean;
  velocity: { y: number };
  jump(): void;
  move(dx: number, dy: number): void;
}

class WasdScene extends Scene {
  private sprite = new Sprite();
  private move = { left: 0, right: 0, up: 0, down: 0 };
  private player!: Player;

  // #region guide:wasd-movement
  override init(): void {
    this.move = { left: 0, right: 0, up: 0, down: 0 };

    this.inputs.onActive(Keyboard.A, () => {
      this.move.left = 1;
    });
    this.inputs.onStop(Keyboard.A, () => {
      this.move.left = 0;
    });
    this.inputs.onActive(Keyboard.D, () => {
      this.move.right = 1;
    });
    this.inputs.onStop(Keyboard.D, () => {
      this.move.right = 0;
    });
    this.inputs.onActive(Keyboard.W, () => {
      this.move.up = 1;
    });
    this.inputs.onStop(Keyboard.W, () => {
      this.move.up = 0;
    });
    this.inputs.onActive(Keyboard.S, () => {
      this.move.down = 1;
    });
    this.inputs.onStop(Keyboard.S, () => {
      this.move.down = 0;
    });
  }

  override update(delta: Seconds): void {
    const speed = 280 * delta;
    const dx = (this.move.right - this.move.left) * speed;
    const dy = (this.move.down - this.move.up) * speed;
    this.sprite.move(dx, dy);
  }
  // #endregion guide:wasd-movement

  private bindJump(): void {
    // #region guide:multi-channel-binding
    this.inputs.onTrigger([Keyboard.Space, Keyboard.J], () => {
      this.player.jump();
    });
    // #endregion guide:multi-channel-binding
  }
}

class IntentScene extends Scene {
  declare private readonly player: Player;

  // #region guide:shared-intent
  private readonly controls = new ActionMap({
    jump: new ButtonAction([Keyboard.Space, GamepadButton.South]),
  });

  override init(): void {
    this.inputs.attach(this.controls);
  }

  override fixedUpdate(): void {
    if (this.controls.jump.tick.pressed && this.player.onGround) {
      this.player.jump();
    }
  }
  // #endregion guide:shared-intent
}

export { IntentScene, WasdScene };
