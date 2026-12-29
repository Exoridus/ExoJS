import { Application, Color, Scene } from '@codexo/exojs';
import { Graphics, type RenderingContext, type RenderNode, Sprite, Texture, View } from '@codexo/exojs/rendering';

import { fail, installMeasurement, observation, type SceneMeasurements, settings, startScene } from './browser-common.ts';

declare const __EXO_SPATIAL_CPU_PROFILE__: boolean;

class Core2dBenchmarkScene extends Scene {
  private readonly _metrics: SceneMeasurements = { updateMs: 0, drawMs: 0, preparationCount: null, spatial: null };
  private readonly _leaves: Array<{ node: RenderNode; x: number; y: number }> = [];
  private readonly _view = this.track(new View(settings.width / 2, settings.height / 2, settings.width, settings.height));
  private _frame = 0;

  public override init(): void {
    const started = performance.now();
    const source = document.createElement('canvas');
    source.width = source.height = 16;
    const paint = source.getContext('2d');

    if (paint === null) {
      throw new Error('Cannot create the deterministic sprite fixture.');
    }

    paint.fillStyle = '#62c69b';
    paint.fillRect(0, 0, 16, 16);
    paint.fillStyle = '#c5f3d9';
    paint.fillRect(3, 3, 5, 5);
    const texture = this.track(new Texture(source));
    const columns = Math.ceil(Math.sqrt((settings.count * settings.width) / settings.height));
    const rows = Math.ceil(settings.count / columns);
    const cellWidth = settings.width / columns;
    const cellHeight = settings.height / rows;
    const size = Math.min(cellWidth, cellHeight) * 0.72;

    for (let index = 0; index < settings.count; index++) {
      let node: RenderNode;

      if (settings.scenario === '2d-graphics-camera') {
        const graphic = new Graphics();
        graphic.fillColor = new Color(index % 2 === 0 ? 0x62c69b : 0x729bdc);
        graphic.drawRectangle(0, 0, size, size);
        node = graphic;
      } else {
        const sprite = new Sprite(texture);
        sprite.width = sprite.height = size;
        node = sprite;
      }

      const x = ((index % columns) + 0.14) * cellWidth;
      const y = (Math.floor(index / columns) + 0.14) * cellHeight;
      node.setPosition(x, y);
      this.root.addChild(node);
      this._leaves.push({ node, x, y });
    }

    observation.sceneCreationMs = performance.now() - started;
    observation.metadata = {
      ...observation.metadata,
      population: settings.count,
      columns,
      rows,
      objectSize: size,
      textureSize: [16, 16],
      mutationPattern: '1% scattered; stride 97, phase stride 131',
      presentation: 'Ordinary Scene.draw through native Application working target and output transform',
      deterministicFrameState: true,
      sceneOwnFields: Object.getOwnPropertyNames(this).sort(),
      rootOwnFields: Object.getOwnPropertyNames(this.root).sort(),
      renderableOwnFields: Object.getOwnPropertyNames(this._leaves[0].node).sort(),
    };
    installMeasurement(this, this._metrics, settings);
  }

  public override update(): void {
    const started = performance.now();

    if (__EXO_SPATIAL_CPU_PROFILE__) {
      this._metrics.updateStartedMs = started;
    }

    const frame = ++this._frame;
    const offset = Math.sin(frame * 0.031) * 3;

    if (settings.scenario === '2d-camera' || settings.scenario === '2d-graphics-camera') {
      this._view.setCenter(settings.width / 2 + offset, settings.height / 2 + Math.cos(frame * 0.027) * 3);
    } else if (settings.scenario === '2d-sparse') {
      const count = Math.max(1, Math.floor(settings.count * 0.01));

      for (let index = 0; index < count; index++) {
        const leaf = this._leaves[(frame * 131 + index * 97) % this._leaves.length];
        leaf.node.setPosition(leaf.x + offset, leaf.y);
      }
    }

    this._metrics.updateMs = performance.now() - started;
  }

  public override draw(context: RenderingContext): void {
    const started = performance.now();

    if (__EXO_SPATIAL_CPU_PROFILE__) {
      this._metrics.drawStartedMs = started;
    }

    context.render(this.root, { view: this._view });
    this._metrics.drawMs = performance.now() - started;
  }
}

const startupStarted = performance.now();
const app = new Application({
  canvas: { width: settings.width, height: settings.height, pixelRatio: 1, mount: document.body },
  backend: { type: settings.backend },
  hello: false,
  clearColor: new Color(0x101827),
  rendering: { color: { workingFormat: 'sdr', toneMapping: 'none' }, webglAttributes: { antialias: false } },
});
void startScene(app, Core2dBenchmarkScene, startupStarted).catch(fail);
