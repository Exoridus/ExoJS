import { BlurFilter, Container, RenderTexture, type RenderingContext, Sprite, Texture } from '@codexo/exojs/rendering';
import { Color } from '@codexo/exojs';
import { Random, Vector } from '@codexo/exojs/math';
import { AlphaFadeOverLifetime, ApplyForce, Constant, ParticleSystem, RateSpawn } from '@codexo/exojs/vfx';

import { ConsumerScene } from './ConsumerScene.ts';
import { recordFeature, runOptions } from './telemetry.ts';

export class VfxScene extends ConsumerScene {
  private readonly effects = this.track(new Container());
  private readonly target = this.track(new RenderTexture(960, 600));
  private systemsToRender: ParticleSystem[] = [];

  public override init(): void {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const context = canvas.getContext('2d')!;
    const gradient = context.createRadialGradient(12, 12, 0, 12, 12, 12);
    gradient.addColorStop(0, '#ffffff');
    gradient.addColorStop(0.3, '#90e9c2');
    gradient.addColorStop(1, '#00000000');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 24, 24);
    const texture = this.track(new Texture(canvas));

    for (let index = 0; index < 3; index++) {
      const particles = new ParticleSystem(texture, { capacity: runOptions.population });
      const random = new Random(420 + index);
      const scratch = new Vector();
      const velocity = {
        sample: (out = scratch): Vector => {
          const angle = -Math.PI / 2 + random.next(-Math.PI / 4, Math.PI / 4);
          const speed = random.next(100, 230);

          return out.set(Math.cos(angle) * speed, Math.sin(angle) * speed);
        },
      };
      particles.setPosition(220 + index * 260, 500);
      particles.addSpawnModule(
        new RateSpawn({
          rate: new Constant(runOptions.population / 4),
          lifetime: { sample: () => random.next(2, 3) },
          velocity,
          scale: new Constant(new Vector(0.4, 0.4)),
        }),
      );
      particles.addUpdateModule(new ApplyForce(0, 65));
      particles.addUpdateModule(new AlphaFadeOverLifetime());
      this.systems.add(particles);
      this.systemsToRender.push(particles);
      this.effects.addChild(particles);
    }

    const blur = this.track(new BlurFilter({ strength: 1.25, quality: 5 }));
    const output = new Sprite(this.target);
    output.filters = [blur];
    this.root.addChild(output);
    this.title('PARTICLES / POST PROCESS', 'Native VFX simulation, a live render texture and a separable blur.');
  }

  protected override step(): void {
    if (this.elapsed > 0.1 && this.elapsed < 0.12) {
      recordFeature('Particle simulation backend', 'pass', this.systemsToRender.map(system => system.simulationBackend).join(', '));
    }

    for (let index = 0; index < this.systemsToRender.length; index++) {
      this.systemsToRender[index]!.setPosition(220 + index * 260 + Math.sin(this.elapsed + index) * 35, 510);
    }
  }

  protected override paint(context: RenderingContext): void {
    context.renderTo(this.effects, { target: this.target, clear: Color.transparentBlack });
    super.paint(context);
  }
}
