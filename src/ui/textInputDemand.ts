import type { Application } from '#core/Application';
import { synchronizeNode } from '#core/nodeDemand';
import { SceneState } from '#core/scene/SceneState';
import { synchronizeInputRoots } from '#input/synchronizeInputRoots';

import type { Widget } from './Widget';

/** Host callbacks can arrive before a frame or key route prepares their owner. @internal */
export const synchronizeTextInput = (widget: Widget): Application | null => {
  const app = widget._getStage()?.app ?? null;

  if (app !== null) {
    synchronizeInputRoots(app);
  }

  synchronizeNode(widget);

  return app;
};

/** Recheck host ownership after demand may have disabled, detached or destroyed the field. @internal */
export const canAcceptTextInput = (widget: Widget, app: Application): boolean => {
  const state = app.scenes.state;

  return (
    !widget.destroyed &&
    widget.focused &&
    widget.focusable &&
    widget.visible &&
    widget.effectiveEnabled &&
    widget._getStage()?.app === app &&
    (state === null || state === SceneState.Active) &&
    !app.scenes._transitionGateOpen
  );
};
