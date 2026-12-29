// #region guide:demand-preview
import { Color, type Scene } from '@codexo/exojs';
import { Camera2D, type RenderingContext, type RenderNode, RenderTexture, Sprite, View } from '@codexo/exojs/rendering';

export const createPreview = (scene: Scene, content: RenderNode): { view: View; image: Sprite } => {
  const target = scene.track(new RenderTexture(512, 512));
  const camera = scene.track(new Camera2D({ size: { width: 256, height: 256 } }));
  const view = scene.track(
    new View({
      root: content,
      camera,
      target,
      clear: Color.transparentBlack,
      updateMode: 'on-demand',
    }),
  );
  const image = new Sprite(target).setScale(0.5);
  scene.ui.addChild(image);

  return { view, image };
};

// Invoke from Scene.draw, before the automatic scene.ui presentation.
export const drawPreview = (context: RenderingContext, view: View, visible: boolean): boolean =>
  visible ? context.renderView(view) : false;
// #endregion guide:demand-preview

// #region guide:preview-input
import type { PointLike } from '@codexo/exojs/math';

// Input UVs span the displayed view's content: top-left (0, 0), bottom-right (1, 1).
export const previewInput = (view: View, u: number, v: number, out: PointLike): PointLike => view.uvToWorld(u, v, out);
// #endregion guide:preview-input
