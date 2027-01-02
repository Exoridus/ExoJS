import { type Application, Scene, Signal, Time } from '@codexo/exojs';
import { Container, Sprite, Texture } from '@codexo/exojs/rendering';

import { SceneScope } from '#core/scene/SceneScope';

import { PooledProjectileScene, Projectile, ProjectilePool, type ProjectileSpawn } from '../../examples/guide-fixtures/pooled-projectiles';

// The browser entry starts a renderer. These tests drive the real scene through SceneScope.
vi.mock(import('@codexo/exojs'), async original => ({
  ...(await original()),
  Application: class {
    public async start(): Promise<void> {}
  } as unknown as typeof Application,
}));

const step = Time.seconds(1 / 120);
const spawn: ProjectileSpawn = { x: 10, y: 20, velocityX: 120, velocityY: -60, lifetime: 2 };
const scopes: Array<SceneScope<void>> = [];
const parents: Container[] = [];
const pools: ProjectilePool[] = [];

const createPool = (capacity = 2, parent = new Container()): ProjectilePool => {
  const pool = new ProjectilePool(parent, capacity);
  parents.push(parent);
  pools.push(pool);

  return pool;
};

const activate = async (scene = new Scene()): Promise<SceneScope<void>> => {
  const app = {
    loader: { _releaseScope: vi.fn() },
    interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
    onError: new Signal<[Error]>(),
  } as unknown as Application;
  const scope = new SceneScope<void>(app, scene);
  scopes.push(scope);
  await scope.prepare(undefined);
  scope.activate();

  return scope;
};

afterEach(async () => {
  vi.restoreAllMocks();

  for (const pool of pools.splice(0)) {
    pool.destroy();
  }

  for (const scope of scopes.splice(0)) {
    await scope.destroy();
  }

  for (const parent of parents.splice(0)) {
    parent.destroy();
  }
});

describe('native prejoined projectile recipe', () => {
  it('reserves a bounded total of native sprites with cold attached components', () => {
    const parent = new Container();
    const pool = createPool(3, parent);
    pool.reserve(2);
    pool.reserve(1);

    expect(pool.reserved).toBe(2);
    expect(pool.created).toBe(2);
    expect(pool.inUse).toBe(0);
    expect(parent.children).toHaveLength(2);

    for (const node of parent.children) {
      expect(node).toBeInstanceOf(Sprite);
      expect(node.visible).toBe(false);
      expect(node.getComponent(Projectile)?.enabled).toBe(false);
    }

    expect(() => pool.reserve(4)).toThrow(/capacity/);
    expect(() => pool.reserve(1.5)).toThrow(/integer/);
    expect(() => createPool(Infinity)).toThrow(/capacity/);
    expect(() => createPool(0)).toThrow(/capacity/);
  });

  it('resets every lifetime while hidden and disabled before publishing the checkout', () => {
    const pool = createPool(1);
    pool.reserve(1);
    const first = pool.acquire(spawn)!;
    const node = first.node;
    first.age = 99;
    first.previousX = -30;
    first.hitIds.add(7);
    node.rotation = 75;
    node.tint.a = 0.2;
    pool.release(first);
    const reset = first.reset.bind(first);
    vi.spyOn(first, 'reset').mockImplementation(data => {
      expect(first.enabled).toBe(false);
      expect(node.visible).toBe(false);
      expect(pool.inUse).toBe(0);
      reset(data);
    });
    const second = pool.acquire({ ...spawn, x: 50, lifetime: 3 })!;

    expect(second).toBe(first);
    expect(second.enabled).toBe(true);
    expect(node.visible).toBe(true);
    expect(node.x).toBe(50);
    expect(second.previousX).toBe(50);
    expect(second.previousY).toBe(spawn.y);
    expect(second.age).toBe(0);
    expect(second.hitIds.size).toBe(0);
    expect(second.lifetime).toBe(3);
    expect(node.rotation).toBe(0);
    expect(node.tint.a).toBe(1);
  });

  it('drops saturated acquisitions without creating or replacing live slots', () => {
    const pool = createPool(2);
    pool.reserve(2);
    const a = pool.acquire(spawn)!;
    const b = pool.acquire(spawn)!;
    expect(pool.acquire(spawn)).toBeNull();
    expect(pool.acquire(spawn)).toBeNull();
    expect(pool.overflow).toBe(2);
    expect(pool.created).toBe(2);
    expect(pool.inUse).toBe(2);
    expect(a.destroyed || b.destroyed).toBe(false);
  });

  it('tracks checkouts independently of enabled, with idempotent own and rejected foreign release', () => {
    const pool = createPool(1);
    pool.reserve(1);
    const item = pool.acquire(spawn)!;
    const cleanup = vi.fn();
    item.pendingCleanup = cleanup;
    item.enabled = false;
    expect(pool.inUse).toBe(1);
    pool.release(item);
    pool.release(item);
    expect(pool.inUse).toBe(0);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(pool.acquire(spawn)).toBe(item);
    const foreign = new Projectile();
    expect(() => pool.release(foreign)).toThrow(/another pool/);
    foreign.destroy();
  });

  it('retires failed resets and only replenishes at an explicit reserve', () => {
    const pool = createPool(1);
    pool.reserve(1);
    const item = pool.acquire(spawn)!;
    const node = item.node;
    pool.release(item);
    const failure = new Error('invalid game reset');
    vi.spyOn(item, 'reset').mockImplementation(() => {
      throw failure;
    });
    expect(() => pool.acquire(spawn)).toThrow(failure);
    expect(item.destroyed).toBe(true);
    expect(node.destroyed).toBe(true);
    expect(pool.reserved).toBe(0);
    expect(pool.inUse).toBe(0);
    expect(pool.acquire(spawn)).toBeNull();
    expect(pool.created).toBe(1);
    pool.reserve(1);
    expect(pool.created).toBe(2);
    expect(pool.acquire(spawn)).not.toBe(item);
  });

  it('runs checkout cleanup after hiding/disabling and retires a throwing cleanup', () => {
    const pool = createPool(1);
    pool.reserve(1);
    const item = pool.acquire(spawn)!;
    const node = item.node;
    const failure = new Error('cleanup failed');

    item.pendingCleanup = () => {
      expect(item.enabled).toBe(false);
      expect(node.visible).toBe(false);
      expect(pool.inUse).toBe(0);

      throw failure;
    };

    expect(() => pool.release(item)).toThrow(failure);
    expect(node.destroyed).toBe(true);
    expect(pool.reserved).toBe(0);
    expect(() => pool.destroy()).not.toThrow();
  });

  it.each(['acquire', 'reserve', 'release'] as const)('rejects reentrant %s from reset without reusing a partial slot', operation => {
    const pool = createPool(1);
    pool.reserve(1);
    const item = pool.acquire(spawn)!;
    pool.release(item);
    vi.spyOn(item, 'reset').mockImplementation(() => {
      if (operation === 'acquire') {
        pool.acquire(spawn);
      } else if (operation === 'reserve') {
        pool.reserve(1);
      } else {
        pool.release(item);
      }
    });
    expect(() => pool.acquire(spawn)).toThrow(/reentrant/);
    expect(item.destroyed).toBe(true);
    expect(pool.inUse).toBe(0);
    expect(pool.reserved).toBe(0);
  });

  it('rejects reentrant release cleanup, then completes teardown of every other slot', () => {
    const pool = createPool(2);
    pool.reserve(2);
    const a = pool.acquire(spawn)!;
    const b = pool.acquire(spawn)!;
    const aNode = a.node;
    const bNode = b.node;

    a.pendingCleanup = () => {
      pool.acquire(spawn);
    };

    const bCleanup = vi.fn();
    b.pendingCleanup = bCleanup;
    expect(() => pool.destroy()).toThrow(/reentrant/);
    expect(aNode.destroyed && bNode.destroyed).toBe(true);
    expect(bCleanup).toHaveBeenCalledTimes(1);
    expect(pool.reserved).toBe(0);
    expect(pool.inUse).toBe(0);
    expect(() => pool.destroy()).not.toThrow();
  });

  it('retires externally destroyed nodes, including disabled checkouts and free slots', () => {
    const parent = new Container();
    const pool = createPool(2, parent);
    pool.reserve(2);
    const item = pool.acquire(spawn)!;
    const cleanup = vi.fn();
    item.pendingCleanup = cleanup;
    item.enabled = false;
    item.node.destroy();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(pool.inUse).toBe(0);
    expect(pool.reserved).toBe(1);
    parent.children[0]!.destroy();
    expect(pool.reserved).toBe(0);
    expect(pool.acquire(spawn)).toBeNull();
    expect(() => pool.release(item)).not.toThrow();
  });

  it('stays ended if reset destroys its pool, and borrows parent and texture', () => {
    const parent = new Container();
    const pool = createPool(1, parent);
    pool.reserve(1);
    const item = pool.acquire(spawn)!;
    pool.release(item);
    vi.spyOn(item, 'reset').mockImplementation(() => pool.destroy());
    expect(pool.acquire(spawn)).toBeNull();
    expect(item.destroyed).toBe(true);
    expect(parent.destroyed).toBe(false);
    expect(Texture.white.destroyed).toBe(false);
    expect(pool.acquire(spawn)).toBeNull();
    expect(() => pool.reserve(1)).not.toThrow();
    expect(pool.created).toBe(1);
  });

  it('retire nodes removed by activation instead of leaking an unavailable checkout', async () => {
    const scope = await activate();
    const pool = createPool(1, scope.scene.root);
    pool.reserve(1);
    const item = pool.acquire(spawn)!;
    const node = item.node;
    pool.release(item);
    Object.assign(item, { onEnable: () => scope.scene.removeChild(node) });
    expect(pool.acquire(spawn)).toBeNull();
    expect(pool.inUse).toBe(0);
    expect(pool.reserved).toBe(0);
    expect(node.destroyed).toBe(true);
  });

  it('finishes release if checkout cleanup destroys its parent', () => {
    const parent = new Container();
    const pool = createPool(2, parent);
    pool.reserve(2);
    const item = pool.acquire(spawn)!;
    item.pendingCleanup = () => parent.destroy();
    expect(() => pool.release(item)).not.toThrow();
    expect(pool.reserved).toBe(0);
    expect(pool.inUse).toBe(0);
    expect(pool.acquire(spawn)).toBeNull();
  });

  it('rejects a JavaScript async reset and retires its slot', async () => {
    const pool = createPool(1);
    pool.reserve(1);
    const item = pool.acquire(spawn)!;
    pool.release(item);
    Object.assign(item, { reset: () => Promise.reject(new Error('late reset failure')) });
    expect(() => pool.acquire(spawn)).toThrow(/synchronous/);
    await Promise.resolve();
    expect(item.destroyed).toBe(true);
    expect(pool.reserved).toBe(0);
  });

  it('invalidates old callbacks on release and reuse without allocating a lease', async () => {
    const pool = createPool(1);
    pool.reserve(1);
    const item = pool.acquire(spawn)!;
    const generation = item.generation;
    const late = Promise.resolve().then(() => {
      if (item.generation === generation && !item.destroyed) {
        item.age = 100;
      }
    });
    pool.release(item);
    const again = pool.acquire(spawn)!;
    await late;
    expect(again).toBe(item);
    expect(again.generation).toBeGreaterThan(generation);
    expect(again.age).toBe(0);
  });

  it('keeps prepublished enabled members available through several fixed steps in one frame', async () => {
    const scope = await activate();
    const pool = createPool(2, scope.scene.root);
    pool.reserve(1);
    const query = scope.scene.query(Projectile).enabled();
    const active = scope.scene.query(Projectile).active();
    const visits: number[] = [];
    scope.scene.systems.add({
      fixedUpdate: () => {
        if (visits.length === 0) {
          pool.acquire(spawn);
        }

        let count = 0;
        query.forEach((_node, item) => {
          item.age += step;
          count++;
        });
        visits.push(count);
      },
    });

    scope._beginFrame();

    try {
      for (let index = 0; index < 3; index++) {
        scope.fixedUpdate(step);
      }

      expect(visits).toEqual([1, 1, 1]);
      expect(active.size).toBe(0);
      // This deliberate contrast does not call reserve during simulation.
      const lateNode = new Sprite(Texture.white);
      lateNode.addComponent(new Projectile());
      scope.scene.addChild(lateNode);
      expect(scope.scene.query(Projectile).size).toBe(1);
    } finally {
      scope._endFrame();
    }

    expect(active.size).toBe(2);
    expect(scope.scene.query(Projectile).size).toBe(2);
  });

  it('releases/reacquires within a native pass without treating reuse as a new structural join', async () => {
    const scope = await activate();
    const pool = createPool(2, scope.scene.root);
    pool.reserve(2);
    const a = pool.acquire(spawn)!;
    const b = pool.acquire(spawn)!;
    const visited: Projectile[] = [];
    scope.scene
      .query(Projectile)
      .enabled()
      .forEach((_node, item) => {
        visited.push(item);
        pool.release(item);
        expect(pool.acquire(spawn)).toBe(item);
      });
    expect(visited).toHaveLength(2);
    expect(new Set(visited)).toEqual(new Set([a, b]));
    expect(pool.inUse).toBe(2);
  });

  it('uses scene ownership to destroy every reserved node and cancel checked-out work', async () => {
    const scope = await activate();
    const pool = scope.scene.track(createPool(3, scope.scene.root));
    pool.reserve(3);
    const item = pool.acquire(spawn)!;
    const node = item.node;
    const cleanup = vi.fn();
    item.pendingCleanup = cleanup;
    await scope.destroy();
    expect(pool.reserved).toBe(0);
    expect(pool.inUse).toBe(0);
    expect(node.destroyed).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(pool.acquire(spawn)).toBeNull();
  });

  it('runs the complete scene with freshly enabled projectiles in the current fixed pass', async () => {
    const centerX = 800 / 2;
    const centerY = 450 / 2;
    const scene = new PooledProjectileScene();
    const scope = await activate(scene);
    expect(scene.projectiles.reserved).toBe(256);
    scope._beginFrame();

    try {
      scope.fixedUpdate(step);
      expect(scene.projectiles.inUse).toBe(12);
      scene
        .query(Projectile)
        .enabled()
        .forEach((node, item) => {
          expect(item.age).toBe(step);
          expect(item.previousX).toBe(centerX);
          expect(item.previousY).toBe(centerY);
          expect(node.x).toBeCloseTo(centerX + item.velocityX * step, 10);
          expect(node.y).toBeCloseTo(centerY + item.velocityY * step, 10);
        });
      expect(scene.query(Projectile).active().size).toBe(0);
      scope.fixedUpdate(step);
      expect(scene.projectiles.inUse).toBe(12);
    } finally {
      scope._endFrame();
    }

    expect(scene.query(Projectile).active().size).toBe(12);
  });
});
