import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { type Pointer } from '@codexo/exojs/input';
import { Graphics, type RenderingContext, Sprite } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { mountControls } from '@examples/runtime';

class MouseAndPointerScene extends Scene {
  private ship!: Sprite;
  private crosshair!: Graphics;
  private pointer = { x: 400, y: 300 };
  private previous = { x: 400, y: 300 };
  private deltaX = 0;
  private deltaY = 0;
  private buttons = 0;
  private clicks = 0;
  private hud!: ReturnType<typeof mountControls>;

  private readonly onMove = (pointer: Pointer): void => {
    this.pointer.x = pointer.x;
    this.pointer.y = pointer.y;
    this.buttons = pointer.buttons;
  };
  private readonly onButtons = (pointer: Pointer): void => {
    this.buttons = pointer.buttons;
  };
  private readonly onCancel = (): void => {
    this.buttons = 0;
  };
  private readonly onTap = (): void => {
    this.clicks++;
  };

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    this.pointer = { x: width / 2, y: height / 2 };
    this.previous = { x: width / 2, y: height / 2 };

    this.ship = new Sprite(assets.textures.ship.source)
      .setAnchor(0.5)
      .setScale(2)
      .setPosition(width / 2, height / 2);
    this.ship.interactive = true;
    this.ship.draggable = true;
    this.root.addChild(this.ship);
    this.crosshair = new Graphics();

    app.input.onPointerMove.add(this.onMove);
    app.input.onPointerDown.add(this.onButtons);
    app.input.onPointerUp.add(this.onButtons);
    app.input.onPointerCancel.add(this.onCancel);
    app.input.onPointerTap.add(this.onTap);

    this.hud = mountControls({
      theme: 'site',
    });
  }

  private buttonLabel(): string {
    const held = [this.buttons & 1 && 'Left', this.buttons & 2 && 'Right', this.buttons & 4 && 'Middle'].filter(Boolean);

    return held.length ? held.join(' + ') : 'none';
  }

  override update(): void {
    this.hud.fit(this.app, this.app.canvas as HTMLCanvasElement);
    this.deltaX = this.pointer.x - this.previous.x;
    this.deltaY = this.pointer.y - this.previous.y;
    this.previous.x = this.pointer.x;
    this.previous.y = this.pointer.y;

    this.hud.setStatus(
      `x ${Math.round(this.pointer.x)}, y ${Math.round(this.pointer.y)} · Δ ${this.deltaX >= 0 ? '+' : ''}${this.deltaX.toFixed(0)}, ${this.deltaY >= 0 ? '+' : ''}${this.deltaY.toFixed(0)} · buttons: ${this.buttonLabel()} · clicks: ${this.clicks}`,
    );
  }

  override draw(context: RenderingContext): void {
    context.render(this.root);

    this.crosshair.clear();
    this.crosshair.lineWidth = 2;
    this.crosshair.lineColor = new Color(255, 220, 80);
    this.crosshair.drawLine(this.pointer.x - 12, this.pointer.y, this.pointer.x + 12, this.pointer.y);
    this.crosshair.drawLine(this.pointer.x, this.pointer.y - 12, this.pointer.x, this.pointer.y + 12);
    context.render(this.crosshair);
  }

  override destroy(): void {
    this.app.input.onPointerMove.remove(this.onMove);
    this.app.input.onPointerDown.remove(this.onButtons);
    this.app.input.onPointerUp.remove(this.onButtons);
    this.app.input.onPointerCancel.remove(this.onCancel);
    this.app.input.onPointerTap.remove(this.onTap);
    this.hud.dispose();
    this.crosshair.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { MouseAndPointerScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(10, 12, 20),
});

await app.start(MouseAndPointerScene);
