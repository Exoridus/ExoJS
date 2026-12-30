import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics } from '@codexo/exojs/rendering';
import { startExample } from '@examples/runtime';

class SilkScene extends Scene {
  private readonly ink = new Graphics();
  private x = 660;
  private y = 190;
  private time = 0;
  private readonly pull = (_: unknown, x: number, y: number): void => {
    this.x = Math.min(1130, Math.max(150, x));
    this.y = Math.min(640, Math.max(80, y));
  };

  override init(): void {
    this.root.addChild(this.ink);
    this.app.input.onPointerMove.add(this.pull);
    this.app.input.onPointerDown.add(this.pull);
    this.inputs.onTrigger(Keyboard.Left, () => this.pull(null, this.x - 100, this.y));
    this.inputs.onTrigger(Keyboard.Right, () => this.pull(null, this.x + 100, this.y));
    this.inputs.onTrigger(Keyboard.Up, () => this.pull(null, this.x, this.y - 80));
    this.inputs.onTrigger(Keyboard.Down, () => this.pull(null, this.x, this.y + 80));
  }

  override update(dt: Seconds): void {
    this.time += dt;
    const g = this.ink.clear();
    const bend = this.y + Math.sin(this.time) * 24;
    g.lineWidth = 3;

    for (let i = 0; i <= 54; i++) {
      const t = i / 54;
      const spread = 190 * Math.sin(t * Math.PI);
      g.lineColor = new Color(69 + 182 * t, 224 - 98 * t, 221 - 87 * t, 0.86);
      g.moveTo(80, 360 + spread).bezierCurveTo(320, 35 + 600 * t, this.x - 190, bend + 440 * t, this.x, bend);
      g.bezierCurveTo(this.x + 190, bend - 410 * t, 970, 655 - 600 * t, 1200, 360 - spread);
    }

    g.lineColor = Color.white;
    g.drawCircle(this.x, bend, 19);
  }

  override destroy(): void {
    this.app.input.onPointerMove.remove(this.pull);
    this.app.input.onPointerDown.remove(this.pull);
    super.destroy();
  }
}

const app = new Application({
  scenes: { SilkScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x101833),
});
await startExample(app, () => app.start(SilkScene));
