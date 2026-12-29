import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { CallbackRenderPass, Graphics, type RenderingContext, RenderNodePass, RenderPipeline, Sprite } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class CustomRenderPassScene extends Scene {
  private back!: Sprite;
  private front!: Sprite;
  private between!: Graphics;
  private pipeline!: RenderPipeline;
  private angle = 0;

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    this.back = new Sprite(this.loader.get(assets.textures.ship))
      .setAnchor(0.5)
      .setPosition(width / 2 - 200, height / 2)
      .setScale(2.2)
      .setTint(new Color(120, 170, 255));
    this.front = new Sprite(this.loader.get(assets.textures.ship))
      .setAnchor(0.5)
      .setPosition(width / 2 + 200, height / 2)
      .setScale(2.2)
      .setTint(new Color(255, 180, 120));
    this.between = new Graphics();

    // Every pass here draws scene colour into the frame's working target; the
    // application applies its single output transform afterwards, so nothing in
    // this pipeline encodes for the display itself.
    //
    // A callback pass slots procedural geometry between two scene nodes - same frame order
    // as the imperative version, now a named, inspectable step.
    this.pipeline = new RenderPipeline()
      .addPass(new RenderNodePass(this.back, { clear: Color.black }))
      .addPass(
        new CallbackRenderPass(context => {
          const { width: w, height: h } = app;
          this.between.clear();
          this.between.lineWidth = 10;
          this.between.lineColor = new Color(130, 240, 170);
          this.between.drawArc(w / 2, h / 2, 120, this.angle, this.angle + Math.PI * 1.3);
          this.between.render(context.backend);
        }),
      )
      .addPass(new RenderNodePass(this.front));
  }

  override update(delta: Seconds): void {
    this.angle += delta * 2.2;
  }

  override draw(context: RenderingContext): void {
    this.pipeline.execute(context);
  }
}

const app = new Application({
  scenes: { CustomRenderPassScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(CustomRenderPassScene);
