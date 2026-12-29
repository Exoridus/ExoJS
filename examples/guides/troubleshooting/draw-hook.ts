import { Scene } from '@codexo/exojs';
import { type RenderingContext } from '@codexo/exojs/rendering';

class GameScene extends Scene {
  // #region guide:draw-root
  override draw(context: RenderingContext): void {
    super.draw(context); // the root, exactly as without an override

    // ...further passes this scene needs
  }
  // #endregion guide:draw-root
}

export { GameScene };
