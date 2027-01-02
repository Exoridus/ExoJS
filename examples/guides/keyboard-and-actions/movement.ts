import { Application, Color, Scene, type Seconds } from '@codexo/exojs';
import { ActionMap, ButtonAction, GamepadButton, Keyboard } from '@codexo/exojs/input';
import { Graphics } from '@codexo/exojs/rendering';

class Player extends Graphics {
  private remaining = 0;

  constructor() {
    super();
    this.fillColor = new Color(120, 214, 248);
    this.drawCircle(0, 0, 16);
    this.setPosition(320, 180);
  }

  get onGround(): boolean {
    return this.remaining <= 0;
  }

  jump(): void {
    this.remaining = 0.4;
  }

  advance(delta: Seconds): void {
    this.remaining = Math.max(0, this.remaining - delta);
    this.setScale(1 + 0.5 * Math.sin((Math.PI * this.remaining) / 0.4));
  }
}

class WasdScene extends Scene {
  private player = new Player();
  private move = { left: 0, right: 0, up: 0, down: 0 };

  // #region guide:wasd-movement
  override init(): void {
    this.addChild(this.player);
    this.bindJump();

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
    this.player.move(dx, dy);
    this.player.advance(delta);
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
  private readonly player = new Player();

  // #region guide:shared-intent
  private readonly controls = new ActionMap({
    jump: new ButtonAction([Keyboard.Space, GamepadButton.South]),
  });

  override init(): void {
    this.addChild(this.player);
    this.inputs.attach(this.controls);
  }

  override fixedUpdate(delta: Seconds): void {
    this.player.advance(delta);

    if (this.controls.jump.tick.pressed && this.player.onGround) {
      this.player.jump();
    }
  }
  // #endregion guide:shared-intent
}

const app = new Application({ scenes: { WasdScene, IntentScene }, canvas: { width: 640, height: 360, mount: document.body, tabIndex: 0 } });
await app.start(location.hash === '#actions' ? IntentScene : WasdScene);
