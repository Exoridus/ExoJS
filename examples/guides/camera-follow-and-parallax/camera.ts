import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Graphics, type RenderingContext, View } from '@codexo/exojs/rendering';

class CameraScene extends Scene {
  private _view!: View;
  private player = new Graphics();
  private worldLayer = this.root;

  // #region guide:camera-follow
  override init(): void {
    this._view = this.track(new View(400, 300, 800, 600));
    this.player.fillColor = Color.white;
    this.player.drawCircle(0, 0, 12).setPosition(400, 300);
    this.worldLayer.addChild(this.player);
    this._view.follow(this.player);
  }

  override draw(context: RenderingContext): void {
    context.render(this.worldLayer, { view: this._view });
  }
  // #endregion guide:camera-follow
}

class SmoothCameraScene extends Scene {
  private _view = this.track(new View(400, 300, 800, 600));
  private player = new Graphics();
  private _cameraX = 400;
  private _cameraY = 300;

  // #region guide:camera-smoothing
  override update(delta: Seconds): void {
    const target = this.player.getWorldTransform();
    const weight = 1 - Math.exp(-5 * delta);

    this._cameraX += (target.x - this._cameraX) * weight;
    this._cameraY += (target.y - this._cameraY) * weight;
    this._view.setCenter(this._cameraX, this._cameraY);
  }
  // #endregion guide:camera-smoothing
}

export { CameraScene, SmoothCameraScene };
