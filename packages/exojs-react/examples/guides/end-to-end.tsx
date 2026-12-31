// #region guide:end-to-end
import { FadeSceneTransition, FixedResolutionCanvasSizing, Time } from '@codexo/exojs';
import { ExoCanvas, SceneDeclaration, Scenes } from '@codexo/exojs-react';
import { useState } from 'react';

import { Hud } from './active-scene-hud';
import { GameScene, TitleScene } from './scenes';

const transition = new FadeSceneTransition({ duration: Time.seconds(0.3) });

export const App = () => {
  const [options] = useState(() => ({
    scenes: { TitleScene, GameScene },
    canvas: { width: 1280, height: 720, sizing: new FixedResolutionCanvasSizing() },
  }));
  const [screen, setScreen] = useState<'title' | 'game'>('title');
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      <nav aria-label="Game screens">
        <button type="button" onClick={() => setScreen('title')}>
          Title
        </button>
        <button type="button" onClick={() => setScreen('game')}>
          Play
        </button>
      </nav>
      {error !== null && <p role="alert">{error}</p>}
      <ExoCanvas
        options={options}
        style={{ width: '100%', height: 480 }}
        onError={failure => setError(failure instanceof Error ? failure.message : String(failure))}
      >
        <Scenes active={screen} transition={transition}>
          <SceneDeclaration name="title" component={TitleScene} />
          <SceneDeclaration name="game" component={GameScene}>
            <Hud />
          </SceneDeclaration>
        </Scenes>
      </ExoCanvas>
    </>
  );
};
// #endregion guide:end-to-end
