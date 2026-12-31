import { PhysicsBody3D, type PhysicsWorld3D } from '@codexo/exojs/physics/3d';

export const v = (x = 0, y = 0, z = 0) => ({ x, y, z });
export const turnZ = (radians: number) => ({ x: 0, y: 0, z: Math.sin(radians / 2), w: Math.cos(radians / 2) });
export const box = (x = 0.5, y = 0.5, z = 0.5) => ({ type: 'box', halfExtents: v(x, y, z) }) as const;
export const sphere = (radius = 0.5) => ({ type: 'sphere', radius }) as const;
export const capsule = (radius = 0.25, halfHeight = 0.5) => ({ type: 'capsule', radius, halfHeight }) as const;

export const step = (world: PhysicsWorld3D, count: number, seconds = 1 / 60): void => {
  for (let frame = 0; frame < count; frame++) {
    world.step(seconds);
  }
};

export const floor = (world: PhysicsWorld3D, type: 'static' | 'kinematic' = 'static', friction = 0.5) =>
  world.add(new PhysicsBody3D({ type, shape: box(30, 0.5, 30), position: v(0, -0.5), friction }));
