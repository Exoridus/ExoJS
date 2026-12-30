import init from 'jolt-physics/wasm-compat';

import { armLength, dt, extent, type Factory, footHalfWidth, footOffset, launchSpeed, prismPoints, upperArm } from './contract';

export const create: Factory = async gravity => {
  const J = await init();
  const settings = new J.JoltSettings();
  const pairs = new J.ObjectLayerPairFilterTable(2);
  pairs.EnableCollision(0, 1);
  pairs.EnableCollision(1, 1);
  const broad = new J.BroadPhaseLayerInterfaceTable(2, 2);

  for (let i = 0; i < 2; i++) {
    const layer = new J.BroadPhaseLayer(i);
    broad.MapObjectToBroadPhaseLayer(i, layer);
    J.destroy(layer);
  }

  settings.mObjectLayerPairFilter = pairs;
  settings.mBroadPhaseLayerInterface = broad;
  settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(broad, 2, pairs, 2);
  // JoltInterface takes ownership of all three filter objects.
  const world = new J.JoltInterface(settings);
  J.destroy(settings);
  const system = world.GetPhysicsSystem(),
    bodies = system.GetBodyInterface();
  const vector = new J.Vec3(0, gravity, 0);
  system.SetGravity(vector);
  const pos = new J.RVec3(0, 0, 0),
    identity = new J.Quat(0, 0, 0, 1);
  vector.Set(0, -20, 0);
  const ray = new J.RRayCast(pos, vector);
  const cast = new J.RayCastSettings(),
    collector = new J.CastRayClosestHitCollisionCollector();
  const layers = new J.BroadPhaseLayerFilter(),
    objects = new J.ObjectLayerFilter(),
    filter = new J.BodyFilter(),
    shapes = new J.ShapeFilter();
  const query = system.GetNarrowPhaseQuery();
  let first = true;
  let previousLink: init.Body | undefined;
  let hull: init.Shape | undefined;
  let compound: init.Shape | undefined;

  const cook = (shape: 'convex' | 'compound') => {
    const source = shape === 'convex' ? new J.ConvexHullShapeSettings() : new J.StaticCompoundShapeSettings();

    if (source instanceof J.ConvexHullShapeSettings) {
      source.mMaxConvexRadius = 0;

      for (const point of prismPoints()) {
        vector.Set(point.x, point.y, point.z);
        source.mPoints.push_back(vector);
      }
    } else {
      vector.Set(footHalfWidth, 0.5, 0.5);
      const foot = new J.BoxShapeSettings(vector, 0);

      for (const offset of [-footOffset, footOffset]) {
        vector.Set(offset, 0, 0);
        source.AddShape(vector, identity, foot, 0);
      }
    }

    return finish(source);
  };

  const finish = (source: init.ShapeSettings) => {
    const result = source.Create();

    if (!result.IsValid()) {
      J.destroy(source);

      throw new Error('Jolt could not cook the reference shape.');
    }

    // Hold one reference independently of the settings and the bodies sharing it.
    const solid = result.Get();
    solid.AddRef();
    result.Clear();
    J.destroy(source);

    return solid;
  };

  const attachSurface = (source: init.ShapeSettings) => {
    const surface = finish(source);
    const desc = new J.BodyCreationSettings(surface, pos, identity, J.EMotionType_Static, 0);
    bodies.AddBody(bodies.CreateBody(desc).GetID(), J.EActivation_DontActivate);
    J.destroy(desc);
    surface.Release();
  };

  let releaseSweep: (() => void) | undefined;

  return {
    add(type, shape, x, y, z, vx, sleep) {
      const half = shape === 'floor' ? 80 : 0.5;
      vector.Set(half, 0.5, half);
      let geometry;

      if (shape === 'shot') {
        geometry = new J.SphereShape(0.1);
      } else if (shape === 'slab') {
        const options = system.GetPhysicsSettings();
        options.mLinearCastMaxPenetration = 0.05;
        system.SetPhysicsSettings(options);
        vector.Set(55, 0.01, 1);
        geometry = new J.BoxShape(vector, 0);
      } else if (shape === 'convex') {
        hull ??= cook(shape);
        geometry = hull;
      } else if (shape === 'compound') {
        compound ??= cook(shape);
        geometry = compound;
      } else if (shape === 'ball' || shape === 'link') {
        geometry = new J.SphereShape(0.5);
      } else if (shape === 'capsule') {
        geometry = new J.CapsuleShape(0.25, 0.25);
      } else {
        geometry = new J.BoxShape(vector, 0);
      }

      pos.Set(x, y, z);
      const passive = type === 'kinematic' ? J.EMotionType_Kinematic : J.EMotionType_Static;
      const motion = type === 'dynamic' ? J.EMotionType_Dynamic : passive;
      const desc = new J.BodyCreationSettings(geometry, pos, identity, motion, type === 'static' ? 0 : 1);

      if (shape === 'shot') {
        desc.mMotionQuality = J.EMotionQuality_LinearCast;
      }

      desc.mFriction = 0.5;
      desc.mRestitution = 0;
      desc.mLinearDamping = 0;
      desc.mAngularDamping = 0;
      desc.mAllowSleeping = sleep;
      desc.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
      desc.mMassPropertiesOverride.mMass = 1;
      desc.mLinearVelocity.Set(vx, 0, 0);
      const body = bodies.CreateBody(desc);
      J.destroy(desc);
      const id = body.GetID();
      bodies.AddBody(id, type === 'static' ? J.EActivation_DontActivate : J.EActivation_Activate);

      if (shape === 'link') {
        if (type === 'dynamic') {
          const source = new J.PointConstraintSettings();
          source.mSpace = J.EConstraintSpace_LocalToBodyCOM;
          source.mPoint1.Set(0, -armLength, 0);
          source.mPoint2.Set(0, armLength, 0);
          system.AddConstraint(source.Create(previousLink!, body));
          J.destroy(source);
        }

        previousLink = body;
      }

      return {
        read() {
          const p = body.GetPosition(),
            q = body.GetRotation(),
            velocity = body.GetLinearVelocity();

          return {
            x: p.GetX(),
            y: p.GetY(),
            z: p.GetZ(),
            arm: upperArm(shape, q.GetX(), q.GetY(), q.GetZ(), q.GetW()),
            extent: extent(shape, q.GetX(), q.GetY(), q.GetZ(), q.GetW()),
            speed: Math.hypot(velocity.GetX(), velocity.GetY(), velocity.GetZ()),
            sleeping: !body.IsActive(),
          };
        },
        launch() {
          pos.Set(x, y, z);
          vector.Set(0, -launchSpeed, 0);
          bodies.SetPositionAndRotation(id, pos, identity, J.EActivation_Activate);
          bodies.SetLinearVelocity(id, vector);
        },
        target(next) {
          pos.Set(next, y, z);
          bodies.MoveKinematic(id, pos, identity, dt);
        },
        remove() {
          bodies.RemoveBody(id);
          bodies.DestroyBody(id);
        },
      };
    },

    mesh(vertices, indices) {
      const source = new J.MeshShapeSettings();
      const vertex = new J.Float3(0, 0, 0),
        triangle = new J.IndexedTriangle(0, 0, 0, 0);

      for (let i = 0; i < vertices.length; i += 3) {
        vertex.x = vertices[i]!;
        vertex.y = vertices[i + 1]!;
        vertex.z = vertices[i + 2]!;
        source.mTriangleVertices.push_back(vertex);
      }

      for (let i = 0; i < indices.length; i += 3) {
        for (let j = 0; j < 3; j++) {
          triangle.set_mIdx(j, indices[i + j]!);
        }

        source.mIndexedTriangles.push_back(triangle);
      }

      J.destroy(vertex);
      J.destroy(triangle);
      attachSurface(source);
    },
    heightfield(size, heights) {
      const source = new J.HeightFieldShapeSettings();
      source.mSampleCount = size;
      source.mBitsPerSample = 8;

      for (const height of heights) {
        source.mHeightSamples.push_back(height);
      }

      attachSurface(source);
    },
    createSweep() {
      const ball = new J.SphereShape(0.25);
      ball.AddRef();
      const options = new J.ShapeCastSettings(),
        sweep = new J.CastShapeClosestHitCollisionCollector(),
        scale = new J.Vec3(1, 1, 1),
        zero = new J.RVec3(0, 0, 0);
      const transform = J.RMat44.prototype.sIdentity();
      vector.Set(0, -20, 0);

      releaseSweep = () => {
        for (const obj of [options, sweep, scale, zero, transform]) {
          J.destroy(obj);
        }

        ball.Release();
      };

      return (x, z) => {
        pos.Set(x, 10, z);
        transform.SetTranslation(pos);
        // Jolt caches the starting bounds in the cast constructor.
        const probe = new J.RShapeCast(ball, scale, transform, vector);
        sweep.Reset();
        query.CastShape(probe, options, zero, sweep, layers, objects, filter, shapes);
        J.destroy(probe);

        return sweep.HadHit() ? sweep.mHit.mFraction * 20 : -1;
      };
    },
    step() {
      if (first) {
        system.OptimizeBroadPhase();
        first = false;
      }

      world.Step(dt, 1);
    },
    ray(x, z) {
      ray.mOrigin.Set(x, 10, z);
      collector.Reset();
      query.CastRay(ray, cast, collector, layers, objects, filter, shapes);

      return collector.HadHit() ? collector.mHit.mFraction * 20 : -1;
    },
    destroy() {
      releaseSweep?.();
      hull?.Release();
      compound?.Release();

      for (const obj of [cast, collector, layers, objects, filter, shapes, ray, identity, pos, vector, world]) {
        J.destroy(obj);
      }
    },
  };
};
