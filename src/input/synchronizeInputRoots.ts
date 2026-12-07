import type { Application } from '#core/Application';
import { synchronizeNode } from '#core/nodeDemand';
import type { PointLike } from '#math/PointLike';
import type { UIRoot } from '#ui/UIRoot';

/** Prepare reactive structure and geometry before native input, without painting. @internal */
export const synchronizeInputRoots = (app: Application): UIRoot | null => {
  const scene = app.scenes.currentScene;
  const ui = scene?._peekUI() ?? null;

  if (ui !== null) {
    ui._resizeViewport(app.width, app.height);
    synchronizeNode(ui);
  }

  if (scene !== null) {
    synchronizeNode(scene.root);
  }

  return ui;
};

/** Map design-space input over the logical surface, including split-screen views. @internal */
export const projectInputPoint = (app: Application, x: number, y: number, ui: boolean): PointLike => {
  const view = ui ? app.rendering.screenView : app.rendering.view;

  return view.screenToWorld(x, y, app.width, app.height);
};
