// #region guide:first-scene
import { Application, Color, Scene, type Seconds } from '@codexo/exojs';
import { Graphics } from '@codexo/exojs/rendering';

class MainScene extends Scene {
  private readonly box = new Graphics();

  override init(): void {
    this.box.fillColor = Color.white;
    this.box.drawRectangle(-40, -40, 80, 80);
    this.box.setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(this.box);
  }

  override update(delta: Seconds): void {
    this.box.rotate(90 * delta);
  }
}

const app = new Application({
  scenes: { MainScene },
  canvas: { width: 800, height: 450, mount: 'body' },
  clearColor: new Color(0x6495ed),
});

await app.start(MainScene);
// #endregion guide:first-scene

export { MainScene };
