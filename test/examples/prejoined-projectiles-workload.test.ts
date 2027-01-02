import { type Application, Scene, Signal, Time } from '@codexo/exojs';

import { SceneScope } from '#core/scene/SceneScope';

import { Projectile, ProjectileMotion, ProjectilePool } from '../../examples/guide-fixtures/pooled-projectiles';

// The browser entry starts a renderer. These tests drive the real scene through SceneScope.
vi.mock(import('@codexo/exojs'), async original => ({
  ...(await original()),
  Application: class {
    public async start(): Promise<void> {}
  } as unknown as typeof Application,
}));

const step = Time.seconds(1 / 120);

describe('native projectile pool workload counters', () => {
  it.each([500, 1000, 2500, 5000])('reuses %i native Sprite/Projectile pairs after warmup', async population => {
    const scene = new Scene();
    const app = {
      loader: { _releaseScope: vi.fn() },
      interaction: { attachRoot: vi.fn(), detachRoot: vi.fn(), attachUIRoot: vi.fn(), detachUIRoot: vi.fn() },
      onError: new Signal<[Error]>(),
    } as unknown as Application;
    const scope = new SceneScope<void>(app, scene);
    await scope.prepare(undefined);
    scope.activate();
    const pool = scene.track(new ProjectilePool(scene.root, population));
    pool.reserve(population);
    const query = scene.query(Projectile).enabled();
    const identities = new Set<Projectile>();
    const spawn = { x: 0, y: 0, velocityX: 120, velocityY: 60, lifetime: step * 3.5 };
    let visits = 0;
    let cleanups = 0;

    const cleanup = (): void => {
      cleanups++;
    };

    const countVisit = (): void => {
      visits++;
    };

    scene.systems.add({ fixedUpdate: () => query.forEach(countVisit) });
    scene.systems.add(new ProjectileMotion(pool));

    const burst = (remember: boolean): void => {
      for (let index = 0; index < population; index++) {
        const item = pool.acquire(spawn)!;

        if (remember) {
          identities.add(item);
        } else {
          expect(identities.has(item)).toBe(true);
          item.pendingCleanup = cleanup;
        }
      }

      expect(pool.inUse).toBe(population);
      expect(query.size).toBe(population);
      expect(pool.acquire(spawn)).toBeNull();
      scope._beginFrame();

      try {
        for (let index = 0; index < 4; index++) {
          scope.fixedUpdate(step);
        }
      } finally {
        scope._endFrame();
      }

      expect(pool.inUse).toBe(0);
      expect(query.size).toBe(0);
      expect(pool.reserved).toBe(population);
      expect(scene.root.children).toHaveLength(population);
    };

    try {
      burst(true);
      expect(identities.size).toBe(population);
      const createdAfterWarmup = pool.created;
      visits = 0;
      const overflowsAfterWarmup = pool.overflow;

      for (let repetition = 0; repetition < 3; repetition++) {
        burst(false);
      }

      expect(pool.created - createdAfterWarmup).toBe(0);
      expect(visits).toBe(population * 12);
      expect(cleanups).toBe(population * 3);
      expect(pool.overflow - overflowsAfterWarmup).toBe(3);

      if (process.env.EXO_POOL_COUNTERS === '1') {
        process.stdout.write(
          `${JSON.stringify({
            population,
            measuredBursts: 3,
            acquisitions: population * 3,
            nativeQueryVisits: visits,
            checkoutCleanups: cleanups,
            newSpriteComponentPairsAfterWarmup: pool.created - createdAfterWarmup,
            rejectedSpawns: pool.overflow - overflowsAfterWarmup,
          })}\n`,
        );
      }
    } finally {
      await scope.destroy();
    }

    expect(pool.reserved).toBe(0);
    expect(pool.inUse).toBe(0);
    expect([...identities].every(item => item.destroyed)).toBe(true);
  });
});
