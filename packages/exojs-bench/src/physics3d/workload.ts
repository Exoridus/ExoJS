import { armLength, type Body, dt, type Factory, footOffset, launchSpeed, type Scenario, type Simulation } from './contract';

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
  awake200: 9999,
  queries: 0,
  mesh: 0,
  heightfield: 0,
  sweeps: 0,
  ccd: 32,
  chain: 64,
  churn: 100,
  platform: 25,
  sync: 500,
} as const;

const offsets = [0, 0.65, 1];
const sweepDistances = [9.25, 9.3, -1];

// Each height is a sum of two 1D waves. The four samples of every cell
// lie on a plane, so both tessellation diagonals give the same ray distance.
const waveX = (x: number) => 0.5 * Math.cos(0.43 * x);
const waveZ = (z: number) => 0.3 * Math.sin(0.75 * z);

const surfaceQueries = (sim: Simulation, scenario: 'mesh' | 'heightfield') => {
  const size = 65;
  const heights = Float32Array.from({ length: size * size }, (_, i) => waveX(i % size) + waveZ(Math.floor(i / size)));

  if (scenario === 'heightfield') {
    sim.heightfield!(size, heights);
  } else {
    const vertices = new Float32Array(size * size * 3);
    const indices = new Uint32Array(64 * 64 * 6);

    for (let i = 0; i < size * size; i++) {
      const x = i % size,
        z = Math.floor(i / size);
      vertices.set([x, heights[i]!, z], i * 3);

      if (x < 64 && z < 64) {
        indices.set([i, i + size, i + 1, i + 1, i + size, i + size + 1], 6 * (z * 64 + x));
      }
    }

    sim.mesh!(vertices, indices);
  }

  return Float64Array.from({ length: 4096 }, (_, key) => {
    const x = key % 64,
      z = Math.floor(key / 64),
      u = key % 2 === 0 ? 0.25 : 0.75;

    return 10 - ((1 - u) * waveX(x) + u * waveX(x + 1)) - (waveZ(z) + waveZ(z + 1)) / 2;
  });
};

export const prepare = async (create: Factory, scenario: Scenario, profile: boolean) => {
  const sleepingWorld = scenario === 'sleep10000' || scenario === 'awake200';
  const ccd = scenario === 'ccd';
  const chain = scenario === 'chain';
  const towers = scenario === 'convex' || scenario === 'compound';
  const gravity = sleepingWorld || chain || towers || ['stack', 'dense', 'mixed', 'platform'].includes(scenario);
  const start = performance.now();
  const sim = await create(gravity ? -9.81 : 0, profile);
  const initMs = performance.now() - start;
  const count = counts[scenario];
  const platform = scenario === 'platform';
  const stack = scenario === 'stack';
  const pile = scenario === 'dense' || scenario === 'mixed';
  const floor = gravity && !chain ? sim.add(platform ? 'kinematic' : 'static', 'floor', 0, -0.5, 0, 0, false) : null;
  const extras = { sparse100: 500, queries: 4096 };
  const layout = scenario === 'sweeps' ? 'queries' : scenario;
  const statics = layout === 'sparse100' || layout === 'queries' ? extras[layout] : 0;
  const distances = scenario === 'mesh' || scenario === 'heightfield' ? surfaceQueries(sim, scenario) : null;
  const isQuery = layout === 'queries' || distances !== null;

  for (let i = 0; i < statics; i++) {
    sim.add('static', 'box', (i % 64) * 2, 0, Math.floor(i / 64) * 2, 0, false);
  }

  if (ccd) {
    sim.add('static', 'slab', 0, -0.01, 0, 0, false);
  }

  const sweep = scenario === 'sweeps' ? sim.createSweep!() : null;
  const bodies: Body[] = [];
  const neverSleeps = scenario === 'awake200' ? 200 : 1;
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

    if (chain) {
      const k = i % 8;
      const lane = 3 * Math.floor(i / 8);

      if (!k) {
        sim.add('static', 'link', 0, 16 * armLength, lane, 0, false);
      }

      return sim.add('dynamic', 'link', 0, (14 - 2 * k) * armLength, lane, (1.5 * (k + 0.5)) / 8, false);
    }

    if (ccd) {
      return sim.add('dynamic', 'shot', x, 0.2, z, 0, false);
    }

    if (towers) {
      return sim.add('dynamic', scenario, x, 0.65 + level * 1.1, z, 0, false);
    }

    const y = gravity ? 0.5 + level * 1.025 : 3;
    const primitive = gravity ? 'box' : 'ball';
    const shape = scenario === 'mixed' ? (['ball', 'box', 'capsule'] as const)[i % 3]! : primitive;

    const allowSleep = scenario === 'awake200' ? (i + Math.floor(i / side) * 17) % 50 !== 0 : sleepingWorld && i < count - 1;

    return sim.add('dynamic', shape, x, y, z, gravity ? 0 : 0.3, allowSleep);
  };

  for (let i = 0; i < count; i++) {
    bodies.push(add(i));
  }

  let tick = 0;
  let rayError = 0;
  let syncMs = 0;

  const update = () => {
    if (isQuery) {
      for (let i = 0; i < 128; i++) {
        const key = ((tick * 128 + i) * 37) % 4096;
        const x = key % 64,
          z = Math.floor(key / 64);

        if (distances) {
          rayError = Math.max(rayError, Math.abs(distances[key]! - sim.ray(x + (key % 2 === 0 ? 0.25 : 0.75), z + 0.5)));
        } else if (sweep) {
          // A sphere offset 0.15 m beyond the edge touches at a vertical
          // clearance sqrt(0.25² - 0.15²) = 0.20 m. Halfway to the next box it misses.
          const mode = key % 3;
          rayError = Math.max(rayError, Math.abs(sweepDistances[mode]! - sweep(2 * x + offsets[mode]!, 2 * z)));
        } else {
          rayError = Math.max(rayError, Math.abs(9.5 - sim.ray(x * 2, z * 2)));
        }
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

      if (ccd) {
        for (const body of bodies) {
          body.launch!();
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

  // Force static query indexes to publish, then compare the same 128 probes per sample.
  if (isQuery) {
    sim.step();
  }

  const inspect = (coast = 0) => {
    let sleeping = 0,
      penetration = 0,
      stackError = 0,
      drift = 0,
      freeError = 0,
      meanY = 0,
      maxSpeed = 0,
      geometryError = 0,
      anchorError = 0,
      excursion = 0,
      moving = true,
      px = 0,
      py = 0,
      pz = 0;

    for (let i = 0; i < count; i++) {
      const { x, y, z, extent, speed, arm, sleeping: asleep } = bodies[i]!.read();

      if (!Number.isFinite(x + y + z + extent + speed)) {
        throw new Error('Non-finite body state');
      }

      if (asleep) {
        sleeping++;
      }

      meanY += y / count;
      maxSpeed = Math.max(maxSpeed, speed);

      if (chain) {
        // Reconstruct both world anchors. The first joint hangs from a fixed pin.
        if (i % 8 === 0) {
          px = 0;
          py = 15 * armLength;
          pz = 3 * Math.floor(i / 8);
        }

        anchorError = Math.max(anchorError, Math.hypot(x + arm!.x - px, y + arm!.y - py, z + arm!.z - pz));
        px = x - arm!.x;
        py = y - arm!.y;
        pz = z - arm!.z;
        excursion = Math.max(excursion, Math.abs(x));

        if (tick === 60 && i % 8 === 7) {
          moving &&= x > 0.5;
        }
      } else if (gravity) {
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

      if (ccd) {
        // The last four lanes miss the slab. Their free flight verifies the launch speed independently.
        const hit = i < 28;
        const height = hit ? 0.1 : 0.2 - (1 + coast) * launchSpeed * dt;
        geometryError = Math.max(geometryError, Math.abs(y - height), Math.abs(z), Math.abs(2 * i - x));

        if (hit) {
          penetration = Math.max(penetration, 0.1 - y);
        }
      } else if (!gravity && scenario !== 'churn') {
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
      anchorError < 0.005 &&
      excursion < 3 &&
      moving &&
      heightOk &&
      Number.isFinite(rayError) &&
      rayError < (scenario === 'heightfield' ? 0.002 : 0.001) &&
      penetration < 0.05 &&
      geometryError < (ccd ? 0.01 : 0.05) &&
      stackError < (towers ? 0.05 : 0.2) &&
      drift < 1 &&
      freeError < 0.02 &&
      (sleepingWorld ? sleeping === count - neverSleeps : sleeping === 0);

    return {
      accepted,
      anchorError,
      excursion,
      syncError,
      rayError,
      geometryError,
      penetration,
      stackError,
      drift,
      freeError,
      meanY,
      maxSpeed,
      sleeping,
      tick,
    };
  };

  return {
    initMs,
    setupMs: performance.now() - start - initMs,
    warmup(steps: number) {
      for (let i = 0; i < steps; i++) {
        update();
      }
    },
    sampleAllocations(steps: number) {
      for (let i = 0; i < steps; i++) {
        if (platform || isQuery || ccd || scenario === 'churn' || scenario === 'sync') {
          update();
        } else {
          sim.step();
        }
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

        if (profile && sim.phases && !isQuery) {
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
      if (!pile && !stack && !towers && !ccd) {
        return null;
      }

      const poses = bodies.map(body => body.read());

      if (ccd) {
        sim.step();
        sim.step();
        tick += 2;
      } else {
        for (let i = 0; i < 60; i++) {
          update();
        }
      }

      let maxTravel = 0;

      for (let i = 0; i < (ccd ? 28 : count); i++) {
        const before = poses[i]!,
          after = bodies[i]!.read();
        maxTravel = Math.max(maxTravel, Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z));
      }

      return { maxTravel, final: inspect(ccd ? 2 : 0) };
    },
    destroy() {
      sim.destroy();
    },
  };
};

export type Trial = Awaited<ReturnType<typeof prepare>>;
