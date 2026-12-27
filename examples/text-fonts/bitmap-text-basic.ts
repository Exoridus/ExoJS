import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { BitmapText, type BmFont, type RenderingContext, ScaleModes, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

class BitmapTextBasicScene extends Scene {
  private font!: BmFont;
  private bitmap!: BitmapText;
  private counter!: BitmapText;
  private readonly raster = this.track(new Text('PLAY', { fontFamily: 'monospace', fillColor: new Color(236, 239, 242) }));
  private readonly labels = ['BitmapText / atlas glyphs', 'Text / browser raster'].map(text =>
    this.track(new Text(text, { fillColor: new Color(168, 175, 181) })),
  );
  private multiplier = 3;
  private readonly rescale = (): void => {
    this.multiplier = this.multiplier === 3 ? 1 : this.multiplier + 1;
  };
  private elapsed = 0;
  private playing = true;
  private count = -1;

  override async load(): Promise<void> {
    this.font = await this.loader.load(assets.fonts.kenneyBlocks);
    this.font.textures.forEach(texture => {
      texture.scaleMode = ScaleModes.Nearest;
    });
    this.bitmap = this.track(new BitmapText('PLAY', this.font));
    this.counter = this.track(new BitmapText('COUNT 0000', this.font));
    this.counter.tint = new Color(136, 233, 126);
  }

  override init(): void {
    this.app.input.onPointerTap.add(this.rescale);
    this.inputs.onTrigger(Keyboard.Space, this.rescale);
    this.inputs.onTrigger(Keyboard.P, () => {
      this.playing = !this.playing;
    });
  }

  override update(delta: Seconds): void {
    if (this.playing) {
      this.elapsed += delta;
    }

    const k = 2,
      width = this.app.width / k,
      contentHeight = this.app.height / k;
    const multiplier = this.multiplier;
    const fontSize = this.font.fontData.lineHeight;
    const top = Math.max(28, (contentHeight - fontSize * multiplier - 54) / 2);
    const count = Math.floor(this.elapsed * 10);

    this.bitmap.setPosition(24 * k, top * k).setScale(multiplier * k);
    this.raster.style.fontSize = fontSize;
    this.raster.setPosition((width / 2 + 12) * k, top * k).setScale(multiplier * k);
    this.labels.forEach((label, index) => {
      label.style.fontSize = 14 * k;
      label.setPosition((index ? width / 2 + 12 : 24) * k, 10 * k);
    });
    this.counter.setPosition(24 * k, (top + fontSize * multiplier + 14) * k).setScale(k);

    if (count !== this.count) {
      this.counter.text = `COUNT ${String(count).padStart(4, '0')}`;
      this.count = count;
    }
  }

  override destroy(): void {
    this.app.input.onPointerTap.remove(this.rescale);
    super.destroy();
  }

  override draw(context: RenderingContext): void {
    context.render(this.bitmap);
    context.render(this.raster);
    context.render(this.counter);
    this.labels.forEach(label => context.render(label));
  }
}

const app = new Application({
  scenes: { BitmapTextBasicScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(18, 24, 29),
});

await startExample(app, () => app.start(BitmapTextBasicScene));
