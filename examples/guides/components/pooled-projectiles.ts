import { Application, Color, type ComponentQuery, Scene, type SceneNode, type Seconds, type SystemContext, Time } from '@codexo/exojs';
import { Container } from '@codexo/exojs/rendering';

import { Projectile, ProjectilePool } from './projectile-pool';

// #region guide:projectile-motion
export class ProjectileMotion {
  private projectiles: ComponentQuery<readonly [typeof Projectile]> | null = null;
  private step = Time.seconds(0);

  public constructor(private readonly pool: ProjectilePool) {}

  public onAttach({ scene }: SystemContext): void {
    if (scene === null) {
      throw new Error('ProjectileMotion needs a scene registry.');
    }

    this.projectiles = scene.query(Projectile).enabled();
  }

  public onDetach(): void {
    this.projectiles = null;
  }

  public fixedUpdate(step: Seconds): void {
    this.step = step;
    this.projectiles?.forEach(this.advance);
  }

  private readonly advance = (node: SceneNode, item: Projectile): void => {
    item.previousX = node.x;
    item.previousY = node.y;
    node.x += item.velocityX * this.step;
    node.y += item.velocityY * this.step;
    item.age += this.step;

    if (item.age >= item.lifetime) {
      this.pool.release(item);
    }
  };
}
// #endregion guide:projectile-motion

// #region guide:projectile-scene
export class PooledProjectileScene extends Scene {
  public readonly projectileLayer = new Container();
  public readonly projectiles = this.track(new ProjectilePool(this.projectileLayer, 256));
  private untilWave = 0;
  private angle = 0;

  public override init(): void {
    this.addChild(this.projectileLayer);
    this.projectiles.reserve(256);
    this.systems.add(new ProjectileMotion(this.projectiles));
  }

  public override fixedUpdate(step: Seconds): void {
    this.untilWave -= step;

    if (this.untilWave <= 0) {
      this.untilWave += 0.1;
      this.angle += 0.13;

      // Spawn before the motion system's native query pass.
      for (let index = 0; index < 12; index++) {
        const angle = this.angle + (index * Math.PI) / 6;
        const item = this.projectiles.acquire({
          x: 400,
          y: 300,
          velocityX: Math.cos(angle) * 180,
          velocityY: Math.sin(angle) * 180,
          lifetime: 1.8,
        });

        if (item === null) {
          // Saturation drops this new spawn. `projectiles.overflow` records it.
          continue;
        }

        item.node.setTint(Color.cyan);
      }
    }
  }
}
// #endregion guide:projectile-scene

// #region guide:projectile-bootstrap
export const startPooledProjectileExample = async (): Promise<Application> => {
  const app = new Application({
    scenes: [PooledProjectileScene],
    canvas: { width: 800, height: 600, mount: 'body' },
    fixedTimeStep: 1 / 120,
    clearColor: new Color(16, 24, 36),
  });

  await app.start(PooledProjectileScene);

  return app;
};
// #endregion guide:projectile-bootstrap
