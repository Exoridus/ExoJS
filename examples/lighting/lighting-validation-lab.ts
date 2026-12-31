import { Application, Color, ResponsiveCanvasSizing, Scene } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import {
  AlphaNormals,
  AlphaOccluder,
  DirectionalLight,
  LightmapLighting,
  type OccluderSource,
  PhysicsOccluder,
  PointLight,
  PolygonOccluder,
  TileLayerOccluder,
} from '@codexo/exojs/lighting/2d';
import { type PointLike } from '@codexo/exojs/math';
import { BoxShape, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Container, Graphics, RenderTexture, Sprite, Texture, TextureRegion } from '@codexo/exojs/rendering';
import { TILE_TRANSFORM_IDENTITY, TileLayer, TileMap, TileMapNode, TileSet } from '@codexo/exojs/tilemap';
import { choice, type DemoPanel, demoPanel, slider, startExample } from '@examples/runtime';

const width = 1024;
const height = 672;
const worldHeight = 520;
const frameCount = 360;
const sceneNames = ['Geometry', 'Four lights', 'Tracking', 'Directional', 'Complex'] as const;
type SceneName = (typeof sceneNames)[number];
const lightColors = [0xff0000, 0x00ff00, 0x0000ff, 0xffffff] as const;
const lightPositions = [
  [200, 150],
  [250, 452],
  [725, 140],
  [775, 435],
] as const;
const individualLights = ['Red', 'Green', 'Blue', 'White'] as const;
const viewModes = { Composite: null, Light: 'light', Mask: 'mask', Normals: 'normals', Occluders: 'occluders' } as const;
const sceneHints: Record<SceneName, string> = {
  Geometry: 'Thin wall, concave notch and overlapping blockers.',
  'Four lights': 'Solo lights and reverse their registration order.',
  Tracking: 'Scrub camera, parented casters and moving lights.',
  Directional: 'Scrub dawn to dusk and inspect the field margin.',
  Complex: 'Physics, tile, GPU silhouette and normal receivers.',
};
const controls = {
  scene: choice('Scene', sceneNames),
  frame: slider('Frame', { min: 0, max: frameCount - 1, step: 1, value: 0, format: String }),
  lights: choice('Lights', ['All', ...individualLights, 'None']),
  view: choice('Inspect', ['Composite', 'Light', 'Mask', 'Normals', 'Occluders']),
};

interface Fixture {
  readonly root: Container;
  readonly sources: OccluderSource[];
}

const fixture = (): Fixture => ({ root: new Container(), sources: [] });
const box = (x: number, y: number, w: number, h: number): PointLike[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

const slab = (parent: Container, points: readonly PointLike[], color = 0xb5b3aa): Graphics => {
  const graphic = new Graphics();
  graphic.fillColor = new Color(color);
  graphic.lineColor = new Color(0xe4ddca);
  graphic.lineWidth = 2;
  graphic.drawPolygon(points.flatMap(({ x, y }) => [x, y]));
  parent.addChild(graphic);

  return graphic;
};

const wall = (target: Fixture, points: readonly PointLike[]): Graphics => {
  const graphic = slab(target.root, points);
  target.sources.push(new PolygonOccluder(points, { node: graphic }));

  return graphic;
};

const cross = (w: number): PointLike[] =>
  [
    [-1, -3],
    [1, -3],
    [1, -1],
    [3, -1],
    [3, 1],
    [1, 1],
    [1, 3],
    [-1, 3],
    [-1, 1],
    [-3, 1],
    [-3, -1],
    [-1, -1],
  ].map(([x, y]) => ({ x: x! * w, y: y! * w }));

class LightingValidationLab extends Scene {
  private readonly cases: Record<SceneName, Fixture> = {
    Geometry: fixture(),
    'Four lights': fixture(),
    Tracking: fixture(),
    Directional: fixture(),
    Complex: fixture(),
  };
  private readonly movingParent = new Container();
  private readonly lights = lightColors.map(color => new PointLight({ color: new Color(color), radius: 600, softness: 0 }));
  private readonly sun = new DirectionalLight({ softness: 0.1 });
  private readonly markers = lightColors.map(color => {
    const marker = new Graphics();
    marker.fillColor = new Color(color);
    marker.lineColor = Color.white;
    marker.lineWidth = 2;
    marker.drawCircle(0, 0, 7);

    return marker;
  });
  private readonly alphaArt = new Graphics();
  private readonly alphaTarget = new RenderTexture(128, 128);
  private readonly alphaDisplay = new Sprite(this.alphaTarget).setAnchor(0.5).setPosition(652, 274);
  private readonly receivers: Sprite[] = [];
  private normalMap!: AlphaNormals;
  private lighting!: LightmapLighting;
  private shadows = 'Default shadows';
  private panel!: DemoPanel<typeof controls>;
  private mode: SceneName = 'Geometry';
  private frame = 0;
  private playing = false;
  private reversed = false;
  private lastAlpha = -1;

  override init(): void {
    const field = new Graphics();
    field.fillColor = new Color(0x98989d);
    field.drawRectangle(-640, -640, width + 1280, height + 1280);
    field.lineColor = new Color(0x737681);
    field.lineWidth = 1;

    for (let x = -640; x <= width + 640; x += 32) {
      field.drawLine(x, -640, x, height + 640);
    }

    for (let y = -640; y <= height + 640; y += 32) {
      field.drawLine(-640, y, width + 640, y);
    }

    this.root.addChild(field);
    this.track(this.alphaArt);
    this.track(this.alphaTarget);
    this.buildCases();
    this.root.addChild(...this.markers);
    this.lighting = this.systems.add(
      new LightmapLighting({
        ambient: new Color(0x4f505b),
        lightResolution: 1,
        shadowResolution: 1024,
        fieldMargin: 0.3,
      }),
    );

    // The validation build can expose the optional shadow marcher. Released types omit this diagnostic.
    if ('backend' in this.lighting) {
      const { backend } = this.lighting;

      if (backend && typeof backend === 'object' && 'shadowFiller' in backend) {
        backend.shadowFiller = 'gpu';
        this.shadows = backend.shadowFiller === 'gpu' ? 'GPU shadows' : 'CPU shadows';
      }
    }

    this.lighting.add(this.track(this.sun));

    for (const light of this.lights) {
      this.lighting.add(this.track(light));
    }

    for (const testCase of Object.values(this.cases)) {
      this.track(testCase.root);
    }

    this.selectScene('Geometry');
    this.panel = demoPanel({
      scene: this,
      title: 'Lighting Validation Lab',
      layout: 'bar',
      controls,
      actions: {
        'Play / Pause': this.togglePlayback,
        'Step frame': () => this.moveTimeline(1),
        'Reverse lights': this.reverseRegistration,
      },
      onChange: (key, _, values) => {
        if (key === 'scene' && values.scene !== this.mode) {
          this.selectScene(values.scene);
        }

        if (key === 'frame') {
          this.frame = values.frame;
          this.playing = false;
        }
      },
    });
    this.inputs.onTrigger(Keyboard.Space, this.togglePlayback);
    this.inputs.onTrigger(Keyboard.Left, () => this.moveTimeline(-1));
    this.inputs.onTrigger(Keyboard.Right, () => this.moveTimeline(1));
    this.inputs.onTrigger(Keyboard.PageDown, () => this.moveTimeline(-45));
    this.inputs.onTrigger(Keyboard.PageUp, () => this.moveTimeline(45));
    this.inputs.onTrigger(Keyboard.L, () => this.panel.step('lights'));
    this.inputs.onTrigger(Keyboard.O, this.reverseRegistration);
    this.inputs.onTrigger(Keyboard.V, () => this.panel.step('view'));

    for (const [index, key] of [Keyboard.One, Keyboard.Two, Keyboard.Three, Keyboard.Four, Keyboard.Five].entries()) {
      this.inputs.onTrigger(key, () => this.panel.set('scene', sceneNames[index]!));
    }
  }

  private readonly togglePlayback = (): void => {
    if (this.playing) {
      this.playing = false;
      this.panel.set('frame', this.frame);
    } else {
      this.playing = true;
    }
  };

  private moveTimeline(step: number): void {
    this.panel.set('frame', (this.frame + step + frameCount) % frameCount);
  }

  override fixedUpdate(): void {
    if (this.playing) {
      this.frame = (this.frame + 1) % frameCount;
    }
  }

  override update(): void {
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const visibleHeight = Math.max(1, viewport.contentHeight * viewport.scale);
    const phase = (this.frame * Math.PI * 2) / frameCount;
    const moving = this.mode === 'Tracking';
    const sunlit = this.mode === 'Directional';
    const complex = this.mode === 'Complex';
    const multi = this.mode === 'Four lights' || moving;
    this.movingParent.setPosition(535 + 120 * Math.sin(phase), 285 + 42 * Math.cos(phase));
    this.movingParent.rotation = (360 * this.frame) / frameCount;
    const zoom = Math.min(this.app.width / width, visibleHeight / worldHeight) * (moving ? 1 + 0.21 * Math.sin(phase * 2) : 1);
    // Frame the authored world above the native controls without moving any caster or light.
    const panelOffset = (this.app.height - visibleHeight) / (2 * zoom);
    this.app.rendering.view
      .setCenter(width / 2 + (moving ? 104 * Math.sin(phase) : sunlit ? 88 * Math.sin(phase) : 0), worldHeight / 2 + panelOffset)
      .setZoom(zoom);
    this.sun.enabled = sunlit;
    this.sun.rotation = 36 * Math.sin(phase);
    this.sun.intensity = 0.15 + (1.15 * (1 - Math.cos(phase))) / 2;

    for (const [index, light] of this.lights.entries()) {
      const [x, y] = lightPositions[index]!;
      light.setPosition(
        complex && index === 3 ? 335 + 180 * Math.sin(phase) : x + (moving ? 90 * Math.sin(phase + index) : 0),
        complex && index === 3 ? 140 : y + (moving ? 82 * Math.cos(phase + index) : 0),
      );
      light.intensity = multi ? 1.42 : 2.45;
      const selected = this.panel.values.lights;
      light.enabled = !sunlit && (multi || index === 3) && (selected === 'All' || selected === individualLights[index]);
      this.markers[index]!.position.copy(light.position);
      this.markers[index]!.visible = light.enabled && this.panel.values.view === 'Composite';
    }

    if (complex) {
      this.updateAlpha(Math.floor(this.frame / 45) % 2);
    }

    this.lighting.debug = viewModes[this.panel.values.view];
    this.panel.status(
      `Frame ${String(this.frame).padStart(3, '0')} / ${frameCount - 1} | ${this.app.backend.backendType} | ${this.shadows} | ${sceneHints[this.mode]}`,
    );
  }

  private readonly reverseRegistration = (): void => {
    this.reversed = !this.reversed;

    for (const light of this.lights) {
      this.lighting.remove(light);
    }

    for (const light of this.reversed ? [...this.lights].reverse() : this.lights) {
      this.lighting.add(light);
    }
  };

  private selectScene(name: SceneName): void {
    const next = this.cases[name];
    const previous = this.cases[this.mode];

    for (const source of previous.sources) {
      this.lighting.stopOccluding(source);
    }

    for (const receiver of this.receivers) {
      this.lighting.stopNormals(receiver);
    }

    this.root.removeChild(previous.root);
    this.root.addChildAt(next.root, 1);

    for (const source of next.sources) {
      this.lighting.occludeFrom(source);
    }

    if (name === 'Complex') {
      for (const receiver of this.receivers) {
        this.lighting.normalsFrom(receiver, this.normalMap);
      }
    }

    this.mode = name;
  }

  private buildCases(): void {
    const geometry = this.cases.Geometry;
    wall(geometry, box(585, 330, 7, 152));
    wall(geometry, box(696, 253, 85, 72));
    wall(geometry, box(750, 305, 66, 83));
    wall(geometry, cross(24)).setPosition(474, 287).setRotation(23);
    wall(geometry, box(352, 166, 120, 9)).setRotation(-12);

    const composition = this.cases['Four lights'];
    wall(composition, box(460, 92, 12, 340));
    wall(composition, box(557, 258, 230, 15));
    wall(composition, cross(18)).setPosition(343, 304).setRotation(30);

    const tracking = this.cases.Tracking;
    tracking.root.addChild(this.movingParent);
    const movingCaster = slab(this.movingParent, cross(23));
    tracking.sources.push(new PolygonOccluder(cross(23), { node: movingCaster }));
    wall(tracking, box(720, 140, 16, 215));
    wall(tracking, box(310, 420, 160, 12));

    const directional = this.cases.Directional;
    wall(directional, box(-170, 164, 24, 246));
    wall(directional, box(335, 170, 34, 224));
    wall(directional, cross(28)).setPosition(690, 366).setRotation(8);

    const complex = this.cases.Complex;
    const physics = this.track(new PhysicsWorld());
    const bar = slab(complex.root, box(-62, -17, 124, 34), 0x98b7c8);
    physics.attach(bar, { type: 'static', shape: new BoxShape(124, 34), position: { x: 329, y: 272 }, angle: 0.4 });
    complex.sources.push(new PhysicsOccluder(physics));
    this.buildTileWall(complex);
    complex.root.addChild(this.alphaDisplay);
    complex.sources.push(new AlphaOccluder(this.alphaDisplay, { threshold: 0.55 }));
    this.buildReceivers(complex.root);
  }

  private buildTileWall(target: Fixture): void {
    const texture = this.track(Texture.fromColor(new Color(0xa6b8bf), 1));
    const tileset = new TileSet({
      name: 'Opaque wall',
      tileWidth: 29,
      tileHeight: 29,
      tileImages: [new TextureRegion(texture, { x: 0, y: 0, width: 1, height: 1 })],
    });
    const layer = new TileLayer({ id: 1, name: 'Wall', width: 4, height: 4, tileWidth: 29, tileHeight: 29, tilesets: [tileset] });

    for (const [x, y] of [
      [0, 0],
      [1, 0],
      [2, 0],
      [2, 1],
      [2, 2],
      [3, 2],
    ]) {
      layer.setTileAt(x!, y!, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    }

    const map = this.track(new TileMap({ width: 4, height: 4, tileWidth: 29, tileHeight: 29, tilesets: [tileset], layers: [layer] }));
    const node = new TileMapNode(map).setPosition(440, 225);
    target.root.addChild(node);
    target.sources.push(new TileLayerOccluder(layer, { node }));
  }

  private buildReceivers(parent: Container): void {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error('The receiver texture requires a 2D canvas.');
    }

    const taper = context.createRadialGradient(48, 48, 12, 48, 48, 46);
    taper.addColorStop(0, '#d6d3c4');
    taper.addColorStop(0.8, '#b7b6ac');
    taper.addColorStop(1, '#b7b6ac00');
    context.fillStyle = taper;
    context.fillRect(0, 0, 96, 96);
    const color = this.track(new Texture(canvas));
    this.normalMap = new AlphaNormals(color);
    this.track(this.normalMap.texture);
    this.receivers.push(
      new Sprite(color).setAnchor(0.5).setPosition(432, 403).setScale(2),
      new Sprite(color).setAnchor(0.5).setPosition(491, 451).setScale(2),
    );
    parent.addChild(...this.receivers);
  }

  private updateAlpha(step: number): void {
    if (step === this.lastAlpha) {
      return;
    }

    this.lastAlpha = step;
    this.alphaArt.clear();
    this.alphaArt.fillColor = new Color(0xc0ad91);
    this.alphaArt.drawRectangle(14, 14, 16, 100);
    this.alphaArt.drawRectangle(98, 14, 16, 100);

    if (step === 0) {
      this.alphaArt.drawRectangle(30, 55, 68, 18);
    } else {
      this.alphaArt.drawRectangle(54, 14, 20, 100);
    }

    this.app.rendering.renderTo(this.alphaArt, { target: this.alphaTarget, clear: Color.transparent });
  }
}

const requested = new URLSearchParams(location.search).get('backend');
const backend = requested === 'webgpu' || requested === 'webgl2' ? requested : 'auto';
const app = new Application({
  scenes: { LightingValidationLab },
  canvas: { width, height, mount: document.body, sizing: new ResponsiveCanvasSizing() },
  fixedTimeStep: 1 / 60,
  backend: { type: backend },
  clearColor: new Color(0x121720),
});
await startExample(app, () => app.start(LightingValidationLab));
