import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics, type RenderingContext, Sprite, View } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class PictureInPictureScene extends Scene {
  private pipView!: View;
  private readonly shoal: Array<{ sprite: Sprite; speed: number; depth: number }> = [];
  private selected = 0;
  private frame!: Graphics;

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    app.rendering.view.setCenter(0, 0);
    this.pipView = this.track(new View(0, 0, width * 0.28, height * 0.28)).setViewport(0.68, 0.04, 0.28, 0.28);
    this.pipView.setZoom(1.46);
    const water = new Graphics();

    for (let i = 0; i < 60; i++) {
      water.fillColor = new Color(9, 115 - i, 148 - i);
      water.drawRectangle(-960, -500 + i * 16, 1920, 17);
    }

    this.root.addChild(water);
    const { reefFish, blueFish, redFish, reefFronds, reefBubble, seaweed, reefRock } = assets.textures;

    for (let i = 0; i < 18; i++) {
      const plant = new Sprite(this.loader.get(i % 3 ? reefFronds : seaweed)).setAnchor(0.5, 1);
      plant
        .setScale(0.8 + ((i * 7) % 5) * 0.35)
        .setPosition(i * 84 - 710, 367)
        .setTint(new Color(i % 2 ? 0x56bda9 : 0x258892));
      this.root.addChild(plant);

      if (i % 3 === 0) {
        this.root.addChild(
          new Sprite(this.loader.get(reefRock))
            .setAnchor(0.5, 1)
            .setScale(1.7)
            .setPosition(i * 84 - 680, 385),
        );
      }

      this.root.addChild(
        new Sprite(this.loader.get(reefBubble))
          .setAnchor(0.5)
          .setScale(0.08 + (i % 4) * 0.04)
          .setPosition(i * 83 - 680, 230 - ((i * 91) % 540)),
      );
    }

    [reefFish, blueFish, redFish].forEach((asset, i) => {
      const sprite = new Sprite(this.loader.get(asset)).setAnchor(0.5).setPosition(-340 + i * 330, 0);
      sprite.interactive = true;
      sprite.onPointerTap.add(() => this.focus(i));
      this.shoal.push({ sprite, speed: [130, -95, 75][i]!, depth: [-120, 27, 146][i]! });
      this.root.addChild(sprite);
    });
    this.focus(0);
    this.inputs.onTrigger(Keyboard.Space, () => this.focus((this.selected + 1) % this.shoal.length));
    this.frame = this.track(new Graphics());
    this.frame.lineWidth = 3;
    this.frame.lineColor = Color.white;
    this.frame.drawRectangle(width * 0.68, height * 0.04, width * 0.28, height * 0.28);
  }

  private focus(index: number): void {
    this.selected = index;
    this.pipView.follow(this.shoal[index]!.sprite.position);
  }

  override update(delta: Seconds): void {
    for (const fish of this.shoal) {
      const x = fish.sprite.x + fish.speed * delta;

      if (Math.abs(x) > 540) {
        fish.speed *= -1;
      }

      fish.sprite.setPosition(Math.max(-540, Math.min(540, x)), fish.depth + 38 * Math.sin(x / 118));
      fish.sprite.setScale(Math.sign(fish.speed) * 1.35, 1.35);
    }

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
