import { type Body, dt, type Factory, footOffset, type Scenario } from './contract';

const counts = {
  sparse100: 100,
  active500: 500,
  active1000: 1000,
  stack: 10,
  dense: 125,
  mixed: 125,
  convex: 50,
  compound: 50,
  sleep10000: 9999,
  queries: 0,
  churn: 100,
  platform: 25,
  sync: 500,
} as const;

export const prepare = async (create: Factory, scenario: Scenario, profile: boolean) => {
  const towers = scenario === 'convex' || scenario === 'compound';
  const gravity = towers || ['stack', 'dense', 'mixed', 'platform', 'sleep10000'].includes(scenario);
  const start = performance.now();
  const sim = await create(gravity ? -9.81 : 0, profile);
  const initMs = performance.now() - start;
  const count = counts[scenario];
  const platform = scenario === 'platform';
  const stack = scenario === 'stack';
  const pile = scenario === 'dense' || scenario === 'mixed';
  const floor = gravity ? sim.add(platform ? 'kinematic' : 'static', 'floor', 0, -0.5, 0, 0, false) : null;
  const extras = { sparse100: 500, queries: 4096 };
  const statics = scenario === 'sparse100' || scenario === 'queries' ? extras[scenario] : 0;

  for (let i = 0; i < statics; i++) {
    sim.add('static', 'box', (i % 64) * 2, 0, Math.floor(i / 64) * 2, 0, false);
  }

  const bodies: Body[] = [];
  const sleepingWorld = scenario === 'sleep10000';
  const regularSide = pile || platform || towers ? 5 : 32;
  const singleLayerSide = sleepingWorld ? 100 : regularSide;
  const side = stack ? 1 : singleLayerSide;
  const spacing = pile ? 1.012 : 2;
  const pitch = sleepingWorld ? 1.4 : spacing;
  const origin = sleepingWorld ? -69 : 0;

  const add = (i: number) => {
    const x = origin + (i % side) * pitch,
      z = origin + (Math.floor(i / side) % side) * pitch;
    const level = Math.floor(i / (side * side));

    if (towers) {
      return sim.add('dynamic', scenario, x, 0.65 + level * 1.1, z, 0, false);
    }

    const y = gravity ? 0.5 + level * 1.025 : 3;
    const primitive = gravity ? 'box' : 'ball';
    const shape = scenario === 'mixed' ? (['ball', 'box', 'capsule'] as const)[i % 3]! : primitive;

    return sim.add('dynamic', shape, x, y, z, gravity ? 0 : 0.3, sleepingWorld && i < count - 1);
  };

  for (let i = 0; i < count; i++) {
    bodies.push(add(i));
  }

  let tick = 0;
  let rayError = 0;
  let syncMs = 0;

  const update = () => {
    if (scenario === 'queries') {
      for (let i = 0; i < 128; i++) {
        const key = ((tick * 128 + i) * 37) % 4096;
        rayError = Math.max(rayError, Math.abs(9.5 - sim.ray((key % 64) * 2, Math.floor(key / 64) * 2)));
      }
    } else {
      if (platform) {
        floor!.target(2 * Math.sin((tick + 1) * dt));
      }

      if (scenario === 'churn') {
        for (let i = 0; i < 10; i++) {
          const index = (tick * 10 + i) % count;
          bodies[index]!.remove();
          bodies[index] = add(index);
        }
      }

      sim.step();

      if (scenario === 'sync') {
        const before = profile ? performance.now() : 0;
        sim.sync!();

        if (profile) {
          syncMs = performance.now() - before;
        }
      }
    }

    tick++;
  };

  // Force static query indexes to publish, then compare the same 128 rays per sample.
  if (scenario === 'queries') {
    sim.step();
  }

  const inspect = () => {
    let sleeping = 0,
      penetration = 0,
      stackError = 0,
      drift = 0,
      freeError = 0,
      meanY = 0,
      geometryError = 0;

    for (let i = 0; i < count; i++) {
      const { x, y, z, extent, sleeping: asleep } = bodies[i]!.read();

      if (!Number.isFinite(x + y + z + extent)) {
        throw new Error('Non-finite pose');
      }

      if (asleep) {
        sleeping++;
      }

      meanY += y / count;

      if (gravity) {
        penetration = Math.max(penetration, extent - y);
      }

      if (towers) {
        const cx = (i % side) * pitch;
        const cz = (Math.floor(i / side) % side) * pitch;
        const level = Math.floor(i / (side * side));
        stackError = Math.max(stackError, Math.abs(x - cx), Math.abs(z - cz), Math.abs(y - level - 0.5));

        if (level === 1) {
          // A proxy box would mask the floor through the slot or outside the prism footprint.
          const off = scenario === 'compound' ? 0 : 0.44;
          geometryError = Math.max(
            geometryError,
            Math.abs(sim.ray(cx - footOffset, cz) - 8),
            Math.abs(sim.ray(cx + footOffset, cz) - 8),
            Math.abs(sim.ray(cx + off, cz + off) - 10),
          );
        }
      }

      if (stack) {
        stackError = Math.max(stackError, Math.abs(y - (i + 0.5)), Math.abs(x), Math.abs(z));
      }

      if (platform) {
        drift = Math.max(drift, Math.abs(x - (i % side) * pitch - 2 * Math.sin(tick * dt)));
      }

      if (!gravity && scenario !== 'churn') {
        freeError = Math.max(
          freeError,
          Math.abs(x - (i % side) * pitch - 0.3 * tick * dt),
          Math.abs(y - 3),
          Math.abs(z - Math.floor(i / side) * pitch),
        );
      }
    }

    const heightOk = (scenario !== 'dense' || Math.abs(meanY - 2.5) < 0.2) && (scenario !== 'mixed' || (meanY > 0 && meanY < 3));
    const syncError = sim.syncError?.() ?? 0;
    const accepted =
      syncError < 1e-6 &&
      heightOk &&
      Number.isFinite(rayError) &&
      rayError < 0.001 &&
      penetration < 0.05 &&
      geometryError < 0.05 &&
      stackError < (towers ? 0.05 : 0.2) &&
      drift < 1 &&
      freeError < 0.02 &&
      (sleepingWorld ? sleeping === count - 1 : sleeping === 0);

    return { accepted, syncError, rayError, geometryError, penetration, stackError, drift, freeError, meanY, sleeping, tick };
  };

  return {
    initMs,
    setupMs: performance.now() - start - initMs,
    warmup(steps: number) {
      for (let i = 0; i < steps; i++) {
        update();
      }
    },
    measure(samples: number, batch: number) {
      const times = new Float64Array(samples);
      const phases: Record<string, number[]> = {};

      for (let i = 0; i < samples; i++) {
        const before = performance.now();

        for (let j = 0; j < batch; j++) {
          update();
        }

        times[i] = (performance.now() - before) / batch;

        if (profile && sim.phases && scenario !== 'queries') {
          if (scenario === 'sync') {
            (phases['synchronization'] ??= []).push(syncMs);
          }

          for (const [phase, value] of Object.entries(sim.phases())) {
            (phases[phase] ??= []).push(value);
          }
        }
      }

      return { times: [...times], phases };
    },
    inspect,
    settling() {
      if (!pile && !stack && !towers) {
        return null;
      }

      const poses = bodies.map(body => body.read());

      for (let i = 0; i < 60; i++) {
        update();
      }

      let maxTravel = 0;

      for (let i = 0; i < count; i++) {
        const before = poses[i]!,
          after = bodies[i]!.read();
        maxTravel = Math.max(maxTravel, Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z));
      }

      return { maxTravel, final: inspect() };
    },
    destroy() {
      sim.destroy();
    },
  };
};

export type Trial = Awaited<ReturnType<typeof prepare>>;
