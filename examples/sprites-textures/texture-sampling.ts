import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics, PixelSnapMode, type RenderingContext, ScaleModes, Sprite, Text, Texture } from '@codexo/exojs/rendering';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

const MODES = [
  { label: 'Nearest', scaleMode: ScaleModes.Nearest, mipmaps: false },
  { label: 'Linear', scaleMode: ScaleModes.Linear, mipmaps: false },
  { label: 'Linear + mips', scaleMode: ScaleModes.LinearMipmapLinear, mipmaps: true },
] as const;

const makePixelArt = (): HTMLCanvasElement => {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;

  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#f9d66e' : '#284b7a';
      ctx.fillRect(x, y, 1, 1);
    }
  }

  ctx.fillStyle = '#ff627d';
  ctx.fillRect(9, 9, 14, 14);

  return canvas;
};

// Zone plate: rings whose spacing shrinks towards the edge until it is finer
// than a pixel. Drawn smaller than its size, everything past that point
// aliases into false patterns unless mipmaps pre-average it.
const makeZonePlate = (): HTMLCanvasElement => {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - size / 2;
      const dy = y - size / 2;
      // Ring frequency grows with the radius but stays below the texture's own
      // Nyquist limit, so the source itself is alias-free.
      const v = 0.5 + 0.5 * Math.cos((Math.PI * (dx * dx + dy * dy)) / (2 * size));
      const i = (y * size + x) * 4;
      image.data[i] = 40 + v * 215;
      image.data[i + 1] = 60 + v * 190;
      image.data[i + 2] = 90 + v * 150;
      image.data[i + 3] = 255;
    }
  }

  ctx.putImageData(image, 0, 0);

  return canvas;
};

const controls = {
  magnify: slider('Magnify', { min: 1, max: 8, value: 3, step: 0.1 }),
  minify: slider('Minify', { min: 0.1, max: 0.5, value: 0.25, step: 0.01 }),
  snap: choice('Pixel snap', ['Compare', 'None', 'Position', 'Geometry']),
  motion: toggle('Motion', true),
};
class TextureSamplingScene extends Scene {
  private magnified: Sprite[] = [];
  private minified: Sprite[] = [];
  private labels: Text[] = [];
  private readonly grid = new Graphics();
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private elapsed = 0;
  private cameraMotion = false;
  private cameraTime = 0;
  private zoom = 1;
  private readonly onWheel = (_x: number, y: number): void => {
    this.zoom = Math.min(1.6, Math.max(0.5, this.zoom * Math.exp(-y * 0.001)));
  };

  override init(): void {
    const pixelArt = makePixelArt();
    const zone = makeZonePlate();

    for (const mode of MODES) {
      // Color is sRGB; numeric textures use colorSpace: 'none'. All columns share each source and clock.
      this.magnified.push(
        new Sprite(this.track(new Texture(pixelArt, { scaleMode: mode.scaleMode, generateMipMap: mode.mipmaps }))).setAnchor(0.5),
      );
      this.minified.push(
        new Sprite(this.track(new Texture(zone, { scaleMode: mode.scaleMode, generateMipMap: mode.mipmaps }))).setAnchor(0.5),
      );
      this.labels.push(new Text(mode.label, { fillColor: Color.white, fontSize: 14, align: 'center' }).setAnchor(0.5));
    }

    this.root.addChild(this.grid, ...this.magnified, ...this.minified);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        'Camera drift': () => {
          this.cameraMotion = !this.cameraMotion;
        },
      },
    });
    this.inputs.onTrigger(Keyboard.Space, () => this.panel.step('motion'));
    this.inputs.onTrigger(Keyboard.P, () => this.panel.step('snap'));
    this.app.input.onMouseWheel.add(this.onWheel);
  }

  override update(delta: Seconds): void {
    const view = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);

    if (this.panel.values.motion) {
      this.elapsed += delta;
    }

    if (this.cameraMotion) {
      this.cameraTime += delta;
    }

    this.root.setScale(view.scale);
    const compare = this.panel.values.snap === 'Compare';
    const drift = compare ? Math.sin(this.elapsed * 0.6) * 8 : Math.sin(this.elapsed * 1.8) * 0.45;
    const snap = {
      Compare: PixelSnapMode.None,
      None: PixelSnapMode.None,
      Position: PixelSnapMode.Position,
      Geometry: PixelSnapMode.Geometry,
    }[this.panel.values.snap];
    this.grid.clear();
    this.grid.lineWidth = 1;
    this.grid.lineColor = new Color(255, 255, 255, 0.12);

    for (let x = 0; x < view.width; x += 16) {
      this.grid.drawLine(x, 32, x, view.contentHeight);
    }

    for (let y = 32; y < view.contentHeight; y += 16) {
      this.grid.drawLine(0, y, view.width, y);
    }

    // Scale both rows together so each column shows the same two source regions.
    const magnified = 32 * this.panel.values.magnify;
    const minified = 256 * this.panel.values.minify;
    const fit = Math.max(
      0.1,
      Math.min(1, (view.topWidth / 3 - 18) / Math.max(magnified, minified), (view.contentHeight - 34) / (magnified + minified)),
    );
    const top = 24 + Math.max(0, view.contentHeight - 34 - (magnified + minified) * fit) / 2;

    for (let i = 0; i < 3; i++) {
      const x = (view.topWidth * (i + 0.5)) / 3;
      this.magnified[i].setPosition(x + drift, top + (magnified * fit) / 2).setScale(this.panel.values.magnify * fit);
      this.minified[i].setPosition(x + drift, top + 6 + (magnified + minified / 2) * fit).setScale(this.panel.values.minify * fit);
      const sample = [PixelSnapMode.None, PixelSnapMode.Position, PixelSnapMode.Geometry][i];
      this.labels[i].text = compare ? ['None', 'Position', 'Geometry'][i] : MODES[i].label;
      this.magnified[i].texture!.scaleMode = compare ? ScaleModes.Nearest : MODES[i].scaleMode;
      this.magnified[i].pixelSnapMode = compare ? sample : snap;
      this.minified[i].pixelSnapMode = compare ? sample : snap;
      this.labels[i].style.fontSize = Math.min(14, view.topWidth / 20);
      this.labels[i].setPosition(x * view.scale, 12 * view.scale).setScale(view.scale);
    }

    this.app.rendering.view
      .setCenter(this.app.width / 2 + (this.cameraMotion ? Math.sin(this.cameraTime) * 0.6 * view.scale : 0), this.app.height / 2)
      .setZoom(this.zoom);
    const canvas = this.app.canvas as HTMLCanvasElement;
    this.panel.status(
      `Fit ${Math.round(fit * 100)}% | CSS ${view.width.toFixed(0)}x${view.height.toFixed(0)} | logical ${this.app.width}x${this.app.height} | buffer ${canvas.width}x${canvas.height} | DPR ${devicePixelRatio} | ratio ${this.app.pixelRatio} | zoom ${this.zoom.toFixed(2)} | camera ${this.cameraMotion ? 'moving' : 'still'}`,
    );
  }

  override draw(context: RenderingContext): void {
    context.render(this.root);

    for (const label of this.labels) {
      context.render(label, { view: context.screenView });
    }
  }

  override destroy(): void {
    this.app.input.onMouseWheel.remove(this.onWheel);
    this.app.rendering.view.setCenter(this.app.width / 2, this.app.height / 2).setZoom(1);
    this.panel.dispose();
    super.destroy();

    for (const label of this.labels) {
      label.destroy();
    }
  }
}

const app = new Application({
  scenes: { TextureSamplingScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(38, 44, 52),
});
await startExample(app, () => app.start(TextureSamplingScene));
