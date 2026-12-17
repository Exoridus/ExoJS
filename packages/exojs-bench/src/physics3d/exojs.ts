import {
  type ConvexHull3D,
  createConvexHull3D,
  createHeightfield3D,
  createTriangleMesh3D,
  PhysicsBody3D,
  PhysicsWorld3D,
  type Shape3D,
  type ShapeHit3D,
  SphericalJoint3D,
} from '@codexo/exojs/physics/3d';

import { armLength, dt, extent, type Factory, footHalfWidth, footOffset, launchSpeed, prismPoints, upperArm } from './contract';

export const native =
  (attach?: (body: PhysicsBody3D) => void): Factory =>
  async (gravity, profile) => {
    const world = new PhysicsWorld3D({ gravity: { x: 0, y: gravity, z: 0 }, profile });
    const origin = { x: 0, y: 10, z: 0 },
      dir = { x: 0, y: -1, z: 0 };

    let previousLink: PhysicsBody3D | undefined;
    let hull: ConvexHull3D | undefined;

    return {
      add(type, shape, x, y, z, vx, sleep) {
        const half = shape === 'floor' ? 80 : 0.5;
        let geometry: Shape3D;

        const compound = shape === 'compound';

        if (shape === 'shot') {
          geometry = { type: 'sphere', radius: 0.1 };
        } else if (shape === 'slab') {
          geometry = { type: 'box', halfExtents: { x: 55, y: 0.01, z: 1 } };
        } else if (shape === 'convex') {
          hull ??= createConvexHull3D(prismPoints());
          geometry = hull;
        } else if (compound) {
          geometry = { type: 'box', halfExtents: { x: footHalfWidth, y: 0.5, z: 0.5 } };
        } else if (shape === 'ball' || shape === 'link') {
          geometry = { type: 'sphere', radius: 0.5 };
        } else if (shape === 'capsule') {
          geometry = { type: 'capsule', radius: 0.25, halfHeight: 0.25 };
        } else {
          geometry = { type: 'box', halfExtents: { x: half, y: 0.5, z: half } };
        }

        const body = world.add(
          new PhysicsBody3D({
            type,
            position: { x, y, z },
            ccd: shape === 'shot' ? 'static' : 'discrete',
            mass: compound ? 0.5 : 1,
            ...(compound ? { offset: { x: -footOffset, y: 0, z: 0 } } : {}),
            linearVelocity: { x: vx, y: 0, z: 0 },
            friction: 0.5,
            restitution: 0,
            linearDamping: 0,
            angularDamping: 0,
            allowSleep: sleep,
            shape: geometry,
          }),
        );

        if (compound) {
          body.addCollider({ shape: geometry, mass: 0.5, offset: { x: footOffset, y: 0, z: 0 } });
        }

        attach?.(body);

        if (shape === 'link') {
          if (type === 'dynamic') {
            world.addJoint(
              new SphericalJoint3D({
                a: previousLink!,
                b: body,
                anchorA: { x: 0, y: -armLength, z: 0 },
                anchorB: { x: 0, y: armLength, z: 0 },
                collideConnected: true,
              }),
            );
          }

          previousLink = body;
        }

        return {
          read() {
            const p = body.position,
              q = body.rotation,
              velocity = body.linearVelocity;

            return {
              x: p.x,
              y: p.y,
              z: p.z,
              arm: upperArm(shape, q.x, q.y, q.z, q.w),
              extent: extent(shape, q.x, q.y, q.z, q.w),
              speed: Math.hypot(velocity.x, velocity.y, velocity.z),
              sleeping: body.sleeping,
            };
          },
          launch() {
            body.teleport({ x, y, z });
            body.setVelocity({ x: 0, y: -launchSpeed, z: 0 });
          },
          target(next) {
            body.setTarget({ x: next, y, z });
          },
          remove() {
            body.destroy();
          },
        };
      },

      mesh(vertices, indices) {
        world.add(new PhysicsBody3D({ type: 'static', shape: createTriangleMesh3D({ vertices, indices }) }));
      },
      heightfield(size, heights) {
        world.add(new PhysicsBody3D({ type: 'static', shape: createHeightfield3D({ columns: size, rows: size, heights }) }));
      },
      createSweep() {
        const probe = { shape: { type: 'sphere' as const, radius: 0.25 }, position: origin },
          translation = { x: 0, y: -20, z: 0 };
        let out: ShapeHit3D | undefined;

        return (x, z) => {
          origin.x = x;
          origin.z = z;
          const hit = world.castShape(probe, translation, undefined, out);
          out ??= hit ?? undefined;

          return hit ? hit.fraction * 20 : -1;
        };
      },
      step() {
        world.step(dt);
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
