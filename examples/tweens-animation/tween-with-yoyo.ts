import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { Sprite } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class TweenWithYoyoScene extends Scene {
  private sprite!: Sprite;

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    this.sprite = new Sprite(assets.textures.ship.source).setAnchor(0.5).setPosition(width / 2, height / 2);
    this.root.addChild(this.sprite);
    app.tweens.create(this.sprite.scale).to({ x: 1.5, y: 1.5 }, 0.8).yoyo(true).repeat(-1).start();
    app.tweens.create(this.sprite).to({ rotation: 20 }, 0.8).yoyo(true).repeat(-1).start();
  }
}

const app = new Application({
  scenes: { TweenWithYoyoScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(TweenWithYoyoScene);
