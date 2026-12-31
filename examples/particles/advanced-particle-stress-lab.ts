import { Application, Color, ResponsiveCanvasSizing, Scene, type Seconds, Time } from '@codexo/exojs';
import { Random } from '@codexo/exojs/math';
import { BlendModes, Graphics, Text } from '@codexo/exojs/rendering';
import {
  AlphaFadeOverLifetime,
  ApplyForce,
  BurstSpawn,
  Constant,
  Drag,
  type ParticleEmitter,
  particlesExtension,
  ParticleSystem,
  ParticleSpawnModule,
  SpawnOnEvent,
  TrailParticles,
} from '@codexo/exojs/vfx';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

const controls = {
  strategy: choice('Simulation', ['Automatic', 'CPU'] as const),
  population: slider('Burst population', { min: 128, max: 200000, step: 128, value: 8192 }),
  trail: toggle('Particle trails (CPU)', false),
  subemitters: toggle('Death sparks (CPU)', false),
};

/** An ordinary native spawn module, with a reproducible owned RNG stream. */
class SeededCloud extends ParticleSpawnModule {
  private readonly random = new Random(2247);
  private pending: number;

  constructor(count: number) {
    super();
    this.pending = count;
  }

  override apply(emitter: ParticleEmitter): void {
    for (let i = 0; i < this.pending; i++) {
      const particle = emitter.emit();

      if (particle === null) {
        break;
      }

      const angle = this.random.next(0, Math.PI * 2);
      const radius = this.random.next(8, 160);
      particle.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.6);
      particle.velocity.set(Math.cos(angle) * this.random.next(20, 85), Math.sin(angle) * this.random.next(20, 85));
      particle.scale.set(1.7, 1.7);
      particle.color = (0xff000000 | (255 << 16) | (Math.round(this.random.next(80, 225)) << 8) | 80) >>> 0;
      particle.seed = i;
      particle.lifetime = this.random.next(3, 5);
    }

    this.pending = 0;
  }
}

class AdvancedParticleStressLab extends Scene {
  private readonly heading = new Text('ADVANCED PARTICLE STRESS LAB', {
    fontSize: 30,
    fontWeight: '700',
    fillColor: new Color(232, 241, 255),
  });
  private readonly caption = new Text(
    'Native simulation, real uploads and bounded events. Large settings are workloads, not performance promises.',
    { fontSize: 15, fillColor: new Color(146, 162, 190) },
  );
  private readonly background = new Graphics();
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private cloud: ParticleSystem | null = null;
  private sparks: ParticleSystem | null = null;
  private configuration = '';
  private elapsed = 0;
  private spawnMs = 0;
  private stepMs = 0;
  private burstUploads = 0;
  private burstBytes = 0;
  private frameMs = 0;

  override init(): void {
    this.root.addChild(this.background, this.heading, this.caption);
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls,
      actions: {
        'Repeat burst': () => {
          this.configuration = '';
        },
      },
    });
    this.rebuild();
  }

  private rebuild(): void {
    this.cloud?.destroy();
    this.sparks?.destroy();
    const values = this.panel.values;
    const capacity = Math.floor(values.population);
    this.cloud = new ParticleSystem({
      capacity,
      simulation: values.strategy === 'CPU' ? 'cpu' : 'auto',
      eventCapacity: 256,
      ...(values.trail ? { render: new TrailParticles({ points: 12, distance: 5, duration: 0.5, width: 2, fade: 0 }) } : {}),
    });
    this.cloud.setBlendMode(BlendModes.Additive);
    this.cloud.addSpawnModule(new SeededCloud(capacity));
    this.cloud.addUpdateModule(new Drag(0.16));
    this.cloud.addUpdateModule(new ApplyForce(0, 9));
    this.cloud.addUpdateModule(new AlphaFadeOverLifetime());
    this.sparks = new ParticleSystem({ capacity: 4096 });
    this.sparks.addUpdateModule(new AlphaFadeOverLifetime());
    this.sparks.setBlendMode(BlendModes.Additive);

    if (values.subemitters) {
      this.cloud.addEventModule(
        new SpawnOnEvent(this.sparks, new BurstSpawn({ schedule: [{ time: 0, count: 3 }], lifetime: new Constant(0.6) }), {
          trigger: { type: 'death' },
          maxParticles: 3,
          inherit: { velocity: 0.6, color: 'replace', seed: true },
        }),
      );
    }

    this.root.addChild(this.cloud, this.sparks);
    this.elapsed = 0;
    this.configuration = `${values.strategy}/${capacity}/${values.trail}/${values.subemitters}`;
    this.spawnMs = 0;
    this.burstUploads = 0;
    this.burstBytes = 0;
  }

  override update(delta: Seconds): void {
    const values = this.panel.values;
    const signature = `${values.strategy}/${Math.floor(values.population)}/${values.trail}/${values.subemitters}`;

    if (signature !== this.configuration || this.elapsed >= 6) {
      this.rebuild();
    }

    if (this.cloud === null || this.sparks === null) {
      return;
    }

    const first = this.elapsed === 0;
    const start = performance.now();
    this.cloud.update(Time.seconds(delta));
    this.sparks.update(Time.seconds(delta));
    const duration = performance.now() - start;
    this.stepMs = this.stepMs * 0.9 + duration * 0.1;

    if (first) {
      this.spawnMs = duration;
    }

    if (this.cloud.lastUploadBytes > this.burstBytes) {
      this.burstBytes = this.cloud.lastUploadBytes;
      this.burstUploads = this.cloud.lastUploadCount;
    }

    this.elapsed += delta;
    this.frameMs = this.frameMs * 0.9 + this.app.backend.stats.rawFrameDeltaMs * 0.1;
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    this.root.setScale(viewport.scale);
    const x = viewport.width * 0.5;
    const y = viewport.contentHeight * 0.48;
    this.cloud.setPosition(x, y);
    this.sparks.setPosition(x, y);
    this.heading.setPosition(30, 25).setScale(Math.min(1, viewport.width / 1050));
    this.caption.setPosition(30, 66).setScale(Math.min(1, viewport.width / 1150));
    this.background.clear();
    this.background.fillColor = new Color(12, 21, 37);
    this.background.drawRectangle(22, 104, viewport.width - 44, Math.max(50, viewport.contentHeight - 124));
    this.panel.status(
      `${this.cloud.simulationBackend} | ${this.cloud.aliveCount.toLocaleString()} live | spawn/update ${this.spawnMs.toFixed(2)} ms / ${this.stepMs.toFixed(2)} ms | frame ${this.frameMs.toFixed(1)} ms | peak upload ${this.burstUploads} calls, ${(this.burstBytes / 1024).toFixed(1)} KiB | ${this.cloud.lastDispatchCount} passes | dropped ${this.cloud.droppedEvents}`,
    );
  }

  override destroy(): void {
    this.cloud?.destroy();
    this.sparks?.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { AdvancedParticleStressLab },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new ResponsiveCanvasSizing({ minAspect: 1 }) },
  clearColor: new Color(5, 10, 20),
  extensions: [particlesExtension],
});
await startExample(app, () => app.start(AdvancedParticleStressLab));
