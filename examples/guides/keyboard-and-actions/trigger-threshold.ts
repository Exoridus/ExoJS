import { Application, Color, Scene } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics } from '@codexo/exojs/rendering';

class GameScene extends Scene {
  private player = new Graphics().setPosition(100, 200);

  // #region guide:trigger-threshold
  override init(): void {
    this.player.fillColor = new Color(120, 214, 248);
    this.player.drawCircle(0, 0, 14);
    this.addChild(this.player);
    this.inputs.onTrigger(Keyboard.Space, () => {
      this.player.y = Math.max(14, this.player.y - 32);
    });

    this.inputs.onTrigger(
      Keyboard.Escape,
      () => {
        this.player.setPosition(100, 200);
      },
      { threshold: 200 },
    );
  }
  // #endregion guide:trigger-threshold
}

const app = new Application({ scenes: { GameScene }, canvas: { mount: document.body, width: 640, height: 360, tabIndex: 0 } });
await app.start(GameScene);
