import {
  Application,
  Color,
  Component,
  type ComponentQuery,
  Scene,
  type SceneNode,
  type Seconds,
  type Synchronous,
  type SystemContext,
  Time,
} from '@codexo/exojs';
import { Container, Sprite, Texture } from '@codexo/exojs/rendering';

export interface ProjectileSpawn {
  readonly x: number;
  readonly y: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly lifetime: number;
}

const synchronous = (result: unknown): void => {
  if (result !== null && typeof result === 'object' && typeof (result as PromiseLike<unknown>).then === 'function') {
    void Promise.resolve(result).catch(() => {
      // The synchronous contract error below already reports this rejected hook.
    });

    throw new Error('ProjectilePool reset and cleanup must be synchronous.');
  }
};

// #region guide:pooled-projectile
export class Projectile extends Component<Sprite> {
  public generation = 0;
  public previousX = 0;
  public previousY = 0;
  public velocityX = 0;
  public velocityY = 0;
  public age = 0;
  public lifetime = 0;
  public readonly hitIds = new Set<number>();
  public pendingCleanup: (() => Synchronous) | null = null;

  public constructor(private retired: ((item: Projectile) => void) | null = null) {
    super();
  }

  /** Game-specific reset; the pool calls it while the sprite is hidden and disabled. */
  public reset(spawn: ProjectileSpawn): Synchronous {
    if (
      !Number.isFinite(spawn.x) ||
      !Number.isFinite(spawn.y) ||
      !Number.isFinite(spawn.velocityX) ||
      !Number.isFinite(spawn.velocityY) ||
      !Number.isFinite(spawn.lifetime) ||
      spawn.lifetime <= 0
    ) {
      throw new Error('Projectile spawn needs finite coordinates, velocity and a positive lifetime.');
    }

    this.node.position.set(spawn.x, spawn.y);
    this.previousX = spawn.x;
    this.previousY = spawn.y;
    this.velocityX = spawn.velocityX;
    this.velocityY = spawn.velocityY;
    this.age = 0;
    this.lifetime = spawn.lifetime;
    this.hitIds.clear();
    this.node.rotation = 0;
    this.node.setTint(Color.white);
    this.node.scale.set(1, 1);
  }

  /** Cancel only work owned by this checkout; forget it before calling user code. */
  public cancelOwnedWork(): void {
    const cleanup = this.pendingCleanup;
    this.pendingCleanup = null;
    synchronous(cleanup?.());
  }

  protected override onDestroy(): void {
    this.generation++;
    const retired = this.retired;
    this.retired = null;
    let failure: unknown;
    let failed = false;

    try {
      retired?.(this);
    } catch (error) {
      failed = true;
      failure = error;
    }

    try {
      this.cancelOwnedWork();
    } catch (error) {
      if (!failed) {
        throw error;
      }
    }

    if (failed) {
      throw failure;
    }
  }
}
// #endregion guide:pooled-projectile

interface ProjectileSlot {
  readonly item: Projectile;
  readonly node: Sprite;
  checkedOut: boolean;
}

/** Application-local ownership recipe. Simulation stays in the scene's native query. */
export class ProjectilePool {
  private parent: Container | null;
  private texture: Texture | null;
  private readonly slots = new Map<Projectile, ProjectileSlot>();
  private readonly owned = new WeakSet<Projectile>();
  private readonly free: ProjectileSlot[] = [];
  private busy = false;
  private ended = false;
  private count = 0;
  private dropped = 0;
  private constructed = 0;

  public constructor(
    parent: Container,
    public readonly capacity: number,
    texture = Texture.white,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity <= 0) {
      throw new Error('ProjectilePool capacity must be a positive safe integer.');
    }

    if (parent.destroyed || texture.destroyed) {
      throw new Error('ProjectilePool needs a live parent and texture.');
    }

    this.parent = parent;
    this.texture = texture;
  }

  public get reserved(): number {
    return this.slots.size;
  }

  public get inUse(): number {
    return this.count;
  }

  public get overflow(): number {
    return this.dropped;
  }

  /** Cumulative created Sprite/Projectile pairs; this is not a JavaScript heap measurement. */
  public get created(): number {
    return this.constructed;
  }

  /** Desired total, called only during setup or a quiescent interval before the next frame. */
  public reserve(count: number): void {
    this.assertIdle();

    if (!this.available()) {
      return;
    }

    if (!Number.isSafeInteger(count) || count < 0 || count > this.capacity) {
      throw new Error('ProjectilePool reserve must be an integer from zero through capacity.');
    }

    this.busy = true;

    try {
      while (this.slots.size < count && !this.ended) {
        const node = new Sprite(this.texture!);
        const item = new Projectile(this.retireDestroyed);
        const slot: ProjectileSlot = { item, node, checkedOut: false };
        this.constructed++;
        this.owned.add(item);
        this.slots.set(item, slot);

        try {
          item.enabled = false;
          node.visible = false;
          node.anchor.set(0.5, 0.5);
          node.addComponent(item);
          this.parent!.addChild(node);

          if (this.ended || !this.intact(slot)) {
            throw new Error('ProjectilePool reservation ended during attachment.');
          }

          this.free.push(slot);
        } catch (error) {
          this.discardAfterFailure(slot);

          throw error;
        }
      }
    } finally {
      this.busy = false;
    }
  }

  // #region guide:pool-acquire-release
  public acquire(spawn: ProjectileSpawn): Projectile | null {
    this.assertIdle();

    if (!this.available()) {
      return null;
    }

    const slot = this.free.pop();

    if (slot === undefined) {
      this.dropped++;

      return null;
    }

    this.busy = true;

    try {
      if (!this.intact(slot)) {
        this.discard(slot);
        this.dropped++;

        return null;
      }

      const { item, node } = slot;
      node.visible = false;
      item.enabled = false;
      item.generation++;
      synchronous(item.reset(spawn));

      if (this.ended || !this.intact(slot)) {
        this.discard(slot);

        return null;
      }

      slot.checkedOut = true;
      this.count++;
      item.enabled = true;

      if (this.ended || !this.intact(slot)) {
        this.discard(slot);

        return null;
      }

      node.visible = true;

      return item;
    } catch (error) {
      this.discardAfterFailure(slot);

      throw error;
    } finally {
      this.busy = false;
    }
  }

  public release(item: Projectile): void {
    this.assertIdle();

    if (!this.owned.has(item)) {
      throw new Error('Cannot release a projectile owned by another pool.');
    }

    const slot = this.slots.get(item);

    if (slot === undefined || !slot.checkedOut) {
      return;
    }

    this.busy = true;

    try {
      slot.checkedOut = false;
      this.count--;
      item.generation++;
      slot.node.visible = false;
      item.enabled = false;
      item.cancelOwnedWork();

      if (this.ended || !this.intact(slot)) {
        this.discard(slot);
      } else {
        slot.node.visible = false;
        item.enabled = false;

        if (this.intact(slot)) {
          this.free.push(slot);
        } else {
          this.discard(slot);
        }
      }
    } catch (error) {
      this.discardAfterFailure(slot);

      throw error;
    } finally {
      this.busy = false;
    }
  }
  // #endregion guide:pool-acquire-release

  /** Owns the created nodes, never the borrowed parent or shared texture. Safe during reset/cleanup. */
  public destroy(): void {
    if (this.ended) {
      return;
    }

    this.ended = true;
    this.free.length = 0;
    const wasBusy = this.busy;
    this.busy = true;
    let failure: unknown;
    let failed = false;

    try {
      for (const slot of this.slots.values()) {
        try {
          this.discard(slot);
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }
    } finally {
      this.slots.clear();
      this.free.length = 0;
      this.count = 0;
      this.parent = null;
      this.texture = null;
      this.busy = wasBusy;
    }

    if (failed) {
      throw failure;
    }
  }

  private readonly retireDestroyed = (item: Projectile): void => {
    const slot = this.slots.get(item);

    if (slot !== undefined) {
      this.discard(slot);
    }
  };

  private assertIdle(): void {
    if (this.busy) {
      throw new Error('ProjectilePool does not allow reentrant reserve, acquire or release.');
    }
  }

  private available(): boolean {
    if (this.ended) {
      return false;
    }

    if (this.parent!.destroyed || this.texture!.destroyed) {
      this.destroy();

      return false;
    }

    return true;
  }

  private intact(slot: ProjectileSlot): boolean {
    return (
      this.slots.get(slot.item) === slot &&
      !slot.item.destroyed &&
      !slot.node.destroyed &&
      slot.item.attached &&
      slot.item.node === slot.node &&
      slot.node.parent === this.parent
    );
  }

  /** Retire before calling hooks, so external destruction and reentry cannot return the slot twice. */
  private discard(slot: ProjectileSlot): void {
    if (this.slots.get(slot.item) !== slot) {
      return;
    }

    this.slots.delete(slot.item);
    const freeIndex = this.free.indexOf(slot);

    if (freeIndex !== -1) {
      this.free.splice(freeIndex, 1);
    }

    const wasCheckedOut = slot.checkedOut;
    slot.checkedOut = false;

    if (wasCheckedOut) {
      this.count--;
    }

    slot.item.generation++;
    const wasBusy = this.busy;
    this.busy = true;
    let failure: unknown;
    let failed = false;

    const attempt = (action: () => void): void => {
      try {
        action();
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    };

    try {
      attempt(() => {
        slot.node.visible = false;
        slot.item.enabled = false;
      });

      if (wasCheckedOut) {
        attempt(() => slot.item.cancelOwnedWork());
      }

      attempt(() => {
        if (!slot.node.destroyed) {
          slot.node.destroy();
        }
      });
      attempt(() => {
        if (!slot.item.destroyed) {
          slot.item.destroy();
        }
      });
    } finally {
      this.busy = wasBusy;
    }

    if (failed) {
      throw failure;
    }
  }

  private discardAfterFailure(slot: ProjectileSlot): void {
    try {
      this.discard(slot);
    } catch {
      // Preserve the reset/release failure; discard has still attempted every owned teardown.
    }
  }
}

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
          y: 225,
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
const app = new Application({
  scenes: [PooledProjectileScene],
  canvas: { width: 800, height: 450, mount: 'body' },
  fixedTimeStep: 1 / 120,
  clearColor: new Color(16, 24, 36),
});

await app.start(PooledProjectileScene);

// #endregion guide:projectile-bootstrap
