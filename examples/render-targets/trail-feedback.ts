import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import {
  CallbackRenderPass,
  type RenderingContext,
  RenderNodePass,
  RenderPipeline,
  RenderTexture,
  Sprite,
  TextureFormat,
} from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class TrailFeedbackScene extends Scene {
  // Two render targets, ping-ponged each frame. Reading from and writing to
  // the SAME render target forms a GL feedback loop (INVALID_OPERATION), so we
  // read the faded previous frame from one target and write the new
  // accumulation into the other, then swap.
  private rtA!: RenderTexture;
  private rtB!: RenderTexture;
  private ship!: Sprite;
  private pipeAtoB!: RenderPipeline;
  private pipeBtoA!: RenderPipeline;
  private decayA!: Sprite;
  private decayB!: Sprite;
  private readonly decayTint = new Color(255, 255, 255);
  private forward = true;
  private time = 0;

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    // The trail accumulates in linear light, so the targets use the sRGB colour
    // format: eight bits of linear storage quantize the dark end of the fade coarsely.
    this.rtA = new RenderTexture(width, height, { format: TextureFormat.Rgba8Srgb });
    this.rtB = new RenderTexture(width, height, { format: TextureFormat.Rgba8Srgb });
    this.ship = new Sprite(this.loader.get(assets.textures.spaceShipBlue)).setAnchor(0.5).setScale(1.15);

    this.decayA = new Sprite(this.rtA);
    this.decayB = new Sprite(this.rtB);
    const showA = new Sprite(this.rtA);
    const showB = new Sprite(this.rtB);

    // Read A → write B → show B.
    this.pipeAtoB = new RenderPipeline()
      .addPass(
        new CallbackRenderPass(
          context => {
            context.backend.clear();
            context.render(this.decayA);
            context.render(this.ship);
          },
          { target: this.rtB },
        ),
      )
      .addPass(new RenderNodePass(showB, { clear: Color.black }));

    // Read B → write A → show A.
    this.pipeBtoA = new RenderPipeline()
      .addPass(
        new CallbackRenderPass(
          context => {
            context.backend.clear();
            context.render(this.decayB);
            context.render(this.ship);
          },
          { target: this.rtA },
        ),
      )
      .addPass(new RenderNodePass(showA, { clear: Color.black }));
  }

  override update(delta: Seconds): void {
    const app = this.app;
    const { width, height } = app;
    this.time += delta;
    this.decayTint.set(255, 255, 255, Math.pow(0.965, delta * 60));
    this.decayA.setTint(this.decayTint);
    this.decayB.setTint(this.decayTint);
    this.ship.setPosition(width / 2 + Math.cos(this.time * 2) * (width * 0.36), height / 2 + Math.sin(this.time * 2.7) * (height * 0.34));
  }

  override draw(context: RenderingContext): void {
    (this.forward ? this.pipeAtoB : this.pipeBtoA).execute(context);
    this.forward = !this.forward;
  }

  override destroy(): void {
    this.pipeAtoB.destroy();
    this.pipeBtoA.destroy();
    this.rtA.destroy();
    this.rtB.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { TrailFeedbackScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(TrailFeedbackScene);
