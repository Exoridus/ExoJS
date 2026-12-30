// #region guide:minimal-scene
import type { Seconds } from '@codexo/exojs';
import { Color, Scene } from '@codexo/exojs';
import { Graphics } from '@codexo/exojs/rendering';

export class MainScene extends Scene {
  private readonly _box = new Graphics();

  public constructor() {
    super();

    this._box.fillColor = Color.white;
    this._box.drawRectangle(-40, -40, 80, 80);
    this._box.setPosition(400, 300);

    this.addChild(this._box);
  }

  public override update(delta: Seconds): void {
    this._box.rotate(delta * 90);
  }
}
// #endregion guide:minimal-scene
