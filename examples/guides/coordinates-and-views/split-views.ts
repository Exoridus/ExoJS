// #region guide:split-views
import { type Scene } from '@codexo/exojs';
import { Camera2D, type RenderingContext, type RenderNode, View } from '@codexo/exojs/rendering';

export const createSplitViews = (scene: Scene, world: RenderNode, width: number, height: number): { left: View; right: View } => {
  const leftCamera = scene.track(new Camera2D({ size: { width: width / 2, height } }));
  const rightCamera = scene.track(new Camera2D({ size: { width: width / 2, height } }));

  return {
    left: scene.track(new View({ camera: leftCamera, root: world, viewport: [0, 0, 0.5, 1] })),
    right: scene.track(new View({ camera: rightCamera, root: world, viewport: [0.5, 0, 0.5, 1] })),
  };
};

export const drawSplitWorld = (context: RenderingContext, left: View, right: View): void => {
  context.renderView(left);
  context.renderView(right);
};
// #endregion guide:split-views

// #region guide:pointer-world
import type { Application } from '@codexo/exojs';
import type { PointLike } from '@codexo/exojs/math';

export const pointerInWorld = (app: Application, view: View, pointer: PointLike): PointLike | null =>
  view.containsScreenPoint(pointer.x, pointer.y, app.width, app.height)
    ? view.screenToWorld(pointer.x, pointer.y, app.width, app.height)
    : null;
// #endregion guide:pointer-world
