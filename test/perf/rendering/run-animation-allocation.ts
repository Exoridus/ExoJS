/**
 * Fresh-process allocation regression for scheduled animation.
 *
 * node --conditions=@codexo/exojs-source --import ./scripts/glsl-register.ts --import tsx/esm \
 *   test/perf/rendering/run-animation-allocation.ts [--controllers] [--profile]
 *
 * Uses the render allocation gate's V8 sampling method, including collected
 * objects. Each workload warms 200 real participants, then takes the median of
 * three windows. Sprite playback has a 1 KiB/pass budget; the optional controller
 * workload reports total sampling/blending/notification cost without a budget.
 * This is CPU allocation evidence, not a rendering or frame-rate benchmark.
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector';

import { AnimationClip } from '#animation/AnimationClip';
import { AnimationController } from '#animation/AnimationController';
import { AnimationSystem } from '#animation/AnimationSystem';
import type { Destroyable } from '#core/types';
import { seconds } from '#core/units';
import { Rectangle } from '#math/Rectangle';
import { AnimatedSprite } from '#rendering/sprite/AnimatedSprite';

type ProfileNode = import('node:inspector').HeapProfiler.SamplingHeapProfileNode;

const participants = 200;
const warmup = 3000;
const frames = 10000;
const windows = 3;
const step = seconds(1 / 120);
const controllers = process.argv.includes('--controllers');
const withProfile = process.argv.includes('--profile');
const measureOnly = process.env['EXOJS_ALLOC_MEASURE'] === '1';
const system = new AnimationSystem();
const owned: Destroyable[] = [];
const clip = new AnimationClip({
  duration: 1,
  loop: true,
  tracks: {
    x: [
      [0, 0],
      [1, 1],
    ],
  },
});
const spriteFrames = [new Rectangle(0, 0, 16, 16), new Rectangle(16, 0, 16, 16)];

for (let i = 0; i < participants; i++) {
  if (controllers) {
    const controller = new AnimationController({ target: { x: 0 }, clock: 'fixed', states: { idle: clip } });

    owned.push(controller);
    system.add(controller);
  } else {
    const sprite = new AnimatedSprite(null, { walk: { frames: spriteFrames, fps: 10 } });

    sprite.play('walk');
    owned.push(sprite);
    system.add(sprite);
  }
}

const advance = controllers ? () => system.fixedUpdate(step) : () => system.preFrame(step);
const sumSelfSize = (node: ProfileNode): number => node.selfSize + node.children.reduce((sum, child) => sum + sumSelfSize(child), 0);

const sample = async (): Promise<ProfileNode> => {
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

  try {
    await post('HeapProfiler.enable');
    await post('HeapProfiler.startSampling', {
      samplingInterval: 256,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });

    for (let i = 0; i < frames; i++) {
      advance();
    }

    const { profile } = await post<{ profile: import('node:inspector').HeapProfiler.SamplingHeapProfile }>('HeapProfiler.stopSampling');

    await post('HeapProfiler.disable');

    return profile.head;
  } finally {
    session.disconnect();
  }
};

try {
  for (let i = 0; i < warmup; i++) {
    advance();
  }

  const samples: number[] = [];
  let profile: ProfileNode | undefined;

  for (let window = 0; window < windows; window++) {
    profile = await sample();
    samples.push(sumSelfSize(profile) / frames);
  }

  const median = [...samples].sort((a, b) => a - b)[1]!;

  console.log(
    JSON.stringify({
      workload: controllers ? 'fixed-controller' : 'frame-sprite',
      participants,
      warmup,
      frames,
      windows,
      samplingInterval: 256,
      samples,
      median,
      budget: controllers ? null : 1024,
      measureOnly,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      ...(withProfile ? { profile } : {}),
    }),
  );

  if (measureOnly) {
    console.warn('[alloc] EXOJS_ALLOC_MEASURE=1 - scheduled animation was measured but NOT gated.');
  } else if (!controllers) {
    assert.ok(median < 1024, `Scheduled sprite animation allocated ${median} bytes/pass (budget: 1024).`);
  }
} finally {
  system.destroy();

  for (const participant of owned) {
    participant.destroy();
  }
}
