import { BoxShape, Cloth2D, Fracture2D, PhysicsBody, PhysicsWorld, PolygonShape } from '@codexo/exojs/physics/2d';
import { BoxShape3D, Cloth3D, Fracture3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';

import { runScenario } from './harness.ts';

// Run after pnpm build. Measure the same shipped modules a consumer resolves.
const results: object[] = [];

const measure = (name: string, tick: () => void, quality: () => number): void => {
  for (let i = 0; i < 80; i++) {
    tick();
  }

  const { medianMs, p95Ms, p99Ms, maxMs } = runScenario({ name, tick }, 300);
  const residual = quality();

  if (!Number.isFinite(residual)) {
    throw new Error('Non-finite simulation result.');
  }

  results.push({ name, medianMs, p95Ms, p99Ms, maxMs, residual });
};

for (const spatial of [false, true]) {
  const columns = spatial ? 50 : 40,
    rows = spatial ? 40 : 25;
  const pitch = spatial ? 0.04 : 10;
  const pins = Array.from({ length: columns }, (_, i) => i);

  for (const [substeps, iterations] of [
    [4, 2],
    [8, 1],
  ] as const) {
    const options = {
      columns,
      rows,
      width: pitch * (columns - 1),
      height: pitch * (rows - 1),
      pins,
      substeps,
      iterations,
      damping: 4,
      tether: 1.005,
    };
    const cloth = spatial ? new Cloth3D(options) : new Cloth2D(options);

    const stretch = (): number => {
      let max = 0;

      for (let i = columns; i < columns * rows; i++) {
        const j = i - columns,
          dz = cloth instanceof Cloth3D ? cloth.z[i]! - cloth.z[j]! : 0;
        max = Math.max(max, Math.abs(Math.hypot(cloth.x[i]! - cloth.x[j]!, cloth.y[i]! - cloth.y[j]!, dz) / pitch - 1));
      }

      return max;
    };

    measure(`hang ${columns * rows} particles ${substeps}x${iterations}`, () => cloth.step(1 / 60), stretch);
  }
}

const point = { x: 0, y: 0, z: 0 };
const cuts = [
  { point, normal: { x: 1, y: 0.21, z: 0.13 } },
  { point, normal: { x: -0.36, y: 1, z: 0.47 } },
];
const plate = new BoxShape(20, 20);
const brick = new BoxShape3D({ x: 1, y: 1, z: 1 });
const sheet = new Fracture2D(plate, cuts),
  solid = new Fracture3D(brick, cuts);
const planar = new PhysicsWorld(),
  space = new PhysicsWorld3D();
const ring = new PolygonShape(
  Array.from({ length: 200 }, (_, i) => ({ x: 100 * Math.cos((i * Math.PI) / 100), y: 100 * Math.sin((i * Math.PI) / 100) })),
);
let area = 0;
measure(
  'cut 200-gon',
  () => {
    const plan = new Fracture2D(ring, [cuts[0]!]);
    area = plan.fragments.reduce((a, p) => a + p.shape.massProperties.area, 0);
  },
  () => Math.abs(area / ring.massProperties.area - 1),
);

for (const cached of [true, false]) {
  const mode = cached ? 'prepared' : 'runtime';
  let mass = 0;
  measure(
    `${mode} planar swap + cleanup`,
    () => {
      const parent = planar.add(new PhysicsBody({ colliders: [{ shape: plate }] }));
      const pieces = (cached ? sheet : new Fracture2D(plate, cuts)).activate(planar, parent);
      mass = pieces.bodies.reduce((sum, b) => sum + b.mass, 0);
      pieces.destroy();
    },
    () => Math.abs(mass / 400 - 1),
  );
  measure(
    `${mode} spatial swap + cleanup`,
    () => {
      const parent = space.add(new PhysicsBody3D({ shape: brick }));
      const pieces = (cached ? solid : new Fracture3D(brick, cuts)).activate(space, parent);
      mass = pieces.bodies.reduce((sum, b) => sum + b.mass, 0);
      pieces.destroy();
    },
    () => Math.abs(mass - 1),
  );
}

planar.destroy();
space.destroy();
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, results }, null, 2));
