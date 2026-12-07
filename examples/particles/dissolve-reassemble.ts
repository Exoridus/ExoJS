import { Application, Color, Graphics, ResponsiveCanvasSizing, Scene, type Seconds, Text } from '@codexo/exojs';
import { MorphToShape, particlesExtension, ParticleShape, ParticleSystem, ShapeCorrespondence, ShapeSpawn } from '@codexo/exojs/particles';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

// Original procedural artwork. CPU pixels are sampled once; the effect itself is native particles.
const crystal = (): ParticleShape => {
  const size = 180;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5 - size / 2) / (size / 2);
      const ny = (y + 0.5 - size / 2) / (size / 2);
      const radius = Math.hypot(nx, ny);
      const angle = Math.atan2(ny, nx);
      const edge = 0.68 + 0.16 * Math.cos(angle * 6);
      const cutout = radius > 0.24 && radius < 0.34;
      const alpha = cutout ? 0 : Math.min(1, Math.max(0, (edge - radius) * 90));
      const offset = (y * size + x) * 4;

      data[offset] = Math.round(96 + 112 * (0.5 + 0.5 * Math.sin(angle * 2)));
      data[offset + 1] = Math.round(128 + 116 * (1 - radius));
      data[offset + 2] = 255;
      data[offset + 3] = Math.round(alpha * 255);
    }
  }

  return ParticleShape.fromPixels({ width: size, height: size, data }, { step: 2, scale: 1.8 });
};

const word = (): ParticleShape => {
  const canvas = document.createElement('canvas');
  canvas.width = 300;
  canvas.height = 140;
  const context = canvas.getContext('2d')!;
  const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
  gradient.addColorStop(0, '#ffb369');
  gradient.addColorStop(1, '#fb6ca8');
  context.fillStyle = gradient;
  context.font = '900 118px system-ui';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText('EXO', 150, 70);

  return ParticleShape.fromPixels(context.getImageData(0, 0, 300, 140), { step: 2, scale: 1.05 });
};

const halo = (): ParticleShape => {
  const points: number[] = [];
  const colors: number[] = [];

  for (let ring = 0; ring < 18; ring++) {
    for (let i = 0; i < 180; i++) {
      const angle = (i / 180) * Math.PI * 2;
      const radius = 72 + ring * 2.8 + 14 * Math.sin(angle * 5);
      points.push(Math.cos(angle) * radius, Math.sin(angle) * radius);
      colors.push((0xff000000 | (180 << 16) | (Math.round(150 + ring * 5) << 8) | 255) >>> 0);
    }
  }

  return new ParticleShape(points, colors);
};

const controls = {
  progress: slider('Morph', { min: 0, max: 1, step: 0.005, value: 0 }),
  scatter: slider('Dispersal', { min: 0, max: 250, step: 5, value: 145 }),
  target: choice('Target', ['EXO', 'Halo'] as const),
  autoplay: toggle('Animate', true),
};

class DissolveReassemble extends Scene {
  private readonly source = crystal();
  private readonly targets = { EXO: word(), Halo: halo() };
  private readonly title = new Text('DISSOLVE / REASSEMBLE', { fontSize: 34, fontWeight: '700', fillColor: new Color(232, 241, 255) });
  private readonly subtitle = new Text('Every colored pixel keeps its identity. Scrub the transition in either direction.', {
    fontSize: 16,
    fillColor: new Color(146, 162, 190),
  });
  private readonly sourceLabel = new Text('01  /  SOURCE PIXELS', { fontSize: 13, fillColor: new Color(144, 217, 255) });
  private readonly targetLabel = new Text('02  /  RECONSTRUCTED SHAPE', { fontSize: 13, fillColor: new Color(255, 166, 157) });
  private readonly background = new Graphics();
  private system!: ParticleSystem;
  private morph!: MorphToShape;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private currentTarget = 'EXO';
  private elapsed = 0;
  private duration = 5;

  override init(): void {
    this.background.fillColor = new Color(16, 24, 42);
    this.background.drawRectangle(0, 0, 1, 1);
    this.root.addChild(this.background, this.title, this.subtitle, this.sourceLabel, this.targetLabel);
    this.rebuild('EXO');
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        Restart: () => {
          this.elapsed = 0;
          this.panel.set('progress', 0);
        },
        'Slow / Normal': () => {
          this.duration = this.duration === 5 ? 10 : 5;
        },
      },
    });
  }

  private rebuild(target: keyof typeof this.targets): void {
    if (this.system) {
      this.systems.remove(this.system);
      this.system.destroy();
    }

    const pairing = new ShapeCorrespondence(this.source, this.targets[target], { strategy: 'spatial' });
    this.system = new ParticleSystem({ capacity: Math.max(1, pairing.count) });
    this.system.addSpawnModule(new ShapeSpawn(pairing.source, { lifetime: 3600, scale: 2.9 }));
    this.morph = new MorphToShape(pairing, { progress: 0, dispersion: 145, seed: 2026 });
    this.system.addUpdateModule(this.morph);
    this.root.addChild(this.system);
    this.systems.add(this.system);
    this.currentTarget = target;
  }

  override update(delta: Seconds): void {
    const values = this.panel.values;

    if (values.target !== this.currentTarget) {
      this.rebuild(values.target);
    }

    this.app.rendering.view.setCenter(this.app.width / 2, this.app.height / 2);
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const { width, contentHeight } = viewport;
    this.root.setScale(viewport.scale);
    const effectTop = 126;
    const labelY = Math.max(effectTop, contentHeight - 44);
    const effectBottom = Math.max(effectTop, labelY - 20);
    // Both shape endpoints fit within 160 units per axis. The scatter arc is
    // bounded by its configured magnitude per axis, including at the midpoint.
    const radius = 160 + values.scatter;
    const effectScale = Math.max(0, Math.min((width - 96) / (2 * (235 + radius)), (effectBottom - effectTop) / (2 * radius)));
    const centerY = (effectTop + effectBottom) / 2;
    const labelScale = Math.max(0, Math.min(1, (width / 2 - 48) / 225));
    this.system.setPosition(width / 2, centerY).setScale(effectScale);
    this.morph.sourceOffset.set(-235, 0);
    this.morph.targetOffset.set(235, 0);
    this.title.setPosition(36, 28).setScale(Math.min(1, width / 900));
    this.subtitle.setPosition(36, 75).setScale(Math.min(1, width / 1000));
    this.sourceLabel.setScale(labelScale).setPosition(width / 4 - (this.sourceLabel.textBounds.width * labelScale) / 2, labelY);
    this.targetLabel.setScale(labelScale).setPosition((width * 3) / 4 - (this.targetLabel.textBounds.width * labelScale) / 2, labelY);
    this.background.setPosition(24, 114).setScale(width - 48, Math.max(50, contentHeight - 140));

    if (values.autoplay) {
      this.elapsed += delta;
      const phase = (this.elapsed / this.duration) % 2;
      const fraction = Math.min(1, Math.max(0, (phase < 1 ? phase : 2 - phase) * 1.3 - 0.15));
      this.panel.set('progress', fraction);
    }

    this.morph.progress = this.panel.values.progress;
    this.morph.dispersion = values.scatter;
    this.panel.status(
      `${this.system.aliveCount.toLocaleString()} colored particles | ${this.system.simulationBackend} | coherent Morton pairing | ${this.duration}s each direction`,
    );
  }
}

const app = new Application({
  scenes: { DissolveReassemble },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new ResponsiveCanvasSizing({ minAspect: 1 }) },
  clearColor: new Color(8, 13, 25),
  extensions: [particlesExtension],
});
await startExample(app, () => app.start(DissolveReassemble));
