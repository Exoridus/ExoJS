import * as C from 'crashcat';

import { armLength, dt, extent, type Factory, footHalfWidth, footOffset, launchSpeed, prismPoints, upperArm } from './contract';

C.registerAll();

export const create: Factory = async gravity => {
  const settings = C.createWorldSettings();
  const moving = C.addObjectLayer(settings, C.addBroadphaseLayer(settings));
  const fixed = C.addObjectLayer(settings, C.addBroadphaseLayer(settings));
  C.enableCollision(settings, moving, fixed);
  C.enableCollision(settings, moving, moving);
  settings.gravity = [0, gravity, 0];
  const world = C.createWorld(settings);
  const queryFilter = C.filter.create(world.settings.layers);
  const collector = C.createClosestCastRayCollector();
  const raySettings = C.createDefaultCastRaySettings();

  let previousLink: C.RigidBody | undefined;
  let hull: C.ConvexHullShape | undefined;
  let compound: C.CompoundShape | undefined;

  return {
    add(type, shape, x, y, z, vx, sleep) {
      let geometry;

      if (shape === 'shot') {
        geometry = C.sphere.create({ radius: 0.1 });
      } else if (shape === 'slab') {
        world.settings.ccd.linearCastMaxPenetration = 0.05;
        geometry = C.box.create({ halfExtents: [55, 0.01, 1], convexRadius: 0 });
      } else if (shape === 'convex') {
        hull ??= C.convexHull.create({ positions: prismPoints().flatMap(v => [v.x, v.y, v.z]), convexRadius: 0 });
        geometry = hull;
      } else if (shape === 'compound') {
        compound ??= C.compound.create({
          children: [-footOffset, footOffset].map(offset => ({
            position: [offset, 0, 0],
            quaternion: [0, 0, 0, 1],
            shape: C.box.create({ halfExtents: [footHalfWidth, 0.5, 0.5], convexRadius: 0 }),
          })),
        });
        geometry = compound;
      } else if (shape === 'ball' || shape === 'link') {
        geometry = C.sphere.create({ radius: 0.5 });
      } else if (shape === 'capsule') {
        geometry = C.capsule.create({ halfHeightOfCylinder: 0.25, radius: 0.25 });
      } else {
        geometry = C.box.create({ halfExtents: shape === 'floor' ? [80, 0.5, 80] : [0.5, 0.5, 0.5], convexRadius: 0 });
      }

      const motion = type === 'dynamic' ? C.MotionType.DYNAMIC : C.MotionType.KINEMATIC;
      const body = C.rigidBody.create(world, {
        motionQuality: shape === 'shot' ? C.MotionQuality.LINEAR_CAST : C.MotionQuality.DISCRETE,
        motionType: type === 'static' ? C.MotionType.STATIC : motion,
        objectLayer: type === 'static' ? fixed : moving,
        position: [x, y, z],
        shape: geometry,
        mass: 1,
        friction: 0.5,
        restitution: 0,
        allowSleeping: sleep,
        linearDamping: 0,
        angularDamping: 0,
      });

      if (vx) {
        C.rigidBody.setLinearVelocity(world, body, [vx, 0, 0]);
      }

      if (shape === 'link') {
        if (type === 'dynamic') {
          C.pointConstraint.create(world, {
            bodyIdA: previousLink!.id,
            bodyIdB: body.id,
            space: C.ConstraintSpace.LOCAL,
            pointA: [0, -armLength, 0],
            pointB: [0, armLength, 0],
          });
        }

        previousLink = body;
      }

      return {
        read() {
          const p = body.position,
            q = body.quaternion,
            velocity = body.motionProperties.linearVelocity;

          return {
            x: p[0],
            y: p[1],
            z: p[2],
            arm: upperArm(shape, q[0], q[1], q[2], q[3]),
            extent: extent(shape, q[0], q[1], q[2], q[3]),
            speed: Math.hypot(velocity[0], velocity[1], velocity[2]),
            sleeping: body.sleeping,
          };
        },
        launch() {
          C.rigidBody.setPosition(world, body, [x, y, z], true);
          C.rigidBody.setLinearVelocity(world, body, [0, -launchSpeed, 0]);
        },
        target(next) {
          C.rigidBody.moveKinematic(body, [next, y, z], [0, 0, 0, 1], dt);
        },
        remove() {
          C.rigidBody.remove(world, body);
        },
      };
    },

    mesh(vertices, indices) {
      const shape = C.triangleMesh.create({ positions: [...vertices], indices: [...indices] });
      C.rigidBody.create(world, { objectLayer: fixed, motionType: C.MotionType.STATIC, shape, position: [0, 0, 0] });
    },
    createSweep() {
      const ball = C.sphere.create({ radius: 0.25 }),
        sweep = C.createClosestCastShapeCollector(),
        options = C.createDefaultCastShapeSettings();

      return (x, z) => {
        sweep.reset();
        C.castShape(world, sweep, options, ball, [x, 10, z], [0, 0, 0, 1], [1, 1, 1], [0, -20, 0], queryFilter);

        return sweep.hit.status === C.CastShapeStatus.COLLIDING ? sweep.hit.fraction * 20 : -1;
      };
    },
    step() {
      C.updateWorld(world, undefined, dt);
    },
    ray(x, z) {
      collector.reset();
      C.castRay(world, collector, raySettings, [x, 10, z], [0, -1, 0], 20, queryFilter);

      return collector.hit.status === C.CastRayStatus.COLLIDING ? collector.hit.fraction * 20 : -1;
    },
    destroy() {
      /* The isolated JS realm owns the world. */
    },
  };
};
