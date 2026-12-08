import { Application, Color, Graphics, ResponsiveCanvasSizing, Scene, type Seconds, Text } from '@codexo/exojs';
import { MorphToShape, particlesExtension, ParticleShape, ParticleSystem, ShapeCorrespondence, ShapeSpawn } from '@codexo/exojs/particles';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

const sampleCount = 4096;

const outline = (): ParticleShape => {
  const path: number[] = [];

  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const radius = i % 2 === 0 ? 150 : 66;
    path.push(Math.cos(angle) * radius, Math.sin(angle) * radius);
  }

  return ParticleShape.fromPath(path, { count: sampleCount, closed: true, color: 0xffffce72 });
};

const surface = (): ParticleShape =>
  ParticleShape.fromTriangles([-150, -110, 150, -110, 150, 110, -150, 110], {
    indices: [0, 1, 2, 0, 2, 3],
    count: sampleCount,
    seed: 47,
    color: 0xff9a88ff,
  });

const spiral = (): ParticleShape => {
  const points: number[] = [];
  const colors: number[] = [];

  for (let i = 0; i < sampleCount; i++) {
    const t = i / (sampleCount - 1);
    const angle = t * Math.PI * 18;
    const radius = 8 + Math.sqrt(t) * 145;
    points.push(Math.cos(angle) * radius, Math.sin(angle) * radius);
    colors.push((0xff000000 | (Math.round(160 + 90 * t) << 16) | (220 << 8) | 120) >>> 0);
  }

  return new ParticleShape(points, colors);
};

const controls = {
  strategy: choice('Correspondence', ['spatial', 'index', 'shuffle'] as const),
  target: choice('Target source', ['Triangle surface', 'Spiral'] as const),
  progress: slider('Morph progress', { min: 0, max: 1, step: 0.005, value: 0.5 }),
  animate: toggle('Animate', true),
};

class ParticleMorphingLab extends Scene {
  private readonly source = outline();
  private readonly targets = { 'Triangle surface': surface(), Spiral: spiral() };
  private readonly heading = new Text('PARTICLE MORPHING LAB', { fontSize: 34, fontWeight: '700', fillColor: new Color(232, 241, 255) });
  private readonly caption = new Text('Arc-length contour → sampled surface. Compare coherent pairing, index order and seeded shuffling.', {
    fontSize: 16,
    fillColor: new Color(146, 162, 190),
  });
  private readonly background = new Graphics();
  private system!: ParticleSystem;
  private morph!: MorphToShape;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private configuration = '';
  private elapsed = 0;
  private scatter = 0;
  private cpu = false;
  private buildMs = 0;

  override init(): void {
    this.background.fillColor = new Color(17, 26, 43);
    this.background.drawRectangle(0, 0, 1, 1);
    this.root.addChild(this.background, this.heading, this.caption);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        'Scatter / Direct': () => {
          this.scatter = this.scatter === 0 ? 115 : 0;
        },
        'CPU / Automatic': () => {
          this.cpu = !this.cpu;
          this.configuration = '';
        },
        Replay: () => {
          this.elapsed = 0;
        },
      },
    });
    this.rebuild();
  }

  private rebuild(): void {
    if (this.system) {
      this.systems.remove(this.system);
      this.system.destroy();
    }

    const start = performance.now();
    const values = this.panel.values;
    const correspondence = new ShapeCorrespondence(this.source, this.targets[values.target], { strategy: values.strategy, seed: 29 });
    this.buildMs = performance.now() - start;
    this.system = new ParticleSystem({ capacity: sampleCount, simulation: this.cpu ? 'cpu' : 'auto' });
    this.system.addSpawnModule(new ShapeSpawn(correspondence.source, { lifetime: 3600, scale: 2.2 }));
    this.morph = new MorphToShape(correspondence, { progress: values.progress, dispersion: this.scatter, seed: 29 });
    this.system.addUpdateModule(this.morph);
    this.root.addChild(this.system);
    this.systems.add(this.system);
    this.configuration = `${values.target}/${values.strategy}/${this.cpu}`;
  }

  override update(delta: Seconds): void {
    const values = this.panel.values;

    if (`${values.target}/${values.strategy}/${this.cpu}` !== this.configuration) {
      this.rebuild();
    }

    if (values.animate) {
      this.elapsed += delta;
      const t = (this.elapsed / 4) % 2;
      this.panel.set('progress', t <= 1 ? t : 2 - t);
    }

    this.morph.progress = this.panel.values.progress;
    this.morph.dispersion = this.scatter;
    this.app.rendering.view.setCenter(this.app.width / 2, this.app.height / 2);
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const { width, contentHeight } = viewport;
    this.root.setScale(viewport.scale);
    const effectScale = Math.min(width / 1100, contentHeight / 540);
    this.system.setPosition(width / 2, contentHeight * 0.55).setScale(effectScale);
    this.morph.sourceOffset.set(-240, 0);
    this.morph.targetOffset.set(240, 0);
    this.heading.setPosition(36, 28).setScale(Math.min(1, width / 900));
    this.caption.setPosition(36, 75).setScale(Math.min(1, width / 1150));
    this.background.setPosition(24, 112).setScale(width - 48, Math.max(50, contentHeight - 136));
    this.panel.status(
      `${this.system.aliveCount.toLocaleString()} live | ${this.system.simulationBackend} | pairing ${this.buildMs.toFixed(2)} ms | frame ${this.app.backend.stats.rawFrameDeltaMs.toFixed(1)} ms | seed 29`,
    );
  }
}

const app = new Application({
  scenes: { ParticleMorphingLab },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new ResponsiveCanvasSizing({ minAspect: 1 }) },
  clearColor: new Color(8, 13, 25),
  extensions: [particlesExtension],
});
await startExample(app, () => app.start(ParticleMorphingLab));
