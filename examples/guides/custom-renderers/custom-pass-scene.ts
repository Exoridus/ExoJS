// #region guide:custom-pass-scene
import { Color, Scene, type Seconds } from '@codexo/exojs';
import { CallbackRenderPass, Graphics, type RenderingContext, RenderNodePass, RenderPipeline } from '@codexo/exojs/rendering';

export class CustomPassScene extends Scene {
  private ring!: Graphics;
  private pipeline!: RenderPipeline;

  override init(): void {
    const back = this.track(new Graphics());
    back.fillColor = new Color(0x305478);
    back.drawRectangle(260, 230, 140, 140);

    this.ring = this.track(new Graphics());
    this.ring.setPosition(400, 300);
    this.ring.lineWidth = 8;
    this.ring.lineColor = new Color(0x82f0aa);
    this.ring.drawArc(0, 0, 120, 0, Math.PI * 1.3);

    const front = this.track(new Graphics());
    front.fillColor = new Color(0x67448d);
    front.drawRectangle(450, 230, 140, 140);

    this.pipeline = this.track(new RenderPipeline())
      .addPass(new RenderNodePass(back))
      .addPass(new CallbackRenderPass(pass => pass.render(this.ring), { label: 'Ring' }))
      .addPass(new RenderNodePass(front));
  }

  override update(delta: Seconds): void {
    this.ring.rotation += delta * 2.2;
  }

  override draw(context: RenderingContext): void {
    this.pipeline.execute(context);
  }
}
// #endregion guide:custom-pass-scene
