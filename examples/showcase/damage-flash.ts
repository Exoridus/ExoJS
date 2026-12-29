import { Application, Color, FixedResolutionCanvasSizing, Scene, Signal } from '@codexo/exojs';
import { Sprite } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { mountControls } from '@examples/runtime';

class DamageFlashScene extends Scene {
  private hit!: Signal;
  private ship!: Sprite;
  private flashColor!: Color;
  private hud!: ReturnType<typeof mountControls>;
  private hits = 0;

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    this.hit = new Signal();
    this.ship = new Sprite(assets.textures.ship.source)
      .setAnchor(0.5)
      .setScale(2.2)
      .setPosition(width / 2, height / 2);
    this.root.addChild(this.ship);
    // A single drawable's flash is a tint, not a filter: it multiplies in
    // the sprite shader and costs no render target.
    this.flashColor = new Color(255, 255, 255, 1);

    this.hud = mountControls({
      title: 'Damage Flash',
      controls: [{ keys: 'Click', action: 'flash the ship' }],
      status: 'Hits: 0',
    });

    this.hit.add(() => {
      this.hits++;
      this.hud.setStatus(`Hits: ${this.hits}`);
      this.flashColor.set(255, 120, 120, 1);
      app.tweens.create(this.flashColor).to({ r: 255, g: 255, b: 255 }, 0.2).start();
    });
    app.input.onPointerTap.add(() => {
      this.hit.dispatch();
    });
  }

  override update(): void {
    // The tween moves the Color; handing it to setTint is what tells the
    // renderer about it.
    this.ship.setTint(this.flashColor);
  }
}

const app = new Application({
  scenes: { DamageFlashScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(DamageFlashScene);
