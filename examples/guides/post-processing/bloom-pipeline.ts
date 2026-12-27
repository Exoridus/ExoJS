import { Color, Scene } from '@codexo/exojs';
import {
  BlendModes,
  BlurFilter,
  FilterPass,
  Graphics,
  type RenderingContext,
  RenderNodePass,
  RenderPipeline,
  RenderTexture,
  Sprite,
  TextureFormat,
} from '@codexo/exojs/rendering';

// #region guide:bloom-pipeline
class BloomScene extends Scene {
  private readonly pipeline = this.track(new RenderPipeline());

  override init(): void {
    const width = 320;
    const height = 180;
    const format = TextureFormat.Rgba8Srgb;
    const glowSource = this.track(new RenderTexture(width, height, { format }));
    const softened = this.track(new RenderTexture(width, height, { format }));

    const lamp = this.track(new Graphics());
    lamp.fillColor = new Color(255, 210, 120);
    lamp.drawCircle(160, 90, 16);
    const halo = this.track(new Sprite(softened).setBlendMode(BlendModes.Additive));
    const blur = this.track(new BlurFilter({ strength: 7 }));

    this.pipeline.addPass(new RenderNodePass(lamp, { target: glowSource, clear: Color.transparentBlack }));
    this.pipeline.addPass(new FilterPass(glowSource, blur, { target: softened }));
    this.pipeline.addPass(new RenderNodePass(lamp, { clear: Color.black }));
    this.pipeline.addPass(new RenderNodePass(halo));
  }

  override draw(context: RenderingContext): void {
    this.pipeline.execute(context);
  }
}
// #endregion guide:bloom-pipeline

export { BloomScene };
