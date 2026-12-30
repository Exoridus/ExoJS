import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { type Tween } from '@codexo/exojs/animation';
import { Sprite } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class InterruptAndReplaceScene extends Scene {
  private sprite!: Sprite;
  private moveTween: Tween | null = null;

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    this.sprite = new Sprite(assets.textures.ship.source).setAnchor(0.5).setPosition(width / 2, height / 2);
    this.root.addChild(this.sprite);
    app.input.onPointerTap.add(pointer => {
      if (this.moveTween !== null) {
        this.moveTween.stop();
      }

      this.moveTween = app.tweens.create(this.sprite.position).to({ x: pointer.x, y: pointer.y }, 0.35).play();
    });
  }
}

const app = new Application({
  scenes: { InterruptAndReplaceScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(InterruptAndReplaceScene);
