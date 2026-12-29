import { Color, Scene } from '@codexo/exojs';
import {
  BlurFilter,
  FilterPass,
  Graphics,
  type RenderingContext,
  RenderNodePass,
  RenderPipeline,
  RenderTexture,
  TextureFormat,
} from '@codexo/exojs/rendering';

// #region guide:blur-pipeline
class PostProcessScene extends Scene {
  private readonly pipeline = this.track(new RenderPipeline());

  override init(): void {
    const sceneColor = this.track(new RenderTexture(320, 180, { format: TextureFormat.Rgba8Srgb }));
    const circle = this.track(new Graphics());
    circle.fillColor = Color.cyan;
    circle.drawCircle(160, 90, 30);

    const blur = this.track(new BlurFilter({ strength: 4 }));
    this.pipeline.addPass(new RenderNodePass(circle, { target: sceneColor, clear: Color.black }));
    this.pipeline.addPass(new FilterPass(sceneColor, blur));
  }

  override draw(context: RenderingContext): void {
    this.pipeline.execute(context);
  }
}
// #endregion guide:blur-pipeline

export { PostProcessScene };
