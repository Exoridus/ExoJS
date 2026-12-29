import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Container, Graphics, type RenderingContext, RenderTexture, Sprite, TextureFormat } from '@codexo/exojs/rendering';

// #region guide:trail-pipeline
class TrailScene extends Scene {
  private previous = this.track(new RenderTexture(320, 180, { format: TextureFormat.Rgba8Srgb }));
  private next = this.track(new RenderTexture(320, 180, { format: TextureFormat.Rgba8Srgb }));
  private readonly stamps = this.track(new Container());
  private readonly history = new Sprite();
  private readonly fadeTint = this.track(Color.white.clone());
  private readonly dot = new Graphics();
  private readonly display = new Sprite();
  private elapsed = 0;

  override init(): void {
    this.history.visible = false;
    this.dot.fillColor = Color.cyan;
    this.dot.drawCircle(0, 0, 5).setPosition(240, 90);
    this.stamps.addChild(this.history, this.dot);
    this.root.addChild(this.display);
  }

  override update(delta: Seconds): void {
    this.elapsed += delta;
    this.dot.setPosition(160 + 80 * Math.cos(this.elapsed * 2), 90 + 50 * Math.sin(this.elapsed * 2));
    // Keep half of a stamp's brightness after 0.15 seconds.
    this.fadeTint.a = Math.pow(0.5, delta / 0.15);
    this.history.setTint(this.fadeTint);
  }

  override draw(context: RenderingContext): void {
    if (!this.paused) {
      this.history.texture = this.previous;
      context.renderTo(this.stamps, { target: this.next, clear: Color.black });
      this.display.texture = this.next;
      const completed = this.next;
      this.next = this.previous;
      this.previous = completed;
      this.history.visible = true;
    }

    super.draw(context);
  }
}
// #endregion guide:trail-pipeline

export { TrailScene };
