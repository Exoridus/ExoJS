import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Container, Graphics, type RenderingContext, RenderTexture, Sprite, TextureFormat } from '@codexo/exojs/rendering';

class TwoPassScene extends Scene {
  // #region guide:render-offscreen
  private readonly offscreen = this.track(new RenderTexture(256, 256, { format: TextureFormat.Rgba8Srgb }));
  private readonly world = this.track(new Graphics());
  private readonly display = new Sprite(this.offscreen);
  // #endregion guide:render-offscreen

  override init(): void {
    this.world.fillColor = new Color(90, 190, 255);
    this.world.drawRectangle(-64, -16, 128, 32).setPosition(128, 128);

    // #region guide:display-target
    this.display.setAnchor(0.5).setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(this.display);
    // #endregion guide:display-target
  }

  override update(delta: Seconds): void {
    this.world.rotate(60 * delta);
  }

  // #region guide:two-pass-draw
  override draw(context: RenderingContext): void {
    context.renderTo(this.world, { target: this.offscreen, clear: Color.transparentBlack });
    super.draw(context);
  }
  // #endregion guide:two-pass-draw
}

class CachedLayerScene extends Scene {
  private readonly staticLayer = this.track(new Container());
  private cached = false;

  override init(): void {
    const floor = new Graphics();
    floor.fillColor = new Color(40, 90, 120);
    floor.drawRectangle(0, 0, 256, 256);
    this.staticLayer.addChild(floor);
  }

  // #region guide:cache-static-layer
  override draw(context: RenderingContext): void {
    if (!this.cached) {
      const snapshot = this.track(
        context.capture(this.staticLayer, {
          width: 256,
          height: 256,
          format: TextureFormat.Rgba8Srgb,
          clearColor: Color.transparentBlack,
        }),
      );
      this.root.addChild(new Sprite(snapshot));
      this.cached = true;
    }

    super.draw(context);
  }
  // #endregion guide:cache-static-layer
}

export { CachedLayerScene, TwoPassScene };
