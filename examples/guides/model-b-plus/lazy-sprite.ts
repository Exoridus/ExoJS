// #region guide:lazy-sprite
import { Application, Scene } from '@codexo/exojs';
import { Sprite } from '@codexo/exojs/rendering';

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
