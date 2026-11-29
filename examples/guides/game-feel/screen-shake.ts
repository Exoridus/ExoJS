import { type Pointer, Scene, Time, Vector, View } from '@codexo/exojs';
import { BurstSpawn, Constant, type ParticleSystem } from '@codexo/exojs/particles';

class ShakeScene extends Scene {
  private view = this.track(new View(400, 300, 800, 600));
  private burstPos = new Vector(0, 0);
  private particles!: ParticleSystem;
  private burst = new BurstSpawn({ schedule: [{ time: 0, count: 160 }], position: new Constant(this.burstPos) });

  private bindTap(): void {
    // #region guide:screen-shake
    const tap = (pointer: Pointer): void => {
      const world = this.view.screenToWorld(pointer.x, pointer.y, this.app.width, this.app.height);

      this.burstPos.set(world.x - this.particles.position.x, world.y - this.particles.position.y);
      this.burst.reset();
      this.view.shake(22, Time.seconds(0.28), { frequency: 26, decay: true });
    };

    this.app.input.onPointerTap.add(tap);
    this.track({ destroy: () => this.app.input.onPointerTap.remove(tap) });
    // #endregion guide:screen-shake
  }
}

export { ShakeScene };
