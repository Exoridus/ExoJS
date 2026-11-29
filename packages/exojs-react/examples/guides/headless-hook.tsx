// #region guide:headless-hook
import { useExoApplication } from '@codexo/exojs-react';

import { TitleScene } from './scenes';

const options = { scenes: { TitleScene }, canvas: { width: 1280, height: 720 } };

export const Game = () => {
  const { canvasRef } = useExoApplication(
    options,
    app => {
      void app.start(TitleScene).catch(console.error);
    },
    console.error,
  );

  return <canvas ref={canvasRef} className="game-surface" />;
};
// #endregion guide:headless-hook
