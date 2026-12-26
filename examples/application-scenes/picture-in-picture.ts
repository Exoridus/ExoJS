import {
  Application,
  Color,
  FixedResolutionCanvasSizing,
  Graphics,
  Keyboard,
  type RenderingContext,
  Scene,
  type Seconds,
  Sprite,
  View,
} from '@codexo/exojs';
import { assets } from '@codexo/exojs-assets';

class PictureInPictureScene extends Scene {
  private pipView!: View;
  private sprite!: Sprite;
  private velocity = 175;
  private frame!: Graphics;

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    const weed = this.loader.get(assets.textures.seaweed);

    for (let i = 0; i < 17; i++) {
      const plant = new Sprite(weed).setAnchor(0.5, 1).setPosition(i * 84 - 670, height / 2);
      plant.setScale(0.8 + (i % 5) * 0.3).setTint(new Color(i % 2 ? 0x56bda9 : 0x258892));
      this.root.addChild(plant);
    }

    this.sprite = new Sprite(this.loader.get(assets.textures.reefFish)).setAnchor(0.5);
    this.root.addChild(this.sprite);

    app.rendering.view.setCenter(0, 0);
    this.pipView = this.track(new View(0, 0, width * 0.28, height * 0.28)).setViewport(0.68, 0.04, 0.28, 0.28);
    // The inset follows the fish at twice the main camera's magnification.
    this.pipView.setZoom(2).follow(this.sprite.position);
    this.sprite.setPosition(-280, 0);
    this.sprite.interactive = true;

    const turn = (): void => {
      this.velocity *= -1;
    };

    this.sprite.onPointerTap.add(turn);
    this.inputs.onTrigger(Keyboard.Space, turn);

    this.frame = this.track(new Graphics());
    this.frame.lineWidth = 3;
    this.frame.lineColor = Color.white;
    this.frame.drawRectangle(width * 0.68, height * 0.04, width * 0.28, height * 0.28);
  }

  override update(delta: Seconds): void {
    const x = this.sprite.position.x + this.velocity * delta;

    if (Math.abs(x) > 540) {
      this.velocity *= -1;
    }

    this.sprite.setPosition(Math.max(-540, Math.min(540, x)), 50 + 62 * Math.sin(x / 130));
    this.sprite.setScale(Math.sign(this.velocity) * 1.4, 1.4);
    // Only the active view advances automatically.
    this.pipView.update(delta * 1000);
  }

  override draw(context: RenderingContext): void {
    context.render(this.root);
    context.render(this.root, { view: this.pipView });
    context.render(this.frame, { view: context.screenView });
  }
}

const app = new Application({
  scenes: { PictureInPictureScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(0x093650),
});

await app.start(PictureInPictureScene);
