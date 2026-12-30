import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { type RenderingContext, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class WebFontsScene extends Scene {
  private default!: Text;
  private loaded!: Text;

  override async load(): Promise<void> {
    const app = this.app;
    await this.loader.load({ type: 'font', source: assets.fonts.kenneyFuture.source, family: 'Kenney Future' });

    const { width, height } = app;

    this.default = new Text('Default Font', { fillColor: Color.white, fontSize: 52, align: 'center' });
    this.default.setAnchor(0.5, 0.5);
    this.default.setPosition(width / 2, height / 2 - 60);
    this.loaded = new Text('Kenney Future Font', { fillColor: Color.white, fontFamily: 'Kenney Future', fontSize: 52, align: 'center' });
    this.loaded.setAnchor(0.5, 0.5);
    this.loaded.setPosition(width / 2, height / 2 + 60);
  }

  override draw(context: RenderingContext): void {
    context.render(this.default);
    context.render(this.loaded);
  }
}

const app = new Application({
  scenes: { WebFontsScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(WebFontsScene);
