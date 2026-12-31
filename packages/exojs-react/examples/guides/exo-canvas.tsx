// #region guide:exo-canvas
import { ExoCanvas, SceneDeclaration, Scenes } from '@codexo/exojs-react';

import { TitleScene } from './scenes';

const options = { scenes: { TitleScene }, canvas: { width: 1280, height: 720 } };

export const Game = () => (
  <ExoCanvas options={options} style={{ width: 1280, height: 720 }} onError={console.error}>
    <Scenes active="title">
      <SceneDeclaration name="title" component={TitleScene} />
    </Scenes>
    <div style={{ position: 'absolute', top: 8, left: 8, color: 'white' }}>HUD overlay</div>
  </ExoCanvas>
);
// #endregion guide:exo-canvas
