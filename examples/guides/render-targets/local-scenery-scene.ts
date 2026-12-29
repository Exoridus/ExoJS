import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Container, Graphics, type RenderingContext, Sprite, Texture } from '@codexo/exojs/rendering';

import { LocalLayerCapture } from './local-layer-capture';

export class LocalSceneryScene extends Scene {
  // #region guide:local-source-owner
  private readonly source = this.track(new Container());
  private capture: LocalLayerCapture | null = null;
  // #endregion guide:local-source-owner
  private accent: Sprite | null = null;
  private elapsed = 0;

  public override init(): void {
    const skyline = new Graphics();

    this.source.addChild(skyline);
    skyline.fillColor = new Color(0x152536);
    skyline.drawRectangle(-32, -24, 768, 192);

    for (let building = 0; building < 24; building++) {
      const height = 48 + ((building * 37) % 100);

      skyline.fillColor = new Color(0x31526c);
      skyline.drawRectangle(-26 + building * 32, 160 - height, 24, height);
      skyline.fillColor = new Color(0xf0c57a, 0.65);
      skyline.drawRectangle(-20 + building * 32, 168 - height, 3, 7);
    }

    this.accent = new Sprite(Texture.white);
    this.source.addChild(this.accent);
    this.accent.setPosition(302, 12);
    this.accent.width = 12;
    this.accent.height = 148;
    this.accent.tint = new Color(0xd3794e);

    // #region guide:local-layer-ownership
    this.capture = this.track(
      new LocalLayerCapture(this.app, this.source, {
        bounds: { x: -32, y: -24, width: 768, height: 192 },
        tileWidth: 256,
        maxTextureBytes: 640 * 1024,
        sourceOwnership: 'borrowed',
      }),
    );
    this.capture.node.y = 120;
    this.root.addChild(this.capture.node);
    // #endregion guide:local-layer-ownership
  }

  public override update(delta: Seconds): void {
    this.elapsed += delta;

    if (this.capture !== null) {
      this.capture.node.x = 32 * Math.sin(this.elapsed * 0.4);
    }
  }

  // #region guide:prepare-local-layer
  public override draw(context: RenderingContext): void {
    this.capture?.prepare(context);
    super.draw(context);
  }
  // #endregion guide:prepare-local-layer

  // #region guide:invalidate-local-layer
  public setAccent(color: Color): void {
    this.accent?.setTint(color);
    this.capture?.invalidate();
  }
  // #endregion guide:invalidate-local-layer
}
