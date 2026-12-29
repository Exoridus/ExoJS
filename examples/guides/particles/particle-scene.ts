import { Scene, type Seconds } from '@codexo/exojs';
import { type RenderingContext } from '@codexo/exojs/rendering';
import { type ParticleSystem } from '@codexo/exojs/vfx';

// #region guide:particle-scene
class ParticleScene extends Scene {
  private system!: ParticleSystem;

  override update(delta: Seconds): void {
    this.system.update(delta);
  }

  override draw(context: RenderingContext): void {
    context.render(this.system);
  }
}
// #endregion guide:particle-scene

export { ParticleScene };
