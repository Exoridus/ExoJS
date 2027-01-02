import { Application, Scene } from '@codexo/exojs';
import { Text } from '@codexo/exojs/rendering';

// #region guide:scene-hooks
class TitleScene extends Scene {
  override init(): void {
    this.addChild(new Text(`Level ${this.level}`).setPosition(40, 40));
  }

  public readonly level = 1;
}
// #endregion guide:scene-hooks

// #region guide:run-a-scene
const app = new Application({ scenes: { TitleScene }, canvas: { mount: document.body, width: 640, height: 360 } });
await app.start(TitleScene);
// #endregion guide:run-a-scene

// #region guide:current
const scene = app.scenes.currentScene;

if (scene instanceof TitleScene) {
  console.log(scene.level);
}
// #endregion guide:current
