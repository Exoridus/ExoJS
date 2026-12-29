import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Container, CrtFilter, type RenderingContext, Sprite, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

class RetroDisplayScene extends Scene {
  private stage!: Container;
  private background!: Sprite;
  private title!: Text;
  private filter!: CrtFilter;
  private dragging = false;
  private originX = 0;
  private originY = 0;
  private changed = false;
  private readonly toggle = (): void => {
    this.stage.filters = this.stage.filters.length ? [] : [this.filter];
  };
  private readonly down = (_: unknown, x: number, y: number): void => {
    this.dragging = true;
    this.changed = false;
    this.originX = x;
    this.originY = y;
  };
  private readonly move = (_: unknown, x: number, y: number): void => {
    if (!this.dragging || (!this.changed && Math.hypot(x - this.originX, y - this.originY) < 10)) {
      return;
    }

    this.changed = true;
    this.filter.strength = Math.min(1, Math.max(0, 1 - y / this.app.height));
    this.filter.rgbSeparation = 0.02 * Math.min(1, Math.max(0, x / this.app.width));
  };
  private readonly up = (): void => {
    if (this.dragging && !this.changed) {
      this.toggle();
    }

    this.dragging = false;
  };
  private readonly cancel = (): void => {
    this.dragging = false;
  };

  override async load(): Promise<void> {
    await this.loader.load(assets.textures.uvGrid256);
  }

  override init(): void {
    const { width, height } = this.app;
    this.background = new Sprite(this.loader.get(assets.textures.uvGrid256)).setAnchor(0.5).setPosition(width / 2, height / 2);
    this.background.width = width;
    this.background.height = height;
    this.title = new Text('SIGNAL LOST', { fillColor: Color.white, fontSize: 96, outlineColor: Color.black, outlineWidth: 1 });
    this.title.setAnchor(0.5).setPosition(width / 2, height / 2);

    this.stage = new Container();
    this.stage.addChild(this.background, this.title);
    // #region guide:retro-filter
    this.filter = new CrtFilter();
    this.stage.filters = [this.filter];
    // #endregion guide:retro-filter

    this.filter.strength = 0.8;
    this.filter.rgbSeparation = 0.006;
    this.inputs.onTrigger(Keyboard.Space, this.toggle);
    this.app.input.onPointerDown.add(this.down);
    this.app.input.onPointerMove.add(this.move);
    this.app.input.onPointerUp.add(this.up);
    this.app.input.onPointerCancel.add(this.cancel);
  }

  override update(delta: Seconds): void {
    this.filter.time += delta;
  }

  override draw(context: RenderingContext): void {
    context.render(this.stage, { view: context.screenView });
  }

  override destroy(): void {
    this.app.input.onPointerDown.remove(this.down);
    this.app.input.onPointerMove.remove(this.move);
    this.app.input.onPointerUp.remove(this.up);
    this.app.input.onPointerCancel.remove(this.cancel);
    this.filter.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { RetroDisplayScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});

await startExample(app, () => app.start(RetroDisplayScene));
