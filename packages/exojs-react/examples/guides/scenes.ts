// #region guide:scene-registry
import { Color, Scene, Signal } from '@codexo/exojs';
import { Graphics } from '@codexo/exojs/rendering';

export class TitleScene extends Scene {
  override init(): void {
    const badge = new Graphics();

    badge.fillColor = new Color(0x3d7d9e);
    badge.drawCircle(640, 360, 100);
    this.addChild(badge);
  }
}

export class GameScene extends Scene {
  public readonly onScoreChanged = new Signal();
  private _score = 0;

  public get score(): number {
    return this._score;
  }

  override init(): void {
    const badge = new Graphics();

    badge.fillColor = new Color(0xffba60);
    badge.drawRectangle(540, 260, 200, 200);
    this.addChild(badge);
  }

  public addPoint(): void {
    this._score++;
    this.onScoreChanged.dispatch();
  }

  override destroy(): void {
    this.onScoreChanged.destroy();
  }
}
// #endregion guide:scene-registry
