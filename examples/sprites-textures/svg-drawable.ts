import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { type RenderingContext, Sprite, Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class SvgDrawableScene extends Scene {
  private texture!: Texture;
  private sprite!: Sprite;

  override async load(): Promise<void> {
    const app = this.app;
    const { width, height } = app;

    // SvgAsset has no seamless adapter (unlike Texture/Sound), so it is
    // awaited via `load()` rather than fetched synchronously via `get()`.
    // The exo.js wordmark SVG carries only a viewBox (no width/height), so
    // it would rasterise to a 0x0 image. Request an explicit pixel size -
    // the SVG is vector, so it stays crisp at any rasterised resolution.
    //
    const mark = (await this.loader.load({
      type: 'svg',
      source: assets.textures.exoWordmark.source,
      width: 850,
      height: 324,
    })) as HTMLImageElement;

    this.texture = new Texture(mark);
    this.sprite = new Sprite(this.texture);
    this.sprite.setAnchor(0.5);
    this.sprite.setPosition((width / 2) | 0, (height / 2) | 0);
  }

  override draw(context: RenderingContext): void {
    context.render(this.sprite);
  }
}

const app = new Application({
  scenes: { SvgDrawableScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(SvgDrawableScene);
