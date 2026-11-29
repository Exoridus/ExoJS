// #region guide:active-scene-hud
import { useActiveScene, useSignal } from '@codexo/exojs-react';

import { GameScene } from './scenes';

export const Hud = () => {
  const scene = useActiveScene(GameScene);
  const score = useSignal(scene?.onScoreChanged, () => scene?.score ?? 0);

  if (scene === null) {
    return null;
  }

  return (
    <div style={{ position: 'absolute', top: 8, left: 8, color: 'white' }}>
      <p>Score: {score}</p>
      <button type="button" onClick={() => scene.addPoint()}>
        Add point
      </button>
    </div>
  );
};
// #endregion guide:active-scene-hud
