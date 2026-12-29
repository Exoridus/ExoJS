import { Application, Color, ResponsiveCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { LightmapLighting, OccluderComponent, type OccluderTransmission, PointLight, PolygonOccluder } from '@codexo/exojs/lighting/2d';
import { Container, Graphics } from '@codexo/exojs/rendering';
import { type DemoPanel, demoPanel, slider, startExample, toggle } from '@examples/runtime';

const width = 720;
const height = 400;
const duration = 8;
const controls = {
  time: slider('Time', { min: 0, max: duration, step: 0.02, value: 0, format: value => `${value.toFixed(2)} s` }),
  red: toggle('Red pane', true),
  teal: toggle('Teal pane', true),
  wall: toggle('Opaque wall', true),
};

const rectangle = (x: number, y: number, w: number, h: number, color: number): Graphics => {
  const shape = new Graphics();
  shape.fillColor = new Color(color);
  shape.drawRectangle(x, y, w, h);

  return shape;
};

const sourceMarker = (color: number): Graphics => {
  const marker = new Graphics();
  marker.fillColor = new Color(color);
  marker.drawCircle(0, 0, 8);

  return marker;
};

const pane = (color: number, transmission: OccluderTransmission, half: number) => {
  const shape = rectangle(-5, -half, 10, half * 2, color);
  const component = shape.addComponent(
    new OccluderComponent(
      new PolygonOccluder(
        [
          { x: 0, y: -half },
          { x: 0, y: half },
        ],
        { node: shape, transmission },
      ),
    ),
  );

  return { shape, component };
};

class TransmissionScene extends Scene {
  private readonly world = new Container();
  private readonly lamp = new PointLight({ color: new Color(0xfffaf1), intensity: 1.65, softness: 0 });
  private readonly fill = new PointLight({ color: new Color(0x75cfff), intensity: 0.48, softness: 0 });
  private readonly lampMarker = sourceMarker(0xffffff);
  private readonly fillMarker = sourceMarker(0x75cfff);
  private readonly red = pane(0xff7562, [1, 0.12, 0.06], 66);
  private readonly teal = pane(0x59d9c8, [0.46, 1, 0.75], 62);
  private readonly wall = rectangle(-5, -62, 10, 124, 0x3c465a);
  private readonly blocker = this.wall.addComponent(
    new OccluderComponent({
      points: [
        { x: -5, y: -62 },
        { x: 5, y: -62 },
        { x: 5, y: 62 },
        { x: -5, y: 62 },
      ],
    }),
  );
  private panel!: DemoPanel<typeof controls>;
  private elapsed = 0;
  private playing = false;
  private independentLight = false;

  public override init(): void {
    this.systems.add(new LightmapLighting({ ambient: new Color(0x303342), lightResolution: 1, shadowResolution: 1024 }));
    this.root.addChild(this.world);

    this.world.addChild(rectangle(0, 0, width, height, 0x78818e));

    for (let x = 0; x < width; x += 32) {
      this.world.addChild(rectangle(x, 0, 1, height, 0x65707e));
    }

    for (let y = 0; y < height; y += 32) {
      this.world.addChild(rectangle(0, y, width, 1, 0x65707e));
    }

    this.wall.setPosition(516, 259);
    this.fill.setPosition(642, 111);
    this.fillMarker.setPosition(642, 111);

    for (const node of [this.red.shape, this.teal.shape, this.wall, this.lamp, this.fill, this.lampMarker, this.fillMarker]) {
      this.world.addChild(node);
    }

    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        'Play / Pause': () => {
          this.playing = !this.playing;
        },
        'Toggle independent light': () => {
          this.independentLight = !this.independentLight;
        },
      },
    });
  }

  public override update(delta: Seconds): void {
    this.app.rendering.view.setCenter(this.app.width / 2, this.app.height / 2);
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const scale = viewport.scale * Math.min(viewport.width / width, viewport.contentHeight / height);
    this.world
      .setScale(scale)
      .setPosition((this.app.width - width * scale) / 2, (viewport.contentHeight * viewport.scale - height * scale) / 2);
    this.lamp.radius = 680 * scale;
    this.fill.radius = 390 * scale;

    if (this.playing) {
      this.elapsed = (this.elapsed + delta) % duration;
      this.panel.set('time', this.elapsed);
    } else {
      this.elapsed = this.panel.values.time;
    }

    const phase = (this.elapsed * Math.PI * 2) / duration;
    const lampY = 194 + Math.sin(phase) * 92;
    this.lamp.setPosition(106, lampY);
    this.lampMarker.setPosition(106, lampY);
    this.red.shape.setPosition(246, 166 + Math.sin(phase + 0.55) * 44).setRotation(Math.sin(phase) * 23);
    this.teal.shape.setPosition(358, 210 + Math.sin(phase + 1.25) * 52).setRotation(Math.sin(phase + 0.6) * 17);

    this.red.shape.visible = this.red.component.enabled = this.panel.values.red;
    this.teal.shape.visible = this.teal.component.enabled = this.panel.values.teal;
    this.wall.visible = this.blocker.enabled = this.panel.values.wall;
    this.fillMarker.visible = this.fill.enabled = this.independentLight;
  }
}

const app = new Application({
  scenes: { TransmissionScene },
  canvas: { width: 960, height: 640, mount: document.body, sizing: new ResponsiveCanvasSizing({ minAspect: 1 }) },
  clearColor: new Color(0x111824),
});
await startExample(app, () => app.start(TransmissionScene));
