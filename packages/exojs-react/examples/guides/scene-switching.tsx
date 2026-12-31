// #region guide:scene-switching
import { FadeSceneTransition, Time } from '@codexo/exojs';
import { ExoCanvas, SceneDeclaration, Scenes } from '@codexo/exojs-react';

import { Hud } from './active-scene-hud';
import { GameScene, TitleScene } from './scenes';

const options = { scenes: { TitleScene, GameScene }, canvas: { width: 1280, height: 720 } };
const transition = new FadeSceneTransition({ duration: Time.seconds(0.3) });

export const Game = ({ screen }: { screen: 'title' | 'game' }) => (
  <ExoCanvas options={options} style={{ width: 1280, height: 720 }} onError={console.error}>
    <Scenes active={screen} transition={transition}>
      <SceneDeclaration name="title" component={TitleScene} />
      <SceneDeclaration name="game" component={GameScene}>
        <Hud />
      </SceneDeclaration>
    </Scenes>
  </ExoCanvas>
);
// #endregion guide:scene-switching
