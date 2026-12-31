import { Session } from 'node:inspector';

import { Rectangle } from '@codexo/exojs/math';
import { Texture } from '@codexo/exojs/rendering';

import { Skeleton, SkeletonData, type SkeletonDefinition } from '../../../src/skeleton/index';

/**
 * Steady-state allocation gate for skeleton animation: controller sampling and
 * blending, pose finalization, a FABRIK chain, CPU skinning and mesh shapes, measured with
 * V8's allocation sampling profiler (short-lived garbage never shows up in a
 * `heapUsed` delta).
 * Runs via `pnpm test:alloc`, outside unit coverage instrumentation.
 *
 * Slots are left out on purpose: placing a slot's sprite goes through the
 * engine's node setters, whose own cost belongs to the scene graph, not here.
 * The budget per instance and frame admits the few boxed numbers a
 * non-inlined sampler call costs; one object per bone per frame would exceed
 * it several times.
 */

const BUDGET_PER_INSTANCE = 400;
const INSTANCES = 20;
const FRAMES = 300;

if (/\bcov_[0-9a-z]+\b/u.test(String(Skeleton.prototype.updatePose))) {
  throw new Error('Skeleton allocation requires uninstrumented source. Run it via `pnpm test:alloc`, without coverage.');
}

const sumSelfSize = (node: import('node:inspector').HeapProfiler.SamplingHeapProfileNode): number =>
  node.selfSize + node.children.reduce((total, child) => total + sumSelfSize(child), 0);

const sampleBytes = async (body: () => void): Promise<number> => {
  const session = new Session();

  session.connect();

  const post = <T>(method: string, params?: Record<string, unknown>): Promise<T> =>
    new Promise((resolve, reject) => {
      session.post(method, params, (error: Error | null, result?: unknown) => {
        if (error) {
          reject(error);
        } else {
          resolve(result as T);
        }
      });
    });

  await post('HeapProfiler.enable');
  await post('HeapProfiler.startSampling', {
    samplingInterval: 256,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  body();

  const { profile } = await post<{ profile: import('node:inspector').HeapProfiler.SamplingHeapProfile }>('HeapProfiler.stopSampling');

  session.disconnect();

  return sumSelfSize(profile.head);
};

const rig = (bones: number, options: { chain?: boolean; mesh?: boolean; shapes?: boolean } = {}): SkeletonDefinition => {
  const definition = {
    bones: [{ name: 'root' }, { name: 'goal', parent: 'root', x: bones * 20, y: 40 }] as Array<Record<string, unknown>>,
    slots: [] as Array<Record<string, unknown>>,
    skins: { default: {} as Record<string, unknown> },
    constraints: [] as Array<Record<string, unknown>>,
    animations: {} as Record<string, unknown>,
  };
  const tracks: Record<string, unknown[]> = {};

  for (let i = 0; i < bones; i++) {
    definition.bones.push({ name: `b${i}`, parent: i === 0 ? 'root' : `b${i - 1}`, x: i === 0 ? 0 : 20, length: 20 });
    tracks[`b${i}/rotation`] = [
      [0, -10],
      [0.5, 10, 'sineInOut'],
      [1, -10],
    ];
  }

  if (options.mesh) {
    const vertices: number[] = [];
    const uvs: number[] = [];
    const weights: unknown[] = [];
    const triangles: number[] = [];
    const columns = bones * 4;

    for (let column = 0; column <= columns; column++) {
      const bone = Math.min(bones - 1, Math.floor((column / columns) * bones));

      for (const v of [0, 1]) {
        vertices.push((column / columns) * bones * 20, v * 20 - 10);
        uvs.push(column / columns, v);
        weights.push(
          bone + 1 < bones
            ? [
                [`b${bone}`, 0.5],
                [`b${bone + 1}`, 0.5],
              ]
            : [[`b${bone}`, 1]],
        );
      }
    }

    for (let column = 0; column < columns; column++) {
      const a = column * 2;

      triangles.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
    }

    const shapes = options.shapes
      ? { bulge: vertices.map((_, i) => (i % 2 === 1 ? 3 : 0)), pinch: vertices.map((_, i) => (i % 2 === 0 ? -2 : 0)) }
      : undefined;

    definition.slots.push({ name: 'skin', bone: 'b0', attachment: 'skin' });
    definition.skins.default.skin = { skin: { type: 'mesh', region: 'part', vertices, uvs, triangles, weights, shapes } };

    if (options.shapes) {
      tracks['skin/shape:bulge'] = [
        [0, 0],
        [0.5, 1, 'sineInOut'],
        [1, 0],
      ];
      tracks['skin/shape:pinch'] = [
        [0, 1],
        [1, 0],
      ];
    }
  }

  if (options.chain) {
    definition.constraints.push({
      type: 'chain',
      name: 'tentacle',
      bones: Array.from({ length: bones }, (_, i) => `b${i}`),
      target: 'goal',
    });
  }

  definition.animations.a = { loop: true, duration: 1, tracks };
  definition.animations.b = { loop: true, duration: 1.4, tracks };

  return definition as unknown as SkeletonDefinition;
};

const regions = { part: { texture: new Texture(), frame: new Rectangle(0, 0, 32, 16) } };

const measure = async (definition: SkeletonDefinition): Promise<number> => {
  const data = new SkeletonData(definition, { regions });
  const controllers = Array.from({ length: INSTANCES }, () =>
    new Skeleton(data).animate({ states: { a: data.animation('a'), b: data.animation('b') }, fade: 0.2 }),
  );
  let frame = 0;

  // Cross-fades keep starting, so the gate covers multi-entry blending, not only a settled clip.
  const step = (): void => {
    frame++;

    for (const anim of controllers) {
      if (frame % 90 === 0) {
        anim.play(frame % 180 === 0 ? 'a' : 'b');
      }

      anim.update(1 / 60);
    }
  };

  // Long enough for the optimizing compiler to take over: unoptimized frames box every number they touch.
  for (let i = 0; i < 1200; i++) {
    step();
  }

  // The quietest of three windows: a window that catches a late recompilation reports its transient boxing.
  let best = Infinity;

  for (let window = 0; window < 3; window++) {
    const bytes = await sampleBytes(() => {
      for (let i = 0; i < FRAMES; i++) {
        step();
      }
    });

    best = Math.min(best, bytes / (FRAMES * INSTANCES));
  }

  return best;
};

describe('skeleton allocation', () => {
  test.each([
    ['64 animated bones', rig(64)],
    ['a 32-bone FABRIK chain', rig(32, { chain: true })],
    ['a 16-bone weighted mesh', rig(16, { mesh: true })],
    ['a 16-bone weighted mesh with animated shapes', rig(16, { mesh: true, shapes: true })],
  ])('%s stays within the per-frame budget', async (_label, definition) => {
    expect(await measure(definition)).toBeLessThan(BUDGET_PER_INSTANCE);
  });
});
