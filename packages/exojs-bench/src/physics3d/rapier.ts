import R from '@dimforge/rapier3d-compat';

import { armLength, dt, extent, type Factory, footHalfWidth, footOffset, launchSpeed, prismPoints, upperArm } from './contract';

export const create: Factory = async gravity => {
  await R.init();
  const world = new R.World({ x: 0, y: gravity, z: 0 });
  world.timestep = dt;
  const ray = new R.Ray({ x: 0, y: 10, z: 0 }, { x: 0, y: -1, z: 0 });

  let previousLink: R.RigidBody | undefined;
  let hull: R.ColliderDesc | undefined;

  return {
    add(type, shape, x, y, z, vx, sleep) {
      let desc;

      if (type === 'dynamic') {
        desc = R.RigidBodyDesc.dynamic();
      } else if (type === 'static') {
        desc = R.RigidBodyDesc.fixed();
      } else {
        desc = R.RigidBodyDesc.kinematicPositionBased();
      }

      if (shape === 'shot') {
        desc.setCcdEnabled(true);
      }

      const body = world.createRigidBody(
        desc.setTranslation(x, y, z).setLinvel(vx, 0, 0).setCanSleep(sleep).setLinearDamping(0).setAngularDamping(0),
      );
      let collider;

      if (shape === 'shot') {
        collider = R.ColliderDesc.ball(0.1);
      } else if (shape === 'slab') {
        collider = R.ColliderDesc.cuboid(55, 0.01, 1);
      } else if (shape === 'convex') {
        const convex = hull ?? R.ColliderDesc.convexHull(new Float32Array(prismPoints().flatMap(v => [v.x, v.y, v.z])));

        if (!convex) {
          throw new Error('Rapier could not cook the reference prism.');
        }

        hull = convex;
        collider = convex;
      } else if (shape === 'compound') {
        const left = R.ColliderDesc.cuboid(footHalfWidth, 0.5, 0.5).setTranslation(-footOffset, 0, 0);
        world.createCollider(left.setMass(0.5).setFriction(0.5).setRestitution(0), body);
        collider = R.ColliderDesc.cuboid(footHalfWidth, 0.5, 0.5).setTranslation(footOffset, 0, 0);
      } else if (shape === 'ball' || shape === 'link') {
        collider = R.ColliderDesc.ball(0.5);
      } else if (shape === 'capsule') {
        collider = R.ColliderDesc.capsule(0.25, 0.25);
      } else if (shape === 'floor') {
        collider = R.ColliderDesc.cuboid(80, 0.5, 80);
      } else {
        collider = R.ColliderDesc.cuboid(0.5, 0.5, 0.5);
      }

      world.createCollider(
        collider
          .setMass(shape === 'compound' ? 0.5 : 1)
          .setFriction(0.5)
          .setRestitution(0),
        body,
      );

      if (shape === 'link') {
        if (type === 'dynamic') {
          const joint = R.JointData.spherical({ x: 0, y: -armLength, z: 0 }, { x: 0, y: armLength, z: 0 });
          world.createImpulseJoint(joint, previousLink!, body, true);
        }

        previousLink = body;
      }

      return {
        read() {
          const p = body.translation(),
            q = body.rotation(),
            velocity = body.linvel();

          return {
            x: p.x,
            y: p.y,
            z: p.z,
            arm: upperArm(shape, q.x, q.y, q.z, q.w),
            extent: extent(shape, q.x, q.y, q.z, q.w),
            speed: Math.hypot(velocity.x, velocity.y, velocity.z),
            sleeping: body.isSleeping(),
          };
        },
        launch() {
          body.setTranslation({ x, y, z }, true);
          body.setLinvel({ x: 0, y: -launchSpeed, z: 0 }, true);
        },
        target(next) {
          body.setNextKinematicTranslation({ x: next, y, z });
        },
        remove() {
          world.removeRigidBody(body);
        },
      };
    },

    mesh(vertices, indices) {
      world.createCollider(R.ColliderDesc.trimesh(vertices, indices));
    },
    heightfield(size, heights) {
      const width = size - 1;
      // Rapier expects column-major samples centered on the origin.
      const samples = heights.map((_, i) => heights[(i % size) * size + Math.floor(i / size)]!);
      world.createCollider(
        R.ColliderDesc.heightfield(width, width, samples, { x: width, y: 1, z: width }).setTranslation(width / 2, 0, width / 2),
      );
    },
    createSweep() {
      const ball = new R.Ball(0.25),
        identity = { x: 0, y: 0, z: 0, w: 1 };

      return (x, z) => {
        ray.origin.x = x;
        ray.origin.z = z;

        return world.castShape(ray.origin, identity, ray.dir, ball, 0, 20, true)?.time_of_impact ?? -1;
      };
    },
    step() {
      world.step();
    },
    ray(x, z) {
      ray.origin.x = x;
      ray.origin.z = z;

      return world.castRay(ray, 20, true)?.timeOfImpact ?? -1;
    },
    destroy() {
      world.free();
    },
  };
};
