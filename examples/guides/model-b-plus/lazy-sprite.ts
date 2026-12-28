// #region guide:lazy-sprite
import { Application, Scene, Sprite } from '@codexo/exojs';

class MainScene extends Scene {
  override init(): void {
    this.root.addChild(new Sprite('kenney-satellite-c.png'));
  }
}

const app = new Application({
  scenes: { MainScene },
  loader: { basePath: 'vendor/exojs-assets/media/images/' },
  canvas: { width: 800, height: 450, mount: document.body, tabIndex: 0 },
});
await app.start(MainScene);
// #endregion guide:lazy-sprite
