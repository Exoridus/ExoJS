import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import {
  Camera2D,
  Container,
  DropShadowFilter,
  Graphics,
  type RenderingContext,
  RetainedContainer as RetainedGroup,
  Sprite,
  Spritesheet,
  Text,
  View,
} from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { type DemoPanel, demoPanel, startExample, toggle, type ToggleSpec } from '@examples/runtime';

// The same authored terrain can use ordinary or retained grouping. Camera
// movement, sparse mutations and a deep effect boundary are independent controls.
const FIELD_COLUMNS = 96;
const FIELD_ROWS = 60;
const TILE_SPACING = 34;
const FIELD_COUNT = FIELD_COLUMNS * FIELD_ROWS;

class RetainedContainerScene extends Scene {
  private sheet!: Spritesheet;
  // Typed as the base Container so the same field code works whether the
  // active group is a RetainedGroup or a plain Container.
  private field!: Container;
  private readonly camera = this.track(new Camera2D({ center: { x: 0, y: 0 }, size: { width: 1280, height: 720 } }));
  private readonly presentation = this.track(new View({ camera: this.camera }));
  private readonly shadow = this.track(new DropShadowFilter({ offsetX: 3, offsetY: 4, blur: 2 }));
  private focus!: Container;
  private readonly mutable: Sprite[] = [];
  private sparse = false;
  private effects = false;
  private pan = true;
  private moving = true;
  private mutationStep = -1;
  private retained = true;
  private elapsed = 0;
  private readonly costs = ['Tap for plain', 'Tap for retained'];
  private readonly backing = this.track(new Graphics());
  private readonly comparison = this.track(new Text('', { fontSize: 43, fillColor: Color.white, align: 'center' }).setAnchor(0.5));
  // Exponential moving average of the wall-clock frame time, so the readout
  // is legible instead of flickering frame to frame.
  private smoothedFrameMs = 0;

  private panel!: DemoPanel<{ retained: ToggleSpec; sparse: ToggleSpec; effects: ToggleSpec; pan: ToggleSpec; moving: ToggleSpec }>;

  override async load(): Promise<void> {
    this.sheet = new Spritesheet(
      await this.loader.load(assets.textures.platformerTilesImage),
      await this.loader.load(assets.atlases.platformerTiles),
    );
  }

  override init(): void {
    this.backing.fillColor = new Color(12, 21, 32, 0.94);
    this.backing.drawRectangle(0, 0, this.app.width, 90);
    this.field = this.buildField(this.retained);
    this.presentation.root = this.field;

    this.panel = demoPanel({
      scene: this,
      controls: {
        retained: toggle('Retained group', this.retained),
        sparse: toggle('Sparse mutations', this.sparse),
        effects: toggle('Nested shadow', this.effects),
        pan: toggle('Camera movement', this.pan),
        moving: toggle('Group movement', this.moving),
      },
      onChange: (key, value) => {
        if (key === 'retained' && value !== this.retained) {
          this.smoothedFrameMs = 0;
          this.retained = value;
          this.field.destroy();
          this.field = this.buildField(value);
          this.presentation.root = this.field;
        } else if (key === 'sparse') {
          this.sparse = value;
        } else if (key === 'pan') {
          this.pan = value;
        } else if (key === 'moving') {
          this.moving = value;
        } else if (key === 'effects') {
          this.effects = value;
          this.focus.filters = value ? [this.shadow] : [];
        }
      },
    });
    this.track(this.app.input.onPointerTap.subscribe(() => this.panel.set('retained', !this.retained)));
    this.systems.add({
      postFrame: () => {
        const stats = this.app.backend.stats;
        // CPU frame cost includes submission, not asynchronous GPU time or an isolated collection benchmark.
        this.smoothedFrameMs =
          this.smoothedFrameMs === 0 ? stats.frameTimeMs : this.smoothedFrameMs + (stats.frameTimeMs - this.smoothedFrameMs) * 0.1;

        if (stats.frameTimeMs > 0) {
          this.costs[Number(this.retained)] = `${this.retained ? 'Retained' : 'Plain'} ${this.smoothedFrameMs.toFixed(2)} ms`;
        }

        this.panel.status(
          `${FIELD_COUNT} sprites | ${stats.drawCalls} draws | ${(stats.bufferUploadBytes / 1024).toFixed(1)} KiB buffers | ${stats.encoderRenderPasses ?? 'n/a'} GPU encoder passes | ${this.smoothedFrameMs.toFixed(2)} ms CPU frame`,
        );
      },
    });
  }

  override update(delta: Seconds): void {
    this.elapsed += delta;
    const step = Math.floor(this.elapsed * 2);

    if (this.sparse && step !== this.mutationStep) {
      this.mutationStep = step;
      this.focus.modulate = step % 2 === 0 ? new Color(178, 232, 209) : Color.white;

      for (let index = 0; index < 12; index++) {
        const sprite = this.mutable[(step * 12 + index) % this.mutable.length]!;
        sprite.rotation = step % 2 === 0 ? 8 : 0;
      }
    }
  }

  override draw(context: RenderingContext): void {
    const app = this.app;
    const { width, height } = app;

    this.camera.resize(width, height);
    this.camera.setCenter(this.pan ? Math.cos(this.elapsed * 0.23) * 380 : 0, this.pan ? Math.sin(this.elapsed * 0.31) * 170 : 0);
    this.field.setPosition(this.moving ? Math.sin(this.elapsed * 0.5) * 45 : 0, this.moving ? Math.cos(this.elapsed * 0.4) * 30 : 0);
    context.renderView(this.presentation);
    this.comparison.text = this.costs.join('     ');
    this.comparison.setPosition(width / 2, height - 45);
    this.backing.setPosition(0, height - 90);
    context.render(this.backing, { view: context.screenView });
    context.render(this.comparison, { view: context.screenView });
  }

  /**
   * Build the decor field into a fresh container of the requested tier.
   * Both branches produce an identical scene; only the container type differs,
   * which is the whole point of the comparison.
   */
  private buildField(retained: boolean): Container {
    // The ONLY line that opts into the retained tier. There is no runtime
    // toggle on the instance itself - the tier is chosen at construction.
    const group = retained ? new RetainedGroup() : new Container();
    this.focus = new Container();
    this.focus.filters = this.effects ? [this.shadow] : [];
    this.mutable.length = 0;
    // Two levels below the retained boundary exercise the native branch escape.
    group.addChild(new Container().addChild(this.focus));

    const frames = ['bush', 'grass', 'mushroom_red', 'rock', 'water', 'terrain_sand_block_center'].map(name => this.sheet.getFrame(name));

    for (let row = 0; row < FIELD_ROWS; row++) {
      for (let column = 0; column < FIELD_COLUMNS; column++) {
        const sprite = new Sprite(this.sheet.texture);

        const river = FIELD_COLUMNS * 0.5 + Math.sin(row * 0.16) * 9;
        const riverDistance = Math.abs(column - river);
        const frame = riverDistance < 3 ? 4 : riverDistance < 5 ? 5 : (column * 13 + row * 7) % 4;
        sprite.setTextureFrame(frames[frame]);
        sprite.setAnchor(0.5);
        sprite.setPosition((column - (FIELD_COLUMNS - 1) / 2) * TILE_SPACING, (row - (FIELD_ROWS - 1) / 2) * TILE_SPACING);
        sprite.setScale(0.53);

        if (row >= 26 && row < 34 && column >= 50 && column < 58) {
          this.focus.addChild(sprite);
          this.mutable.push(sprite);
        } else {
          group.addChild(sprite);
        }
      }
    }

    return group;
  }

  override destroy(): void {
    this.panel?.dispose();
    this.field?.destroy();
    this.sheet?.clear();
    super.destroy();
  }
}

const app = new Application({
  scenes: { RetainedContainerScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(37, 61, 43),
});

await startExample(app, () => app.start(RetainedContainerScene));
