import { Color, Scene } from '@codexo/exojs';
import {
  BlurFilter,
  ColorMatrixFilter,
  FilterPass,
  Graphics,
  type RenderingContext,
  RenderNodePass,
  RenderPipeline,
  RenderTexture,
  TextureFormat,
} from '@codexo/exojs/rendering';

// #region guide:nested-passes
class FilterChainScene extends Scene {
  private readonly pipeline = this.track(new RenderPipeline());

  override init(): void {
    const sceneColor = this.track(new RenderTexture(320, 180, { format: TextureFormat.Rgba8Srgb }));
    const scene = this.track(new Graphics());
    scene.fillColor = Color.white;
    scene.drawRectangle(80, 45, 160, 90);

    const blur = this.track(new BlurFilter({ strength: 3 }));
    const cool = this.track(new ColorMatrixFilter().tint(new Color(140, 190, 255)));
    this.pipeline.addPass(new RenderNodePass(scene, { target: sceneColor, clear: Color.black }));
    this.pipeline.addPass(new FilterPass(sceneColor, [blur, cool]));
  }

  override draw(context: RenderingContext): void {
    this.pipeline.execute(context);
  }
}
// #endregion guide:nested-passes

export { FilterChainScene };
