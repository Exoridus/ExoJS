import { Button, FadeSceneTransition, type Panel, Scene } from '@codexo/exojs';

class MainMenuScene extends Scene {}

// #region guide:menu-buttons
const addPauseButtons = (scene: Scene, panel: Panel, resumeGame: () => void): void => {
  const resumeButton = new Button({ label: 'Resume' });
  const menuButton = new Button({ label: 'Main menu' });

  resumeButton.setPosition(16, 80);
  menuButton.setPosition(16, 130);
  panel.addChild(resumeButton, menuButton);
  resumeButton.onClick.add(resumeGame);
  menuButton.onClick.add(() => {
    void scene.app.scenes.change(MainMenuScene, { transition: new FadeSceneTransition() });
  });
};
// #endregion guide:menu-buttons

export { addPauseButtons, MainMenuScene };
