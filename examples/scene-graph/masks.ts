import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Rectangle } from '@codexo/exojs/math';
import { Graphics, Sprite, Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

const shapes = ['Circle', 'Rectangle', 'Ellipse', 'Polygon'];

class MasksScene extends Scene {
  private sprite!: Sprite;
  private readonly rectMask = new Rectangle();
  private readonly shapeMask = this.track(new Graphics());
  private shape = 0;
  private x = 640;
  private y = 360;
  private readonly cycle = (): void => {
    this.shape = (this.shape + 1) % shapes.length;
  };
  private readonly move = (_: unknown, x: number, y: number): void => {
    this.x = x;
    this.y = y;
  };

  override async load(): Promise<void> {
    const hills = new Texture(assets.textures.backgroundPlatformerHills.source);

    await this.assets.load(hills);
    this.sprite = new Sprite(hills).setAnchor(0.5);
  }

  override init(): void {
    this.root.addChild(this.sprite);
    this.sprite.setPosition(640, 360);
    this.sprite.width = 1280;
    this.sprite.height = 720;
    this.inputs.onTrigger(Keyboard.Space, this.cycle);
    this.app.input.onPointerTap.add(this.cycle);
    this.app.input.onPointerMove.add(this.move);
    this.app.input.onPointerDown.add(this.move);
  }

  override update(): void {
    const { x, y } = this;
    const radius = 216;
    this.shapeMask.clear();
    this.shapeMask.fillColor = Color.white;

    switch (shapes[this.shape]) {
      case 'Rectangle':
        this.rectMask.set(x - radius, y - radius * 0.72, radius * 2, radius * 1.44);
        this.sprite.mask = this.rectMask;
        break;
      case 'Circle':
        this.shapeMask.drawCircle(x, y, radius);
        this.sprite.mask = this.shapeMask;
        break;
      case 'Ellipse':
        this.shapeMask.drawEllipse(x, y, radius * 1.15, radius * 0.7);
        this.sprite.mask = this.shapeMask;
        break;
      case 'Polygon':
        this.shapeMask.drawPolygon([
          x - radius,
          y,
          x - radius * 0.5,
          y - radius * 0.85,
          x + radius * 0.5,
          y - radius * 0.85,
          x + radius,
          y,
          x + radius * 0.5,
          y + radius * 0.85,
          x - radius * 0.5,
          y + radius * 0.85,
        ]);
        this.sprite.mask = this.shapeMask;
        break;
    }
  }

  override destroy(): void {
    this.app.input.onPointerTap.remove(this.cycle);
    this.app.input.onPointerMove.remove(this.move);
    this.app.input.onPointerDown.remove(this.move);
    super.destroy();
  }
}

const app = new Application({
  scenes: { MasksScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(20, 27, 34),
});
await startExample(app, () => app.start(MasksScene));
