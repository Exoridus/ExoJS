import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Assets } from '@codexo/exojs/assets';
import { Container, type RenderingContext, Sprite } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class ContainersScene extends Scene {
  private rainbow!: Sprite;
  private bunnies!: Container;

  override init(): void {
    const app = this.app;
    const { width, height } = app;
    const { bunny, rainbow } = this.loader.get(Assets.from({ bunny: assets.textures.ship, rainbow: assets.textures.hueRamp }));

    this.rainbow = new Sprite(rainbow);

    this.bunnies = new Container();
    this.bunnies.setPosition((width / 2) | 0, (height / 2) | 0);

    for (let i = 0; i < 25; i++) {
      const sprite = new Sprite(bunny);

      sprite.setPosition((i % 5) * (sprite.width + 15), ((i / 5) | 0) * (sprite.height + 10));

      this.bunnies.addChild(sprite);
    }
  }

  override update(delta: Seconds): void {
    const bounds = this.bunnies.getBounds();

    this.rainbow.x = bounds.x;
    this.rainbow.y = bounds.y;
    this.rainbow.width = bounds.width;
    this.rainbow.height = bounds.height;

    this.bunnies.rotate(delta * 36);
  }

  override draw(context: RenderingContext): void {
    context.render(this.rainbow);
    context.render(this.bunnies);
  }
}

const app = new Application({
  scenes: { ContainersScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(ContainersScene);
