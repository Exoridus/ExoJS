import { type PhysicsBody3D, PhysicsWorld3D, type Shape3D } from '@codexo/exojs/physics/3d';

import { dt, extent, type Factory } from './contract';

export const native =
  (attach?: (body: PhysicsBody3D) => void): Factory =>
  async (gravity, profile) => {
    const world = new PhysicsWorld3D({ gravity: { x: 0, y: gravity, z: 0 }, fixedDelta: dt, profile });
    const origin = { x: 0, y: 10, z: 0 },
      dir = { x: 0, y: -1, z: 0 };

    return {
      add(type, shape, x, y, z, vx, sleep) {
        const half = shape === 'floor' ? 80 : 0.5;
        let geometry: Shape3D;

        if (shape === 'ball') {
          geometry = { type: 'sphere', radius: 0.5 };
        } else if (shape === 'capsule') {
          geometry = { type: 'capsule', radius: 0.25, halfHeight: 0.25 };
        } else {
          geometry = { type: 'box', halfExtents: { x: half, y: 0.5, z: half } };
        }

        const body = world.createBody({
          type,
          position: { x, y, z },
          mass: 1,
          linearVelocity: { x: vx, y: 0, z: 0 },
          friction: 0.5,
          restitution: 0,
          linearDamping: 0,
          angularDamping: 0,
          allowSleep: sleep,
          shape: geometry,
        });
        attach?.(body);

        return {
          read() {
            const p = body.position,
              q = body.rotation,
              velocity = body.linearVelocity;

            return {
              x: p.x,
              y: p.y,
              z: p.z,
              extent: extent(shape, q.x, q.y, q.z, q.w),
              speed: Math.hypot(velocity.x, velocity.y, velocity.z),
              sleeping: body.sleeping,
            };
          },
          target(next) {
            body.setTarget({ x: next, y, z });
          },
          remove() {
            body.destroy();
          },
        };
      },
      step() {
        world.step();
      },
      phases() {
        return { ...world.metrics };
      },
      ray(x, z) {
        origin.x = x;
        origin.z = z;

        return world.raycast(origin, dir, 20)?.distance ?? -1;
      },
      destroy() {
        world.destroy();
      },
    };
  };

export const create = native();
