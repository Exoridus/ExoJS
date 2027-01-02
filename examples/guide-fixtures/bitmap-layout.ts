import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { BitmapText, type BmFont, type RenderingContext } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class BitmapTextBasicScene extends Scene {
  private font!: BmFont;
  private title!: BitmapText;
  private info!: BitmapText;
  private wrapped!: BitmapText;
  private counter!: BitmapText;
  private frame = 0;

  override async load(): Promise<void> {
    const app = this.app;
    this.font = await this.loader.load(assets.fonts.kenneyBlocks);

    const font = this.font;
    const { width, height } = app;
    const marginX = width * 0.08;

    this.title = new BitmapText('BITMAP TEXT', font, { scale: 3 });
    this.title.tint = new Color(255, 220, 80);
    this.title.setPosition(marginX, height * 0.12);

    this.info = new BitmapText('One quad per glyph', font, { scale: 2.2 });
    this.info.setPosition(marginX, height * 0.32);

    this.wrapped = new BitmapText('Wrap this line at the edge of the box.', font, {
      scale: 2.15,
      layout: { maxWidth: 980 },
    });
    this.wrapped.setPosition(marginX, height * 0.46);

    this.counter = new BitmapText('Frame: 0', font, { scale: 2 });
    this.counter.tint = new Color(160, 210, 160);
    this.counter.setPosition(marginX, height * 0.82);
  }

  override update(): void {
    this.counter.text = `Frame: ${++this.frame}`;
  }

  override draw(context: RenderingContext): void {
    context.render(this.title);
    context.render(this.info);
    context.render(this.wrapped);
    context.render(this.counter);
  }

  override destroy(): void {
    this.title?.destroy();
    this.info?.destroy();
    this.wrapped?.destroy();
    this.counter?.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { BitmapTextBasicScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(20, 24, 36),
});

await app.start(BitmapTextBasicScene);
