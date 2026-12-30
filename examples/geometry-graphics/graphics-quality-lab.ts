import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Container, Graphics, type RenderingContext, RenderTexture, Sprite, Text } from '@codexo/exojs/rendering';
import { startExample } from '@examples/runtime';

// Both halves use the same small drawing. Only the right copy is rasterized before magnification.
const compass = (): Graphics => {
  const g = new Graphics();
  g.lineColor = new Color(0xe9ae56);
  g.lineWidth = 0.6;
  g.fillColor = new Color(0x173749);
  g.drawCircle(0, 0, 44);
  g.fillColor = Color.transparent;
  g.drawCircle(0, 0, 40);

  for (let i = 0; i < 64; i++) {
    const angle = (i * Math.PI) / 32;
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const inner = i % 4 === 0 ? 35 : 38;
    g.drawLine(c * inner, s * inner, c * 40, s * 40);

    if (i % 8 === 0) {
      const size = i % 16 === 0 ? 34 : 22;
      g.fillColor = new Color(0xfde5ac);
      g.drawPolygon([0, 0, c * size, s * size, c * 6 - s * 6, s * 6 + c * 6]);
      g.fillColor = new Color(0xd46e44);
      g.drawPolygon([0, 0, c * size, s * size, c * 6 + s * 6, s * 6 - c * 6]);
    }
  }

  g.fillColor = new Color(0x0d1b2b);
  g.drawCircle(0, 0, 4);

  return g;
};

class VectorLab extends Scene {
  private readonly original = this.track(compass()).setPosition(45, 45);
  private readonly raster = this.track(new RenderTexture(90, 90));
  private captured = false;
  private readonly copies = [new Container(), new Container()];
  private readonly zoom = new Text('', { fontSize: 34, fillColor: new Color(0xfde5ac) }).setAnchor(0.5).setPosition(640, 66);
  private scale = 5;
  private readonly magnify = (_: unknown, x: number): void => {
    this.scale = Math.min(6, Math.max(1, 1 + (5 * x) / this.app.width));

    for (const copy of this.copies) {
      copy.setScale(this.scale);
    }

    this.zoom.text = `${this.scale.toFixed(1)}×`;
  };

  override init(): void {
    this.root.addChild(this.zoom);
    this.copies.forEach((parent, index) => {
      const x = 320 + 640 * index;
      parent.addChild(index === 0 ? compass() : new Sprite(this.raster).setAnchor(0.5));
      const label = new Text(index ? '90 × 90 pixels' : 'Live vector', { fontSize: 36, fillColor: Color.white });
      this.root.addChild(parent.setPosition(x, 350), label.setAnchor(0.5).setPosition(x, 652));
    });
    this.magnify(null, 1024);
    this.app.input.onPointerDown.add(this.magnify);
    this.app.input.onPointerMove.add(this.magnify);
    this.inputs.onTrigger(Keyboard.Space, () => this.magnify(null, this.scale > 3 ? 0 : 1280));
  }

  override draw(context: RenderingContext): void {
    if (!this.captured) {
      context.renderTo(this.original, { target: this.raster, clear: Color.transparent });
      this.captured = true;
    }

    context.render(this.root);
  }

  override destroy(): void {
    this.app.input.onPointerDown.remove(this.magnify);
    this.app.input.onPointerMove.remove(this.magnify);
    super.destroy();
  }
}

const app = new Application({
  scenes: { VectorLab },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x0d1b2b),
});
await startExample(app, () => app.start(VectorLab));
