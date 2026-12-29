import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { type LoaderScope } from '@codexo/exojs/assets';
import { Keyboard } from '@codexo/exojs/input';
import { Container, Graphics, Text } from '@codexo/exojs/rendering';
import { ParticleSystem, VisualEffect, type VisualEffectDocument, type VisualEffectInstance, VisualEffectSystem } from '@codexo/exojs/vfx';
import { assets } from '@codexo/exojs-assets';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

const width = 1200;
const height = 720;
const controls = {
  effect: choice('Asset', ['Campfire', 'Explosion', 'Shockwave'] as const, 'Campfire'),
  intensity: slider('Intensity', { min: 0, max: 3, step: 0.05, value: 1 }),
  color: choice('Color', ['Amber', 'Azure', 'Violet'] as const, 'Amber'),
  move: toggle('Move attachment', false),
};
type Selection = 'Campfire' | 'Explosion' | 'Shockwave';
const colors = { Amber: new Color(0xffb44c), Azure: new Color(0x55ceff), Violet: new Color(0xce7dff) };
const descriptors = { Campfire: assets.effects.campfire, Explosion: assets.effects.explosion, Shockwave: assets.effects.shockwave };

const label = (text: string, x: number, y: number, size = 14, color = 0x92a6bc): Text =>
  new Text(text, { fontSize: size, fillColor: new Color(color), fontFamily: 'sans-serif' }).setPosition(x, y);

class NativeEffectAssetsScene extends Scene {
  public readonly effects = new VisualEffectSystem({ capacity: 256 });
  public readonly attachment = new Container().setPosition(870, 410);
  public instance: VisualEffectInstance | null = null;
  public savedJSON = '';
  public panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private definitions!: Record<Selection, VisualEffect>;
  private selection: Selection = 'Campfire';
  private savedScope: LoaderScope | null = null;
  private loadRevision = 0;
  private elapsed = 0;
  private statusClock = 0;
  private loading = false;
  private readonly marker = new Graphics();
  private readonly message = label('Loaded from campfire.vfx.json', 650, 504, 13, 0x7f9aaf);

  public override async load(): Promise<void> {
    const [Campfire, Explosion, Shockwave] = await Promise.all([
      this.loader.load({ type: VisualEffect, source: descriptors.Campfire.source }),
      this.loader.load({ type: VisualEffect, source: descriptors.Explosion.source }),
      this.loader.load({ type: VisualEffect, source: descriptors.Shockwave.source }),
    ]);
    this.definitions = { Campfire, Explosion, Shockwave };
  }

  public override init(): void {
    this.buildMap();
    this.root.addChild(this.attachment, this.message);
    this.systems.add({
      preFrame: (delta: Seconds): void => {
        this.elapsed += delta;

        if (this.panel?.values.move === true) {
          const baseY = this.selection === 'Campfire' ? 410 : 335;
          this.attachment.setPosition(870 + Math.sin(this.elapsed * 0.6) * 150, baseY + Math.cos(this.elapsed * 0.7) * 35);
          this.attachment.setRotation(Math.sin(this.elapsed * 0.4) * 15);
        }
      },
    });
    this.systems.add(this.effects);
    this.effects.play(this.definitions.Campfire, { position: { x: 230, y: 440 }, scale: 0.85, seed: 11 });
    this.effects.play(this.definitions.Campfire, {
      position: { x: 430, y: 405 },
      scale: 0.65,
      seed: 27,
      parameters: { intensity: 0.65, color: new Color(0xe4c17c) },
    });
    this.marker.lineColor = new Color(0x6ba3bf, 0.55);
    this.marker.lineWidth = 1;
    this.marker.drawCircle(0, 0, 30).drawLine(-40, 0, 40, 0).drawLine(0, -40, 0, 40);
    this.attachment.addChild(this.marker);
    this.panel = demoPanel({
      scene: this,
      title: 'NATIVE EFFECT ASSETS',
      layout: 'bar',
      hint: 'Three JSON assets. Independent instances. Native attachment. Space pauses; R replays.',
      controls,
      actions: {
        Replay: () => this.playSelection(),
        Drain: () => {
          this.instance?.stop();
        },
        'Save + reload': () => {
          void this.saveAndReload().catch(error => this.panel.status(String(error), 'error'));
        },
      },
      onChange: (_key, _value, values) => {
        if (values.effect !== this.selection) {
          this.selection = values.effect;
          this.playSelection();
        }

        this.instance?.setParameters({ intensity: values.intensity, color: colors[values.color] });
      },
    });
    this.inputs.onTrigger(Keyboard.Space, () => {
      if (this.instance?.state === 'paused') {
        this.instance.resume();
      } else {
        this.instance?.pause();
      }
    });
    this.inputs.onTrigger(Keyboard.R, () => this.playSelection());
    this.playSelection();
    this.fit();
    this.track(this.app.onResize.subscribe(() => this.fit()));
    (window as Window & { __EXO_VFX_ASSETS__?: unknown }).__EXO_VFX_ASSETS__ = { app: this.app, scene: this };
  }

  public override update(delta: Seconds): void {
    this.statusClock += delta;

    if (this.statusClock < 0.25 || this.loading) {
      return;
    }

    this.statusClock = 0;
    const populations = this.root.findAll(ParticleSystem);
    const count = populations.reduce((sum, population) => sum + population.aliveCount, 0);
    const backends = [...new Set(populations.map(population => population.simulationBackend))].join(', ') || 'analytic';
    this.panel.status(
      `${this.app.backend.backendType} render | ${backends} simulation | ${count} live particles | ${populations.length} populations | ${this.effects.activeCount} effects | ${this.instance?.state ?? 'idle'}`,
    );
  }

  public override unload(): void {
    this.loadRevision++;
    this.savedScope?.destroy();
    delete (window as Window & { __EXO_VFX_ASSETS__?: unknown }).__EXO_VFX_ASSETS__;
  }

  public playSelection(): void {
    this.loadRevision++;
    this.instance?.destroy();
    const campfire = this.selection === 'Campfire';
    this.attachment.setPosition(870, campfire ? 410 : 335);
    this.instance = this.effects.play(this.definitions[this.selection], {
      attachment: this.attachment,
      scale: campfire ? 1 : 0.6,
      seed: 42,
      parameters: { intensity: this.panel?.values.intensity ?? 1, color: colors[this.panel?.values.color ?? 'Amber'] },
    });
    this.message.text = `${this.selection.toLowerCase()}.vfx.json / seed 42 / independent playback`;
  }

  /** Save the edited authored defaults, then load those exact bytes through the native loader. */
  public async saveAndReload(): Promise<void> {
    if (this.loading || this.instance === null) {
      return;
    }

    this.loading = true;
    const selection = this.selection;
    const revision = ++this.loadRevision;
    const original = this.instance.definition.toJSON();
    const parameters = {
      ...original.parameters,
      intensity: { type: 'number' as const, default: this.panel.values.intensity, min: 0, max: 3 },
      color: { type: 'color' as const, default: colors[this.panel.values.color].toHex(true) },
    };
    // The exported Blob has another location, so rebase resource references once.
    const resources = Object.fromEntries(
      Object.entries(original.resources).map(([name, resource]) => [
        name,
        resource.type === 'texture' ? { ...resource, source: new URL(resource.source, descriptors[selection].source).href } : resource,
      ]),
    );
    const document: VisualEffectDocument = { ...original, parameters, resources };
    this.savedJSON = JSON.stringify(document, null, 2);
    const url = URL.createObjectURL(new Blob([this.savedJSON], { type: 'application/json' }));
    const scope = this.loader.createScope({ name: 'edited-vfx-asset' });

    try {
      const reloaded = await scope.load({ type: VisualEffect, source: url });

      if (revision !== this.loadRevision) {
        scope.destroy();

        return;
      }

      this.instance?.destroy();
      this.savedScope?.destroy();
      this.savedScope = scope;
      this.definitions[selection] = reloaded;
      this.playSelection();
      this.message.text = `Saved ${this.savedJSON.length} bytes / validated / loaded / replayed`;
      // Download is initiated by the native button, with no DOM controls.
      const download = window.document.createElement('a');
      download.href = url;
      download.download = `${original.id}.vfx.json`;
      download.click();
    } catch (error) {
      scope.destroy();

      throw error;
    } finally {
      URL.revokeObjectURL(url);
      this.loading = false;
    }
  }

  private fit(): void {
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const available = Math.max(1, viewport.contentHeight * viewport.scale);
    const zoom = Math.min(this.app.width / width, available / 540);
    this.app.rendering.view.setCenter(width / 2, 270 + (this.app.height - available) / (2 * zoom)).setZoom(zoom);
  }

  private buildMap(): void {
    this.root.addChild(label('EXO / VFX WORKSHOP', 36, 24, 11, 0x7691a8));
    this.root.addChild(label('Author once. Play independently.', 34, 52, 30, 0xe7f0f8));
    this.root.addChild(label('MAP INSTANCES', 40, 150, 12, 0x71899d));
    this.root.addChild(label('EDITABLE INSTANCE', 650, 150, 12, 0x8db7ce));
    const terrain = new Graphics();
    terrain.lineWidth = 1;
    terrain.lineColor = new Color(0x20323f);
    terrain.fillColor = new Color(0x101e29);
    terrain.drawRectangle(35, 185, 515, 300);
    terrain.fillColor = new Color(0x0d1822);
    terrain.drawRectangle(620, 185, 545, 300);

    for (let x = 55; x < 550; x += 35) {
      terrain.drawLine(x, 185, x, 485);
    }

    for (let y = 205; y < 485; y += 35) {
      terrain.drawLine(35, y, 550, y);
    }

    this.root.addChild(terrain);

    for (const [x, y, scale] of [
      [230, 440, 0.85],
      [430, 405, 0.65],
    ] as const) {
      const wood = new Graphics();
      wood.fillColor = new Color(0x7d5236);
      wood.lineWidth = 0;
      wood.drawRectangle(-26, -5, 52, 10).setPosition(x, y).setRotation(15).setScale(scale);
      const stones = new Graphics();
      stones.fillColor = new Color(0x40525d);
      stones.lineWidth = 0;

      for (let stone = 0; stone < 10; stone++) {
        const angle = (stone * Math.PI) / 5;
        stones.drawCircle(Math.cos(angle) * 30, Math.sin(angle) * 11, 5);
      }

      stones.setPosition(x, y + 5).setScale(scale);
      this.root.addChild(stones, wood);
    }

    this.root.addChild(label('Same campfire definition. Different seed, scale and parameters.', 42, 504, 12));
  }
}

const app = new Application({
  scenes: { NativeEffectAssetsScene },
  canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x07121b),
  rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
});

await startExample(app, () => app.start(NativeEffectAssetsScene));
