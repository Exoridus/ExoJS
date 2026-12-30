import { NavigationActions } from '@codexo/exojs/navigation/2d';
import {
  bakeNavigation3D,
  CharacterNavigation3D,
  NavigationAgent3D,
  type NavigationLink3D,
  NavigationMesh3D,
  NavigationQuery3D,
} from '@codexo/exojs/navigation/3d';
import { CharacterController3D, CharacterTraversal3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

const p = (x: number, y = 0, z = 1) => ({ x, y, z });
const deck = (x: number) => ({ vertices: [p(x, 0, 0), p(x + 3, 0, 0), p(x + 3, 0, 2), p(x, 0, 2)] });

it('hands a gap link to the capsule and resumes walking on the exit deck', () => {
  const world = new PhysicsWorld3D();

  for (const x of [0, 4]) {
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: p(1.5, 0.5, 1) }, position: p(x + 1.5, -0.5) }));
  }

  const dimensions = { radius: 0.2, halfHeight: 0.6 };
  const body = new CharacterController3D(world, { ...dimensions, position: p(1, 0.8), stepHeight: 0.2 });
  body.move(p(0, -0.1, 0), 1 / 60);
  const traversal = new CharacterTraversal3D(body, {
    distance: 3,
    drop: 1,
    jumpHeight: 0.9,
    vaultHeight: 1,
    mantleHeight: 2.5,
    hangHeight: 1.75,
    reach: 1,
    clearance: 0.08,
  });
  const profile = { radius: 0.2, height: 1.6, maxSlope: 0.6, stepHeight: 0.2 };
  const mesh = new NavigationMesh3D(bakeNavigation3D([deck(0), deck(4)], profile, [{ id: 'gap', kind: 'leap', from: p(2.5), to: p(4.5) }]));
  const actions = new NavigationActions<NavigationLink3D>({ leap: traversal.handler('jump', 0.65) });
  const agent = new NavigationAgent3D(new NavigationQuery3D(mesh), new CharacterNavigation3D(body, dimensions), {
    speed: 2,
    body: profile,
    actions,
  });
  agent.setDestination(p(6));
  agent.plan();
  const path: string[] = [];

  for (let i = 0; i < 200; i++) {
    world.step(1 / 60);
    agent.step(1 / 60);

    if (agent.status !== path.at(-1)) {
      path.push(agent.status);
    }
  }

  expect(path).toEqual(['moving', 'traversing', 'moving', 'arrived']);
  expect(body.grounded).toBe(true);
  expect(body.position.x).toBeCloseTo(6, 1);
  expect(traversal.active).toBeNull();
  world.destroy();
});
