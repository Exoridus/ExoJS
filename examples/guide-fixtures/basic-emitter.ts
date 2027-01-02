// #region guide:basic-emitter
import { Application, Color, Scene } from '@codexo/exojs';
import { type RenderingContext } from '@codexo/exojs/rendering';
import {
  ApplyForce,
  ColorGradient,
  ColorOverLifetime,
  ConeDirection,
  Constant,
  Curve,
  ParticleSystem,
  RateSpawn,
  ScaleOverLifetime,
} from '@codexo/exojs/vfx';

class FountainScene extends Scene {
  private particles!: ParticleSystem;

  override init(): void {
    this.particles = new ParticleSystem({ capacity: 512 });
    this.particles.setPosition(this.app.width / 2, this.app.height * 0.65);
    this.particles.addSpawnModule(
      new RateSpawn({
        rate: new Constant(80),
        lifetime: new Constant(2),
        velocity: new ConeDirection(-Math.PI / 2, Math.PI / 6, 120, 220),
      }),
    );
    this.particles.addUpdateModule(new ApplyForce(0, 180));
    this.particles.addUpdateModule(
      new ScaleOverLifetime(
        new Curve([
          { t: 0, v: 6 },
          { t: 1, v: 0 },
        ]),
      ),
    );
    this.particles.addUpdateModule(
      new ColorOverLifetime(
        new ColorGradient([
          { t: 0, color: new Color(255, 244, 184) },
          { t: 0.45, color: new Color(255, 147, 55) },
          { t: 1, color: new Color(210, 47, 45, 0) },
        ]),
      ),
    );
    this.systems.add(this.particles);
  }

  override draw(context: RenderingContext): void {
    context.render(this.particles);
  }
}

const app = new Application({
  scenes: { FountainScene },
  canvas: { width: 800, height: 450, mount: 'body' },
  clearColor: Color.black,
});

await app.start(FountainScene);
// #endregion guide:basic-emitter
