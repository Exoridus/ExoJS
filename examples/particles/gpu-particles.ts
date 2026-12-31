import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { Vector } from '@codexo/exojs/math';
import { RenderBackendType, type RenderingContext } from '@codexo/exojs/rendering';
import {
  AlphaFadeOverLifetime,
  ApplyForce,
  ConeDirection,
  Constant,
  ParticleSystem,
  UniformDistribution,
  RateSpawn,
} from '@codexo/exojs/vfx';
import { assets } from '@codexo/exojs-assets';
import { type DemoPanel, demoPanel, slider, type SliderSpec } from '@examples/runtime';

// Illustrative loads for the two GPU backends; measure on target hardware.
const budgets = {
  webgpu: { capacity: 320_000, rate: 75_000 },
  webgl2: { capacity: 20_000, rate: 3_000 },
};

class GpuParticlesScene extends Scene {
  private system!: ParticleSystem;
  private panel!: DemoPanel<{ rate: SliderSpec }>;
  private capacity = 0;
  private spawnRate!: Constant<number>;
  private frameIntervalMs = 0;

  override init(): void {
    const app = this.app;
    // Backend fallback is resolved before scene activation.
    const isWebGpu = app.backend.backendType === RenderBackendType.WebGpu;
    const { capacity, rate } = isWebGpu ? budgets.webgpu : budgets.webgl2;

    this.capacity = capacity;
    this.spawnRate = new Constant(rate);
    this.system = new ParticleSystem(this.loader.get(assets.textures.particleLight), { capacity });
    this.systems.add(this.system);
    this.system.addSpawnModule(
      new RateSpawn({
        rate: this.spawnRate,
        lifetime: new UniformDistribution(2.6, 3.8),
        velocity: new ConeDirection(-Math.PI / 2, Math.PI / 4, 120, 340),
        scale: new Constant(new Vector(0.22, 0.22)),
      }),
    );
    this.system.addUpdateModule(new ApplyForce(0, 320));
    this.system.addUpdateModule(new AlphaFadeOverLifetime());

    this.panel = demoPanel({
      scene: this,
      controls: {
        rate: slider('Spawn / second', {
          min: 0,
          max: rate,
          value: rate,
          step: isWebGpu ? 5000 : 250,
          format: value => value.toLocaleString(),
        }),
      },
      onChange: (_key, value) => {
        this.spawnRate.value = value;
      },
    });
  }

  override update(): void {
    const { scale, contentHeight } = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    this.system.setPosition(this.app.width / 2, contentHeight * scale - 28);
    const backend = { cpu: 'CPU', webgl2: 'WebGL2 transform feedback', webgpu: 'WebGPU compute' }[this.system.simulationBackend];
    // The `update` delta is clamped for simulation stability and would hide a
    // slow frame; the raw frame-to-frame delta is what the display actually got.
    const { rawFrameDeltaMs } = this.app.backend.stats;

    this.frameIntervalMs = this.frameIntervalMs * 0.9 + rawFrameDeltaMs * 0.1;
    this.panel.status(
      `${this.system.aliveCount.toLocaleString()} live / ${this.capacity.toLocaleString()} cap, ${this.frameIntervalMs.toFixed(1)} ms between frames, ${backend}`,
    );
  }

  override draw(context: RenderingContext): void {
    context.render(this.system);
  }

  override destroy(): void {
    this.panel.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { GpuParticlesScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(GpuParticlesScene);
