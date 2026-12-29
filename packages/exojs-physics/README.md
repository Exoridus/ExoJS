# Physics worlds

Choose [2D rigid bodies](#start-a-scene-owned-world) or [3D rigid bodies](#native-3d-rigid-bodies). Both ship in Core. Import shared types from `@codexo/exojs/physics` and choose a dimension for the world and its colliders.

[Character movement](#character-movement) · [Joints and contacts](https://exoridus.github.io/ExoJS/guide/physics/joints-and-dynamics/) · [Cloth](#cloth-on-the-fixed-clock) · [Fracture](#prepared-and-runtime-fracture)

Use it for simulated motion and collision response. Core's geometric queries are sufficient for simpler hit tests and overlaps. This package contributes no application extension descriptor: construct a `PhysicsWorld` and give it a scene or another explicit owner.

[Runtime modules and adapters](../../docs/README.md#packages)

## Install

```sh
npm install --save-exact @codexo/exojs
```

Use `@codexo/exojs/physics/2d` or `@codexo/exojs/physics/3d`. Import debug drawing separately from `@codexo/exojs/debug/physics/2d` or `@codexo/exojs/debug/physics/3d`.

## Start a scene-owned world

```ts
import { Scene, SystemOrder } from '@codexo/exojs';
import { BoxShape, Collider, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';

export class GameScene extends Scene {
  override init(): void {
    const world = new PhysicsWorld({ gravity: { x: 0, y: 980 } });

    this.systems.add(world, { order: SystemOrder.Physics });
    world.add(
      new PhysicsBody({
        type: 'static',
        position: { x: 400, y: 560 },
        colliders: [new Collider({ shape: new BoxShape(700, 32) })],
      }),
    );
    world.add(
      new PhysicsBody({
        type: 'dynamic',
        position: { x: 400, y: 100 },
        colliders: [new Collider({ shape: new BoxShape(40, 40) })],
      }),
    );
  }
}
```

The scene registry drives and destroys this world: it steps once per application fixed step, after the scene's own `fixedUpdate` and its behaviours, so a command they issue is applied by that same step. The snippet creates simulation only; bodies do not draw themselves. Use `world.attach(node, definition)` or `world.bind(body, node)` to connect visible nodes and add those nodes to the scene, which renders them with the rest of its root. The [Physics guide](https://exoridus.github.io/ExoJS/guide/physics/physics-basics/) supplies a complete, asset-free falling-box application.

## Bodies owned by nodes

`PhysicsBodyComponent` gives a node a body that follows the node's lifecycle: it joins the world while the node is active in a scene, leaves it with its state kept when the component is disabled, the node is removed from its scene, or its scene is retained, and is destroyed with the node.

```ts
import { Graphics } from '@codexo/exojs/rendering';
import { CircleShape, PhysicsBodyComponent } from '@codexo/exojs/physics/2d';

const ball = new Graphics();
const physics = ball.addComponent(new PhysicsBodyComponent({ colliders: [{ shape: new CircleShape(12) }] }));

physics.body.applyImpulse(0, -300);
```

Register the scene's `PhysicsWorld` with its fixed-step phase before the node activates. An options-only component chooses the sole live registered world, or reports an activation error for zero or several. The explicit `new PhysicsBodyComponent(world, options)` overload also supports manually stepped or app-owned worlds. The body is available from construction. Read `activeWorld` for current membership. The `world` getter throws before the first successful automatic resolution.

An inferred body keeps its selected world across inactivity. Removing the world system disables its inferred components. Register the same world and re-enable them to resume, or replace the body component to select a different world. For a dependency that is absent or invalid on activation, fix the composition and disable/re-enable the dependent component to retry. A valid dependency can wait while disabled. Movement clears its pending commands and the velocity it controls when its body leaves simulation.

Active component bodies support joints. Removing a body or disabling its component unregisters its joints. Register the joints again after both endpoints return.

## Contact materials

Use `collider.setMaterial({ friction, staticFriction, restitution, rollingResistance, surfaceVelocity })` in 2D. Supply any subset or specify values at construction. Values are copied. The next collision pass wakes touching bodies after an edit and drops cached impulses. Surface velocity uses world pixels per second and only its tangential projection affects slip. Rolling resistance is a length in pixels. Its product with normal load caps the resisting torque on relative spin.

Sticking accepts an unconstrained tangent impulse up to `staticFriction` times the normal impulse. Outside that bound the sliding cap uses `friction`. Set `staticFriction: null` to follow sliding friction. Coefficients and rolling lengths are nonnegative up to 10000, restitution is at most 1, and surface speed components have magnitude at most 10^12. Static friction must cover sliding friction.

The default mix uses geometric mean for both friction coefficients and maximum for restitution and rolling resistance. Set `frictionCombine`, `restitutionCombine` or `rollingCombine` to override. Explicit rules take precedence in ascending order `geometricMean`, `average`, `min`, `max`. The discrete contact modifier runs last. Changing its friction replaces both friction coefficients. Bullet sweeps use the impacting pair's mixed restitution. Contact callbacks and friction use the discrete manifold.

## Planar character movement

The character drives one kinematic movement component from the world's existing fixed tick. `KinematicMovementComponent.skinWidth` is a separation margin in pixels. The automatic margin shrinks for small bodies. The ground probe reaches twenty margins, enough to cover grazing backoff. The character sweeps initial overlap corrections before translating, and carries tangential surface velocity into a launch or a walk off an edge. Set `pushForce` on `CharacterMovementComponent` for one capped sideways impulse against a blocking dynamic body per tick. Its default is zero. This impulse does not move the character through the obstacle.

## Planar queries

`queryPoint`, `queryAabb`, `overlapShape`, `rayCast` and `rayCastAll` include sensors unless the filter sets `includeSensors: false`. Use `shapeCast` or `shapeCastAll` for translation at fixed orientation against the current poses. Shape casts ignore sensors by default and top-level `includeSensors` takes precedence over the filter. Cast hits own their normals and borrow collider and body references. Shape casts report a chain at most once. Earlier hits come first, with ties resolved by deepest starting overlap and then collider ID. Recursive `forEachAabbHit` calls throw. Other query methods can run in its callback.

## Planar mechanisms

The 2D world uses pixels with positive Y down. `GenericJoint` takes `bodyA`, `bodyB`, optional body-local `anchorA` and `anchorB`, local frame angles `frameA` and `frameB`, and `axes` with optional `x`, `y` and `angle` entries. B's frame initially aligns with A unless supplied. Use `'free'` (default), `'locked'` (zero), or an object with optional `min`, `max` and `drive`. Drive targets use pixels or unwrapped radians. Call `setAxisDrive('angle', { position: 1, stiffness: 10, damping: 3, maxForce: 100 })` for an implicit angular drive. The cap is torque for angular motion. Pass `null` to release.

`GearJoint` couples two body angles relative to the world, keeping `angleA + ratio * angleB` at its creation value. A positive ratio gives opposite directions. Add bearings separately to hold the shaft centers. `PulleyJoint` routes a tension-only cable through two fixed world points `guideA` and `guideB`. Its maximum length is the first anchor-to-guide distance plus `ratio` times the second, captured on construction unless `length` is supplied. The anchors are body-local. Use a positive ratio and length and keep the legs away from zero length, where their direction is undefined. These joints have two registered endpoints. The supports are fixed in the world.

Set `breakForce` or `breakTorque` on a 2D joint to detach it above the specified load. The world measures the linear and angular momentum changes each dynamic endpoint receives from this joint across warm start, solve and relaxation. It compares the greater magnitude at either end divided by the substep duration. Torque includes moments about the center of mass. Units use mass, pixels and seconds. A fixed-rotation body has no measurable angular response. A bullet clamped after the solver contributes only when a joint transmits its load. Subscribe with `world.onJointBreak.add(event => { ... })`. The joint is already detached and may be registered again from the callback.

## Observe contact response

`world.onContactSolved` emits owned, frozen snapshots of solved discrete manifolds. Its points include incoming relative normal velocity before forces/warm starting, outgoing velocity after restitution, and the final normal/tangent warm-start accumulators. Velocities include angular motion at each contact point. Accumulators are the final substep values, not total impulse over the fixed step. Sensors, disabled/sleeping contacts and CCD-only impacts do not produce these observations.

The [solved contact guide](https://exoridus.github.io/ExoJS/guide/physics/joints-and-dynamics/#observe-solved-contacts) defines units, chain and point identity, exact sampling phases and a scene-owned feedback example. Keep damage, material selection and artistic thresholds in game code.

## Collision-aware movement

`KinematicMovementComponent` moves a kinematic body in a requested direction without passing through colliders: the motion stops at the first obstacle and slides along it. Issue a command every fixed step, from gameplay input or a navigation agent; a step without one leaves the body at rest.

```ts
import { BehaviorComponent, Scene, SystemOrder } from '@codexo/exojs';
import { Container } from '@codexo/exojs/rendering';
import { CircleShape, KinematicMovementComponent, PhysicsBodyComponent, PhysicsWorld } from '@codexo/exojs/physics/2d';

class Drift extends BehaviorComponent {
  public constructor(private readonly movement: KinematicMovementComponent) {
    super();
  }

  public override fixedUpdate(): void {
    this.movement.move({ x: 1, y: 0.25 });
  }
}

export class RoomScene extends Scene {
  override init(): void {
    const world = new PhysicsWorld();
    const hero = new Container();
    hero.addComponent(new PhysicsBodyComponent({ type: 'kinematic', colliders: [{ shape: new CircleShape(16) }] }));
    const movement = hero.addComponent(new KinematicMovementComponent({ maxSpeed: 240 }));

    this.systems.add(world, { order: SystemOrder.Physics });
    hero.addComponent(new Drift(movement));
    this.addChild(hero);
  }
}
```

Use `moveVelocity(velocity, distance?)` to issue a command in world units per second independent of `maxSpeed`. The same collision and distance constraints apply. Movement uses the same exact translation-only sweep as `world.shapeCast`, which returns the first collider, its distance and surface normal and reports an initial overlap separately.

## Character movement

`CharacterMovementComponent` composes over a `KinematicMovementComponent` for platformer-style movement: gravity, walking along the ground, walkable slopes, small steps, staying on the ground over dips, one-way platforms and moving platforms. The movement stays the only thing that moves the body; while the character is enabled it issues the movement's commands. When a jump is allowed is the game's decision, made from `grounded` and the other reported contact state.

```ts
import { ActionMap, AxisAction, ButtonAction, Keyboard } from '@codexo/exojs/input';
import { BehaviorComponent, Scene, SystemOrder } from '@codexo/exojs';
import { Container } from '@codexo/exojs/rendering';
import {
  CapsuleShape,
  CharacterMovementComponent,
  KinematicMovementComponent,
  PhysicsBodyComponent,
  PhysicsWorld,
} from '@codexo/exojs/physics/2d';

const controls = new ActionMap({
  walk: new AxisAction({ negative: Keyboard.A, positive: Keyboard.D }),
  jump: new ButtonAction(Keyboard.Space),
});

class Controls extends BehaviorComponent {
  public constructor(private readonly character: CharacterMovementComponent) {
    super();
  }

  public override fixedUpdate(): void {
    this.character.move(controls.walk.value);

    // `tick` hands each press to exactly one fixed step, however many steps a frame runs.
    if (controls.jump.tick.pressed && this.character.grounded) {
      this.character.launch({ x: 0, y: -520 });
    }
  }
}

export class LevelScene extends Scene {
  override init(): void {
    const world = new PhysicsWorld();
    const hero = new Container();
    hero.addComponent(new PhysicsBodyComponent({ type: 'kinematic', colliders: [{ shape: new CapsuleShape(0, -12, 0, 12, 8) }] }));
    hero.addComponent(new KinematicMovementComponent({ maxSpeed: 240 }));
    const character = hero.addComponent(new CharacterMovementComponent({ gravity: 1600, maxStepHeight: 8 }));

    this.systems.add(world, { order: SystemOrder.Physics });
    this.inputs.attach(controls);
    hero.addComponent(new Controls(character));
    this.addChild(hero);
  }
}
```

## Collider placement

`Collider.boxFromBounds(node)` snapshots local geometry and positive local scale into a box relative to the node's pivot. A circle needs an explicit radius and optional body-local offset. Supply several colliders to build compound geometry. If art, scale or origin changes later, update physics by replacing the affected collider explicitly.

Bindings compensate for translated and rotated parents, including retained groups. They require a rigid parent world transform and a node with zero shear and positive finite visual scale. If those conditions are violated at runtime, presentation pauses with a diagnostic until the transform is repaired. Keep physics-driven ancestors in the same world for parent-first synchronization.

## Important boundaries

A world registered in `scene.systems` consumes the application's fixed step and pauses with the scene. A world registered in `app.systems` runs before scene code and keeps stepping while scenes are paused. Manual stepping throws while registered.

Use `interpolation: true` to present bound nodes using the host frame fraction. For standalone scheduling, call `world.step(clock.fixedDelta)` once per tick returned by `TimeStepper.advance(delta)`, then `world.interpolate(clock.alpha)`. Reset both the clock and interpolation history after a pause.

Physics angles use radians and clockwise-positive screen rotation. Scene-node rotation uses degrees with the opposite screen sign; the built-in binding performs the conversion. Interpolation affects bound-node presentation, not the number of collision steps.

Continuous collision covers supported translational shape casts, not unrestricted rotational sweeping. Boundary-only geometry is not a solid dynamic mass. Fixed timesteps do not promise cross-build or cross-machine lockstep determinism, and performance depends on the actual contacts, shapes, and workload.

For tilemap collision, use [`@codexo/exojs/tilemap/physics`](https://github.com/Exoridus/ExoJS/tree/next/packages/exojs-tilemap-physics). For diagnostic drawing, use the package's `@codexo/exojs/debug` entry point.

## Documentation

[Physics guide](https://exoridus.github.io/ExoJS/guide/physics/physics-basics/) · [Joints and contact behavior](https://exoridus.github.io/ExoJS/guide/physics/joints-and-dynamics/) · [PhysicsWorld API](https://exoridus.github.io/ExoJS/api/physics-world/) · [Drag and Throw playground](https://exoridus.github.io/ExoJS/playground/examples/physics/sprite-follows-body/) · [Kinematic Movement playground](https://exoridus.github.io/ExoJS/playground/examples/physics/kinematic-movement/) · [Character movement guide](https://exoridus.github.io/ExoJS/guide/physics/character-movement/) · [Character Movement playground](https://exoridus.github.io/ExoJS/playground/examples/physics/character-movement/)

## Native 3D rigid bodies

Import `PhysicsWorld3D` and `PhysicsBinding3D` from `@codexo/exojs/physics/3d`. The simulation runs synchronously in one JavaScript realm and needs no renderer, engine singleton or binary initialization. The optional projected overlay lives at `@codexo/exojs/debug/physics/3d`. The 2D entry has no dependency on either entry.

### Ownership and time

Construct a `PhysicsBody3D` independently, then register it with `world.add(body)`. Provide a single `shape` or a nonempty array of unowned `Collider3D` instances. The first collider is primary and lives as long as its body. Reuse immutable shapes across bodies, giving each body its own colliders.

`world.remove(body)` detaches the body and its joints. Register the body in the same or another world, then add its joints again after both endpoints have joined. Re-registration preserves object identity and assigns fresh world-local IDs. Keep object references across structural changes. Deactivation suspends simulation and removes query visibility while retaining the pose and velocities. A reactivated body starts a new contact lifetime. `body.destroy()` is permanent and idempotent. Destroying a world destroys its registered bodies.

Use exactly one clock. Add the world as a system to the scene or application to follow its fixed updates. Registry removal detaches the world and resets interpolation history. Registry teardown destroys registered worlds. Calling `step(seconds)` on a registered world throws. For custom ordering, call `step(seconds)` once from the scene's `fixedUpdate` on an unregistered world. Present bound nodes with `binding.sync(app.frameAlpha)` in `update`.

For standalone variable frames use `TimeStepper` from `@codexo/exojs/physics/2d`. Run `world.step(clock.fixedDelta)` once per tick returned by `clock.advance(delta)`, then `binding.sync(clock.alpha)`. After a pause, clear any partial tick with `clock.reset()` and collapse the old poses with `world.resetInterpolation()`. A change in step duration invalidates warm starts.

A binding borrows a body and a unit-scale spatial node. Dynamic poses flow to the scene through `sync(alpha)`. Explicit `teleport` resets both interpolation endpoints and preserves velocity. Use `syncToPhysics()` for author-controlled kinematic targets and static relocation. A target moves the center of mass linearly and follows the shortest rotation over the next fixed step. A velocity-driven kinematic keeps moving until given a new velocity or target. The parent chain must be rigid with unit scale. A bound node must have zero origin. Size meshes in geometry or child transforms. Detaching or reparenting a node leaves the simulation intact. Release the binding before destroying either participant.

### Contacts and queries

Lengths use meters, mass uses kilograms, and angles use radians. The body pose describes its frame. The collider offset and rotation are local to it. Linear velocities, applied forces and impulses refer to the combined center of mass. Optional application points use world coordinates. Force and torque accumulators last one fixed tick. Solid pairs require a dynamic participant. Sensors also detect kinematics. Two static bodies are never paired. Both layer masks must match unless the colliders share a nonzero signed 32-bit group. Positive groups bypass mask tests and negative groups suppress the pair. Joint exclusions still apply. Use `collider.setFilter({ layer, mask, group })` to update any subset. Queries see the edit immediately and contact transitions follow on the next collision pass.

`body.setMaterial` and the body constructor take the same material properties as in 2D with lengths in meters and world surface velocity in m/s. All colliders of one body share the material. The two tangential directions share a friction disk at the patch center. This approximates the distribution of friction across the patch. `torsionalFriction` caps spin torque by the sum of each normal load times its tangent radius times the coefficient. A single point has no spin resistance. The default follows mixed sliding friction. An explicit coefficient on either side uses geometric mean with the other coefficient (or its friction) unless `torsionCombine` overrides it. Rolling resistance caps the magnitude of the two perpendicular torque components together, including at a single point. Both caps apply to accumulated impulses within the substep.

Supply `contactModifier` in the 3D world options for synchronous, per-patch coefficient overrides. The callback receives IDs, normal and point count with the current mixed coefficients. It runs on confirmed active solid manifolds and impacts, potentially several times per tick. No callbacks for triggers or speculative gaps. It must leave static friction at least as large as sliding friction. World mutations and nested queries during the callback throw. If the callback throws or returns invalid coefficients the patch uses the mixed values. The tick completes and the first error is rethrown after event dispatch. A modifier can request bounce, so speculative stopping is disabled for these worlds.

A collision pass runs at the start of every substep. Pair transitions are queued in detection order, with the smaller ID first. A pair can enter and leave during one tick. Sleeping preserves contacts and triggers. The final sleeping pose is checked once more on the next tick. Listeners run synchronously after the fixed tick. The batch is historical. Mutations from listeners immediately affect queries and queue any removal exits for the next dispatch. Avoid recursively stepping the world. Destroying the world cancels pending delivery. Contact visitors borrow the last solver witnesses and must not mutate the simulation.

Queries see current active poses, including sleepers. AABB queries return tight world-bound overlaps. Shape queries refine these against each collider. Both can overwrite a caller array. Ray distances are measured along a normalized direction. Starting inside a solid gives a zero-distance hit with the opposite direction as normal. Multi-hit results are ordered by distance then ID. Hits own their point and normal and borrow the body.

### Numerical envelope

Separate height-balanced AABB trees index static and movable shapes. Loose leaf bounds amortize reinsertion. Every candidate passes a tight test. Sphere and capsule contacts use center segments. Segment-to-box distance minimizes each piece of the squared distance between slab crossings. Oriented boxes use the 15 separating axes, face clipping and edge witnesses. Manifolds keep up to four contacts, matching nearby witnesses between substeps when the normal stays coherent.

The solver warm-starts each substep, solves soft penetration bias, integrates and relaxes contact velocities. Articulations and large mass ratios isolate penetration recovery in bounded pseudo-velocities. Restitution uses the larger coefficient above the threshold, with approach speed sampled before external loads and impulses applied at the impact pose. Friction uses the geometric mean coefficient. Two coupled tangent impulses at the manifold center share a Coulomb disk. Multi-point patches also resist spin according to the loaded contact radii.

Semi-implicit Euler advances the mass center. Isotropic rotation and axisymmetric free precession use exact flows. General inertia uses symmetric principal-axis splitting with bounded subdivision. Extremely fast or ill-conditioned rotation can exceed the subdivision budget. In that case the solver retains precession about angular momentum and loses phase accuracy. Active connectivity is rebuilt by union-find each tick. Wake propagation follows persistent solid edges and never crosses a shared static floor or trigger.

The default `ccd: 'discrete'` mode can trigger automatic sweeps when linear or angular travel is large relative to nearby features. If the solver cannot establish safe progress within the substep budget, a kinematic body can stop short of its `setTarget` pose. The pending target is cleared. Check the resulting pose before issuing the next target.

Thin or fast objects can still tunnel. Increase the substep rate and keep displacement small relative to the smallest feature. The default 1 mm penetration allowance and 3 m/s correction target suit meter-scale gameplay. Very small features, extreme mass ratios and deep initial overlap can require rescaling, more iterations or better initial placement. World-state arithmetic uses JavaScript doubles. Scene presentation and the graphics backend may have less precision. Deterministic replay assumes the same build, JavaScript engine, ordered creation, mutations and fixed ticks. Cross-engine bit identity, asynchronous query snapshots and asynchronous mutation are outside this contract.

### Solver quality

`new PhysicsWorld3D({ quality: 'balanced' })` selects a convergence policy. Use `world.setQuality(...)` to change it during playback. Each policy keeps the configured collision substeps and nominal iteration budget. Deep penetration uses the full budget. The policies differ in when a settled group of constraints may stop iterating.

| Quality               | Convergence policy                                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `precision` (default) | Reproduces the established solver. At 12 or more iterations, checks the active solve after eight iterations and every four thereafter.                             |
| `balanced`            | Checks each connected set of dynamic bodies every four iterations. Joint and contact residual limits are 0.00001 and 0.000001 respectively.                        |
| `performance`         | Checks each connected set every two iterations. The respective limits are 0.0001 and 0.00001. Use when larger residuals are acceptable.                            |
| Custom object         | Set `checkInterval`, `jointTolerance` and `contactTolerance` explicitly. For example, `{ checkInterval: 3, jointTolerance: 0.00001, contactTolerance: 0.000001 }`. |

A shared floor or kinematic anchor can support several independent groups. A dynamic contact or joint joins their budgets for that solve. Changing quality preserves accumulated impulses and sleeping bodies. Use `iterations` for the maximum effort available to difficult constraints and `substeps` for collision sampling. Enable `profile: true` to collect phase times in `world.metrics`. The Ragdoll Lab's Quality control cycles the three presets on the same live simulation.

Choose `balanced` for multiple independently settling ragdolls or chains. It can stop work on a quiet group while a driven neighbor continues solving. A single long, tightly coupled chain may run faster at `precision` because checking convergence adds work. Use `performance` when the application tolerates changes in contact timing and joint trajectories. For deterministic replay, reproduce the quality setting and the simulation step of each change.

### Cooked convex solids

Call `createConvexHull3D(points)` outside the simulation loop and share its immutable result as a shape. The constructor accepts 4 to 65,536 finite points. It rejects flat, singular or ill-conditioned solids and more than 256 final vertices. For predictable costs, use small proxies. Incremental horizon construction merges planar facets, validates the closed edge loops and integrates volume and centroidal inertia over tetrahedra. Vertices are relative to the center of mass. Pass `offset: shape.center` for points authored in the body frame, or rotate the offset too when rotating the input about its original origin.

Polyhedral contacts use face normals and edge cross products, with additional closest-feature axes for rounded shapes. Clipping retains up to four witnesses. Worst-case work grows with the product of the edge counts times the combined vertex count. Primitive pairs keep their specialized tests.

### Compound editing

Use `body.addCollider({ shape, offset, localRotation, mass })` to attach a child. Each child has independent layers, mask and sensor state, and a negative world-unique ID. Child mass defaults to 1 kg for a solid and zero for a sensor. The primary contributes the original body mass. Overlapping parts are additive. Material and motion are body properties. The primary is `body.collider`. Call `child.destroy()` to remove another part. Re-read `body.colliders` after edits. Contact transitions and ray hits identify the participating colliders. An overlap returns each matching body once. The tree indexes a single aggregate bound, so keep assemblies compact.

The body origin and rigid velocity field are preserved when the mass distribution changes. `body.centerOfMass` gives its current world center. Re-read it after edits. Each tensor is rotated to the body frame, shifted to the combined center by the parallel-axis theorem and diagonalized. Hulls and composites with principal moment ratio above 10¹² are outside the numerical envelope. An invalid edit leaves the previous assembly intact.

### Static surfaces and sweeps

Use `createTriangleMesh3D({ vertices, indices })` for indexed XYZ triangles or `cookGeometry3D(geometry)` to copy a spatial primitive's interleaved rest positions and indices. The latter works on imported geometry without depending on physics metadata. Pass an affine transform to bake scale and placement, or place a local result with the matching rigid pose. Cook once per shared geometry. Source buffers and rendering resources can be released independently. Open boundaries are allowed. Use shared vertex indices and opposite edge directions on adjacent triangles. Duplicate seams, self-intersections and arbitrary non-manifold input are outside the contract.

`createHeightfield3D({ columns, rows, heights, spacingX, spacingZ })` indexes samples as `z * columns + x`, with local Y up. The diagonal joins the +X and +Z corners. An implicit grid narrows the cells to visit. Meshes use a local bounding volume hierarchy. Both surfaces are two-sided, have zero thickness and must be the only collider on a static body. Surface pairs are ignored. Flat shared edges suppress lateral seam contacts. Sharp creases can yield several independent normal patches.

`world.castShape(query, translation, filter, out)` sweeps a solid at fixed orientation, returning the first obstacle with its outward normal, a representative witness and a fraction of the full displacement. Pass a previous result to reuse its vectors. Touching or penetrating starts hit at zero with a nonnegative depth. Use `ignoreSeparating` to skip touching starts moving out or along the contact. Filters accept `excludeBody`, `includeSensors` (default true), `mask`, an optional reciprocal `layer` and a signed `group`. Queries use the current poses, including for moving bodies. `castShapeAll` and `raycastAll` return one independently owned result per matching collider in travel order. Deeper starting overlaps win cast ties, then lower body and collider IDs. Each candidate advances along successive separating planes, up to 48 refinements with a 1 nm gap tolerance. Tangencies, very large translations and ill-conditioned geometry can exceed this precision or iteration limit. Rays return the closest triangle per surface.

### Continuous spheres

Use `ccd: 'static'` for a single dynamic solid sphere. Its spin does not change the swept volume. After the discrete solve it sweeps the remaining displacement against static solids, resolves a witness at impact using the contact solver, and continues with the new velocity. The impact limit is eight per substep. Any excess travel is discarded. The position update includes split correction until the first hit. Repeated hits on the same collider in one substep form a single event pair. Exit is determined on the next collision pass.

The ordinary solver handles initial overlap. The cast limits above also apply to CCD. Moving or sleeping dynamic targets, kinematic geometry and sensors still use discrete contacts. This mode does not sweep rotating boxes, compound movers or convex movers.

### Joints

Construct a joint with two distinct bodies, then call `world.addJoint(joint)` after adding both bodies to the same world. At least one endpoint must be dynamic. Local anchors default to the body origins, including when those differ from the centers of mass. A `SphericalJoint3D` brings the anchors together. A `WeldJoint3D` also preserves the initial relative rotation. A `DistanceJoint3D` holds the initial anchor separation or the requested length. A `SpringJoint3D` uses the same rest length with frequency in Hz and damping ratio (default 1). Its implicit scalar constraint scales stiffness and damping by the effective mass. At zero rest length each Cartesian axis is constrained separately.

Hinges (`RevoluteJoint3D`) and sliders (`PrismaticJoint3D`) take an axis local to A. A hinge measures twist about that axis relative to the initial orientation, unwrapping the nearest turn at each substep. Keep relative rotations below π per substep, including pose edits. A slider measures the signed anchor separation and locks relative rotation. Set optional min and max in radians or meters. Use `joint.setMotor(speed, maxForce)` for speed control with a torque or force cap, and zero effort to release. Drives track speed within the available impulse and limit constraints. Rigid joints and stops retain matched support impulses. Motors and springs reuse 80% of the previous impulse to damp alternating errors. High ratios, long chains and large timesteps can need more iterations or substeps.

For a rope, pass `maxLength` to `DistanceJoint3D`. Add `minLength` for a lower stop. The anchors move freely inside the interval. Missing bounds default to zero and infinity. Equal bounds give a rigid distance. Supplying `length` with either bound throws. An initially coincident pair uses the world X axis for lower-stop recovery until the separation defines a direction.

`GearJoint3D` holds the sum of shaft A's twist and `ratio` times shaft B's twist relative to their creation poses. Supply nonzero world-space `axisA` and `axisB`, a signed ratio with magnitude at least 1e-12 and separate bearings. Positive ratios counter-rotate. Keep each shaft aligned to its bearing and rotate less than pi per substep. Turning a shaft end over end makes its twist undefined.

`PulleyJoint3D` uses body-local anchors and two fixed world guides `guideA` and `guideB`. It limits the first leg length plus `ratio` times the second to `length` meters, defaulting to the initial weighted length. Both length and ratio must be at least 1e-12. The default ratio is one. Slack releases the cable. Keep the anchors away from their guides, where the cable direction is undefined. The cable constrains its endpoints and has no collision geometry. Both mechanisms use two bodies with world-fixed supports. Break thresholds apply to the more heavily loaded shaft or leg.

`PlanarJoint3D` permits motion in frame A's XY plane and rotation about Z. `CylindricalJoint3D` permits translation and rotation along Z. `UniversalJoint3D` holds the anchors together and keeps A's X axis perpendicular to B's Y axis. Supply `frameA` and `frameB` as local orientation quaternions. A defaults to identity and B defaults to initial alignment with A.

```ts
import { GenericJoint3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';

const world = new PhysicsWorld3D();
const a = world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.1 } }));
const b = world.add(new PhysicsBody3D({ shape: { type: 'sphere', radius: 0.1 }, position: { x: 0.3, y: 0, z: 0 } }));
const slide = world.addJoint(
  new GenericJoint3D({
    a,
    b,
    axes: {
      x: { min: -0.5, max: 1 },
      y: 'locked',
      z: 'locked',
      rx: 'locked',
      ry: 'locked',
      rz: 'free',
    },
  }),
);
slide.setAxisDrive('x', { position: 0.8, stiffness: 300, damping: 20, maxForce: 50 });
```

In `GenericJoint3D`, unspecified coordinates are free. Locks hold zero and equal bounds hold their common value. Translation is the anchor difference in A's frame. The angular coordinates are the components of the shortest rotation vector from frame A to B expressed in A. The three components are coupled and have a combined length at most pi. Avoid targets across the half-turn branch cut when using multiple angular axes. With just one unlocked rotation, the solver tracks its nearest turn continuously until a teleport or detachment. Keep each substep below a half turn. Pass `null` to `setAxisDrive` to release one drive while retaining the stops.

On a hinge or slider, `joint.setDrive({ position, velocity: 0, stiffness: 120, damping: 12, maxForce: 30 })` copies a target and replaces the speed motor. Supply the desired end position and speed in radians and rad/s or meters and m/s. Stiffness multiplies position error and damping multiplies speed error. The solver evaluates both implicitly and caps the total impulse per substep at `maxForce * h` (N s or N m s). Set both gains or the cap to zero to release. Calling `setMotor` replaces this drive. A stationary target with positive stiffness keeps the connected bodies awake. Large timesteps can still underresolve nonlinear motion.

An open chain of spherical joints hanging from a static anchor can use a coupled velocity correction before the usual iterations. This applies when the dynamic bodies have isotropic inertia and the terminal body weighs at least 100 times as much as the lightest preceding link. Under high tension the solver damps fast relative bending while preserving axial spin and pair angular momentum. Use smaller substeps to resolve fast oscillations. Branches, loops and other joint types use the usual local blocks.

A cone-twist joint holds the anchors together and allows the axis to tip in any direction by up to `swing` radians (0 to pi). Supply a nonzero `axis` local to A. The joint captures the matching direction in B and zero twist from the initial relative orientation. The example below allows 60 degrees of swing and asymmetric axial twist. Set each anchor in its body's local coordinates so they coincide at creation.

```ts
import { BodyType } from '@codexo/exojs/physics';
import { BoxShape3D, CapsuleShape3D, Collider3D, ConeTwistJoint3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';

const world = new PhysicsWorld3D();
const torso = world.add(
  new PhysicsBody3D({
    type: BodyType.Static,
    colliders: [new Collider3D({ shape: new BoxShape3D({ x: 0.195, y: 0.205, z: 0.115 }) })],
  }),
);
const arm = world.add(
  new PhysicsBody3D({
    shape: new CapsuleShape3D(0.068, 0.117),
    position: { x: 0.28, y: -0.005, z: 0 },
    mass: 2.6,
  }),
);

world.addJoint(
  new ConeTwistJoint3D({
    a: torso,
    b: arm,
    anchorA: { x: 0.22, y: 0.14, z: 0 },
    anchorB: { x: -0.06, y: 0.145, z: 0 },
    axis: { x: 0, y: -1, z: 0 },
    swing: Math.PI / 3,
    min: -0.4,
    max: 0.8,
  }),
);
```

For asymmetric swing use `swing: { direction: { x: 1, y: 0, z: 0 }, positive: 0.6, negative: 0.3, sidePositive: 0.4, sideNegative: 0.2 }` with an axis such as local Z. The first direction is projected perpendicular to the joint axis in A's frame. The second is the axis crossed with that direction. Limits describe deflection towards each direction. Omitted negative limits mirror the corresponding positive values. Each half-angle must be between 0.00001 and pi/2 - 0.00001 radians. For B's unit axis in this basis, the coupled stop is `hypot(x / tan(first), y / tan(side)) <= z` using the respective signed quadrant's angles. Behind the equator the split correction follows the current meridian. The projected overlay draws the actual rim. Use the scalar swing form for a locked or obtuse circular cone.

Twist is the signed rotation remaining after removing the shortest swing. Each optional stop is in [-pi, pi] and the lower stop must not exceed the upper. Omit both for free twist. With two stops, the solver uses the turn centered on their midpoint. With a single stop inside a cone narrower than pi, it follows the nearest turn, so keep twist changes below pi per substep. A teleport or a change in endpoint activity restarts tracking from the pose relative to the creation frame.

Zero swing acts like an undriven hinge. At pi the swing stop is disabled. For a single stop on a fully open cone, or during recovery past the midpoint toward opposition outside a bounded cone, the solver uses the principal twist in (-pi, pi]. Motion around the antipode can wind that coordinate without a full axial turn, so there is no continuous turn count for an open cone. Twist is undefined when the axes oppose each other. The solver suspends twist rows while cos(half the swing angle) is below 1e-5 and restarts from the current pose on exit. Like other velocity constraints, limits can overshoot under impact or with too few iterations.

The [Ragdoll Lab](https://exoridus.github.io/ExoJS/playground/examples/spatial/ragdoll-lab/) combines seven sockets and four hinges per mannequin. Flex toggles the orange mannequin's knee and elbow drives. Release starts passive motion from rest, Impact drives the pair together, and Reset rebuilds the standing pose. Enable `PhysicsDebug3D.drawCones` to see the swing rim in cyan, twist interval in amber and moving axis and twist pointer in white. The arc shows one turn. Use binding alpha 1 to match the overlay.

Connected bodies skip mutual contacts and sensors unless every joint between them specifies `collideConnected: true`. Disabling an endpoint suspends the joint. Destroying an endpoint destroys its joints. Use `world.removeJoint(joint)` to disconnect for later reuse or `joint.destroy()` to dispose of it. Active joint rows participate in the same impulse iterations and wake graph as contacts.

Set `breakForce` (N) or `breakTorque` (N m) to detach a 3D joint after a substep exceeds either threshold. Each load is the magnitude of the net physical row impulses divided by the nominal substep duration. Linear rows contribute force. Angular rows contribute direct torque, excluding moments of pivot forces. The sum includes the final warm-started reaction once, drives, stops and confirmed impact reactions. It excludes split recovery, positional projection and numerical bending damping. Shorter substeps can produce larger loads for the same impact impulse.

`world.onJointBreak(({ joint, force, torque }) => { ... })` returns an unsubscribe function. The world dispatches one event per broken attachment after the outer step, before contact callbacks. The joint remains live. Reattach it with `world.addJoint(joint)` when both endpoints belong to the world. Explicit removal and destruction produce no break event.

### Capsule movement

Create a `CharacterController3D` with its world, radius, halfHeight and center position. Once per fixed tick, step the world and call `move(displacement, seconds)` including vertical travel and the same tick duration. Read position, grounded, groundBody, groundNormal and ceiling afterward. The controller borrows the world and owns no scene node or rigid body. Teleport clears support. Apply input, gravity and jumps in game code. No character-to-character collisions or trigger events are generated by this query helper.

An upright capsule follows the support's lower-cap reference point, including rotation, and adds tangential conveyor motion. Refiltering, removing or teleporting a support invalidates the old ride. Upward intent skips ground snap. Read `velocity` for actual displacement per second and `supportVelocity` for requested support transport, including the departure tick. For momentum inheritance copy the latter into your airborne velocity for subsequent ticks. Do not apply it twice on departure.

Skin defaults to 0.00002 times radius with a 0.1 micrometer floor. Override `skinWidth` up to one tenth of the radius. Ground snap defaults to one sixth of the radius. The controller sweeps and projects the remaining intent against up to eight obstacles, supports walkable slopes and allows downhill slip on steeper ones. Step height and ground snap are in meters, maximum slope is in radians. A short leading-edge support test bridges the lip of a stair. Small bevels can also be walkable by the slope test. Even stationary moves try to separate initial overlaps. Recovery sweeps the correction against other obstacles, using `ignoreDepartingOverlap` for outward or tangential starts. A blocking obstacle sets `stuck`. Moving geometry can crush a capsule when the remaining space is too small. The application must handle those situations. Dynamic pushing applies one horizontal impulse per tick up to pushForce times the fixed interval, without two-way rigid-body coupling.

The [Transfer Station](https://exoridus.github.io/ExoJS/playground/examples/spatial/transfer-station/) carries a controller and a dynamic crate on a reversing belt. One driven hinge swings the closed four-bar linkage. Use Jump to leave the moving platform, Reload to replace both loads and Geometry to see the rigid colliders. The controller uses queries and has no collider in the debug view.

### Traversal and contact placement

[Sunbreak Pass](../../examples/spatial/sunbreak.ts) combines a fixed-clock motion track, a masked shoulder layer, controller movement and post-animation contact locks. Run the course automatically or press M for manual mode and tap or press E at each obstacle. D toggles walking, X releases an action, R restarts and Space pauses. While paused, tap or press I to compare poses. T or a tap at the top shows the contact points, timing and gestures. With diagnostics open, tap the left or right edge to choose a ledge. Tap the bottom to cancel an action or try an out-of-range target when idle. Use 1 and 2 for the low and high ledges, 3 for a rejected target. C switches camera projection.

```ts
import { CharacterController3D, CharacterTraversal3D, type PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { type Node3D } from '@codexo/exojs/spatial';
import { Vector3 } from '@codexo/exojs/math';
import { RootMotion3D, TwoBoneIk3D } from '@codexo/exojs/animation/3d';

function makeClimber(world: PhysicsWorld3D, visual: Node3D, root: Node3D, shoulder: Node3D, elbow: Node3D, hand: Node3D) {
  const body = new CharacterController3D(world, { radius: 0.23, halfHeight: 0.66, stepHeight: 0.22, position: new Vector3(0, 0.89, 0) });
  const actions = new CharacterTraversal3D(body, {
    distance: 2.5,
    drop: 1,
    jumpHeight: 0.8,
    vaultHeight: 1,
    mantleHeight: 2.3,
    hangHeight: 1.8,
    reach: 0.85,
    clearance: 0.06,
  });
  const motion = new RootMotion3D(root);
  const arm = new TwoBoneIk3D(shoulder, elbow, hand);
  const intent = new Vector3();
  let verticalSpeed = 0;

  return {
    actions,
    tick(dt: number, evaluate: () => void, pole: Vector3, wrap: Vector3, gripWeight: number) {
      const travel = motion.sample(evaluate, wrap);
      if (actions.active) {
        actions.step(dt);
        verticalSpeed = 0;
      } else {
        verticalSpeed = (body.grounded ? 0 : verticalSpeed) - 9.81 * dt;
        intent.set(travel.x, verticalSpeed * dt, travel.z);
        body.move(intent, dt);
      }
      visual.position.copy(body.position);
      visual.position.y -= body.centerHeight;
      const grip = actions.active?.grip;
      if (grip) arm.solve({ target: grip, pole, weight: gripWeight, maxBend: 2.6 });
    },
  };
}
```

1. Step the shared world once. Start from support. Supply a desired world foot point to `actions.detect('grab', exit)` for a preview or `actions.start('grab', exit, 1.5)` to probe and acquire the controller. A grab holds at 30% until `climb()` or `cancel()`. Other choices are `step`, `jump`, `vault` and `mantle`. Ordinary walking already resolves small steps.
2. Evaluate the native controller once inside the callback, including blends and masks. Restore any unanimated procedural joints from FK each tick. Use a dedicated translation joint below an unparented visual root. Pass zero for wrap displacement except on loop boundaries, where the callback fills the vector with the net signed local cycle translation. After evaluating a seek call `motion.reset()`. Do not register this manually sampled controller for automatic updates. In-place clips or no clips can supply a gameplay displacement directly.
3. Give one owner the move. The example uses horizontal root displacement while walking and discards it during traversal. A blocked move consumes the sample. Resume gravity on the next tick after cancellation or failure. Use at least eight fixed ticks per action. A coarser tick fails before movement. The capsule sweeps a 24-segment preview and checks each actual displacement. A moving or invalidated contact cancels the action. Reacquire from support. An overhang, a blocking ceiling or an unsupported exit can reject a route.
4. Copy the resolved body pose, then solve limbs in world space before palette preparation. The lip is a central contact. Offset and probe individual grips for the rig, and fade locks over their contact windows. The optional hang position refers to the capsule center. The solver uses three consecutive joints with zero joint origins and uniform absolute ancestor scale. Pole and target are world points. Bend limits are radians from straight at full weight. The returned distance includes residual reach error. End rotation, if supplied, is local. All nodes and controllers are borrowed.

For a navigation agent with the Navigation II handler API, pass `new NavigationActions<NavigationLink3D>({ gap: actions.handler('jump', 0.8), ladder: actions.handler('grab', 1.5) })` as its actions. The keys match authored link kinds. The agent schedules movement instead of the movement block above. Grab handlers continue automatically. Link permissions, destination tolerance and timeout stay with the agent.

These are kinematic trajectories for an upright capsule, with a forward face probe at the sole and a downward lip probe on the same body. They assume an accessible face, a walkable top and known approximate exit height. Individual hands, feet and clothing are visual contacts. They do not collide, exert forces or solve coupled whole-body balance. Root rotation and gameplay steering remain application-controlled.

#### Authoring contacts

Keep seconds alongside the original clip. Each named slot can repeat with non-overlapping windows. Split across a loop seam with separate release and entry ramps. Use the actual wrapped clip time (including playback speed), not render time. Supply the pass weight separately for a masked layer's influence.

```ts
import { type Node3D } from '@codexo/exojs/spatial';
import { Vector3 } from '@codexo/exojs/math';
import { LimbAnchor3D, PoseModifierStack3D, TwoBoneIk3D } from '@codexo/exojs/animation/3d';

export function makeGrip(arm: Node3D, elbow: Node3D, hand: Node3D, rail: Node3D) {
  const windows = [{ slot: 'left', begin: 0.1, hold: 0.23, release: 0.4, end: 0.56 }];
  const grip = new LimbAnchor3D('left', new TwoBoneIk3D(arm, elbow, hand), windows);
  grip.bind({ frame: rail, point: new Vector3(0, 0.04, 0.18), maxBend: 2.8 });
  const stack = new PoseModifierStack3D([arm, elbow, hand], [{ stage: 'contact', modifier: grip }]);
  return { stack, grip };
}
```

Omit `frame` for a copied world point. The optional pole is a borrowed world point and the end quaternion is local to the solved parent. Destroying the frame clears the binding on evaluation. Call `grip.bind(null)` on logical invalidation. An unreachable limb stops at its bend limit. Inspect `grip.residual` in world units during the hold and cancel if critical.

Use one stack per model. Include all modified joints, excluding the moving body and extracted root. Call `stack.evaluate(clipTime, dt, sampleAndMove)` once per fixed tick. Inside the callback sample native layers, resolve movement once and align the model as above. The stack restores the previous unmodified local translations and rotations first. Reauthor procedural FK there. Scale and morph channels stay with the native target. Pose passes run first, followed by optional inertia, contact passes and finish passes in declaration order within each stage. A modifier must respect its supplied weight and only edit owned joints. Avoid moving a solved chain or its ancestors afterwards. Prepare skeleton, palette and atlas only after the stack returns.

Keep ordinary crossfades in the controller. Before an abrupt clip switch or cancellation use `stack.transition(0.16)` and unbind outgoing contacts. This extrapolates the last two local poses with bounded travel and smooth decay into incoming FK, even on a second interruption. Incoming contacts take priority. For a discontinuous seek or replay call `stack.reset()`, restore any changed procedural defaults and rebaseline root motion. Resample paused poses with zero delta and no movement or event advance.

#### Matching a translation track

```ts
import type { CharacterTraversal3D } from '@codexo/exojs/physics/3d';
import type { Node3D } from '@codexo/exojs/spatial';
import type { Vector3 } from '@codexo/exojs/math';
import { MotionWarp3D, type SpatialAnimationClip } from '@codexo/exojs/animation/3d';

export function climbTo(actions: CharacterTraversal3D, clip: SpatialAnimationClip, root: Node3D, index: number, exit: Vector3) {
  const warp = new MotionWarp3D(
    clip,
    index,
    {
      begin: 0.12,
      end: 0.81,
      maxCorrection: 0.35,
      maxCorrectionSpeed: 0.85,
      maxSpeed: 5,
      maxYaw: 0.3,
      maxYawSpeed: 0.7,
    },
    root.parent?.getWorldMatrix(),
  );
  return actions.startWarped('mantle', exit, warp, 0.15);
}
```

Supply the native clip node index of a dedicated translation channel. Keep the parent basis constant during the action. Match one iteration, starting at time zero. Use a continuous track with enough authored clearance. The sampler subtracts the initial key, transforms the displacement by the captured basis and adds a smoothstep correction in clip seconds. The target is the final sample. Motion after the window keeps the remaining authored displacement. Peak correction speed is 1.5 times the correction length divided by window duration. The same bound applies to the optional signed visual yaw delta. The upright collider never tilts. Apply `actions.yawOffset` relative to the starting visual heading, without accumulating it or steering the root track again.

The exit is a world foot point. Traversal probes it, matches the resulting capsule center, checks the corrected path and owns each fixed move. A rejected start returns false. After a successful start call `actions.step(dt)` once per fixed tick. Sample the visual clip at `actions.progress * clip.duration`, strip its translation with `RootMotion3D.reset()` after the seek, then align the model to the resolved body. Keep translation out of crossfades and masks during this action. Use native controller updates instead of seeks if playback events are required, keeping both clocks aligned. Warped grabs play straight through. On cancellation or failure release the slots, resume gravity and acquire a replacement from support. A moving visual grip can use a local frame. Moving collision support invalidates the plan.

For other movement owners, `warp.match(start, destination, yaw)` accepts world points in the same frame and returns null outside correction limits. Its position samples are borrowed absolute proposals. Enforce `maxSpeed` on each displacement, sweep and resolve before publication as traversal does. No extra movement comes from IK. Sunbreak's raw comparison offsets only the visual model while the same checked capsule path runs.

### Imported rest geometry

For an ordinary glTF instance, select the rigid collision meshes from `instance.meshes`. A static snapshot can include the hierarchy's scale, shear and placement. Do that once at load time, before releasing the instance. The transformed coordinates are already in world space.

```ts
import { BodyType } from '@codexo/exojs/physics';
import { cookGeometry3D, PhysicsBody3D, type PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import type { Mesh3D } from '@codexo/exojs/spatial';

export function addStaticMesh(world: PhysicsWorld3D, mesh: Mesh3D) {
  const shape = cookGeometry3D(mesh.geometry, { transform: mesh.getWorldMatrix(), weld: true });
  return world.add(new PhysicsBody3D({ type: BodyType.Static, shape }));
}
```

Welding merges exactly equal positions across duplicated rendering vertices. Use it only where these positions represent one surface. For shared local shapes, omit the transform and cache per geometry identity, version and cook options. Reuse the same shape on several bodies. Convert source units to meters before cooking. Use `cookConvexGeometry3D(geometry, transform)` to fit a solid to the referenced vertices and set its offset to the returned center. Avoid applying a baked transform a second time. Collision snapshots never follow skin, morph or vertex animation. No embedded physics extension is required or interpreted.

## Cloth on the fixed clock

Import `Cloth2D` from `@codexo/exojs/physics/2d` or `Cloth3D` from `@codexo/exojs/physics/3d`. Each object simulates one rectangular sheet. Particle zero is the top left. Columns advance along +X and rows along +Y in pixels in 2D or -Y in meters in 3D. A new spatial sheet faces +Z. Gravity defaults to 980 px/s² or -9.81 m/s². Use one clock. Either register the sheet as a system after the rigid world or call `step(seconds)` once per fixed update and track it for destruction. The sheet has no accumulator.

```ts
import { Mesh } from '@codexo/exojs/rendering';
import { Scene, SystemOrder } from '@codexo/exojs';
import { Cloth2D } from '@codexo/exojs/physics/2d';

class Pennant extends Scene {
  private readonly cloth = new Cloth2D({ columns: 17, rows: 13, width: 240, height: 180, pins: [0, 8, 16] });
  private readonly mesh = new Mesh({ vertices: new Float32Array(17 * 13 * 2), indices: this.cloth.indices });

  override init(): void {
    this.addChild(this.mesh);
    this.systems.add(this.cloth, { order: SystemOrder.Physics + 1 });
  }

  override update(): void {
    this.cloth.sync(this.mesh, this.app.frameAlpha);
  }
}
```

Set `mass` per particle or pass a row-major array. The solver uses binary64 positions, semi-implicit prediction, implicit drag and XPBD multipliers accumulated per substep. Stretch constrains neighbor distances. Shear constrains both diagonals. Bend penalizes second differences along each row and column, a straight-rest approximation without a dihedral stiffness calibration. The planar sheet also constrains signed double triangle area against inversion. Zero compliance requests a hard constraint within the sweep budget. Larger values soften it. Use `null` to omit shear, bend or planar area. Compliance depends on the constraint and lattice resolution. The optional `tether` limits distance to a top-row pin in the same column, with 1.005 allowing 0.5 percent extra reach. It leaves compressed folds free.

Each axis has at least two particles and the grid holds up to 65,535 to reserve the WebGL2 primitive restart index. Use spacing from 0.000001 to 1,000,000 world units and masses from 1e-9 to 1e9. Steps accept 1 microsecond to 250 ms. The solver takes the greater of the configured substeps (default four, maximum 32) and the number needed for 120 Hz prediction. It alternates sweep direction for up to 16 iterations per substep (default two). A positive tolerance allows early exit by maximum correction. Velocity reconstruction limits each component to `maxSpeed` (10,000 px/s or 100 m/s by default). This safety limit dissipates energy. Fixed inputs and tick order give reproducible replay on the same runtime. Changing the tick interval can change the solution.

Use `pin(index, point)` after evaluating animation or stepping the rigid world to copy an updated world-space attachment target. Targets are interpolated over substeps. `release(index)` keeps the reconstructed velocity. `setAcceleration` replaces gravity, so include gravity in a wind field. For one-way contact supply up to 32 `{ center, radius }` obstacles. For example, borrow a circle collider's `worldCenter` or a sphere's `colliderPosition`. Keep the proxies live for the lifetime of the sheet. Particle sweeps use linearly moving circles or spheres, frictionless contact and pin priority. Obstacles do not receive reaction impulses. Use enough particles to resolve the smallest obstacle. Edges and faces can cross obstacles, overlapping proxies can conflict, and there is no guarantee against inversion or self-intersection. Self-contact needs separate broadphase and continuous edge and face tests. Tearing would require topology and render remapping. GPU solving and fluid coupling need separate synchronization and force-transfer contracts. These features are outside this solver.

Borrow `x`, `y`, spatial `z` and `indices` read-only. For spatial rendering, initialize one mutable `Geometry3D` with the sheet indices and the standard position, normal, UV and color layout. Set color and alpha to one for white. Call `sync(geometry, alpha)` before rendering. It refreshes positions, area-weighted normals, bounds and the geometry version while preserving other attributes. Normals follow the winding and diagonals of the actual geometry, which must match the sheet vertex and triangle counts. Keep index byte ranges outside position and normal fields when sharing storage. Sync treats any two `SharedArrayBuffer` views as potentially sharing storage, even if their buffers differ in length after WebAssembly memory growth. UVs, colors and other preserved attributes must be finite. Use identity mesh transforms for world-space data. Keep skinned meshes separate to avoid applying bone transforms twice. The caller owns meshes, geometry and materials. See [Silk & Glass](../../examples/physics/silk-and-glass.ts) and [Wind Shrine](../../examples/spatial/wind-shrine.ts).

## Prepared and runtime fracture

Cook a `Fracture2D` or `Fracture3D` once for repeatable destruction, or construct it from impact-dependent cuts at runtime. Both take an intact shape and 1 to 64 local cuts. Each cut specifies a point on a line or plane and a nonzero normal. Each crossing replaces its cell in array order with the negative side then the positive side. Specify `fragment` to cut only one cell. A miss does nothing. If all miss, cooking throws. The default budget of 32 fragments can be changed to 2 through 128. Use `minArea` or `minVolume` to reject slivers. The entire asset fails on invalid geometry or budget overflow.

```ts
import { BoxShape, Fracture2D, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';

const world = new PhysicsWorld();
const shape = new BoxShape(120, 80);
const asset = new Fracture2D(shape, [{ point: { x: 0, y: 0 }, normal: { x: 1, y: 0.2 } }]);
const glass = world.add(new PhysicsBody({ type: 'static', colliders: [{ shape, density: 0.001 }] }));
const group = asset.activate(world, glass, { fragment: 0, point: { x: -30, y: 0 }, impulse: { x: -50, y: 0 } });
group.cull(body => body.y > 1000);
group.destroy();
world.destroy();
```

Activate only between steps. Collect hit commands during callbacks and process them after the world returns. Activation consumes the parent and retires its contacts, bindings owned by the world and incident joints through the ordinary destruction path. Rebind caller-owned visuals and any replacement joints explicitly. Pending forces are not transferred. New bodies inherit the material, filters, damping, gravity and sleeping policy. They inherit angular velocity and the linear velocity at each fragment centroid, including the parent's rotational contribution. An optional world-space impact applies once at the supplied point on the selected fragment. No extra separation energy is added. Normal solver contacts and damping operate beginning with the next tick.

The parent must be an active dynamic or static solid with one collider. Use the same convex polygon or cooked hull identity, or a box with matching 3D half extents. Planar fixed rotation is unsupported. Static sources release with their authored positive density in 2D or collider mass in 3D. Hull cuts use centered collider coordinates even if the cooking input had an offset. Triangulate each convex face as a fan to render the closed caps. The output supplies geometry and mass properties. It does not preserve imported UVs, tangents, materials per face or skinning. Concave meshes, holes and arbitrary boolean operations require a different partitioner.

Distances within a scale-dependent roundoff band are treated as coplanar. The native polygon and hull cookers enforce their own weld, convexity and vertex limits. A relative 1e-8 check on measure, first moment and inertia rejects inconsistent partitions. Before registration, activation checks finite positive inverse masses and moments, represented world offsets, center of mass and momentum including the impact. An unsafe split throws before consuming the parent or assigning fragment IDs. Recenter the scene if world coordinates are too large to represent fragment spacing. This is floating-point geometry. Handle a rejected cut by keeping the intact object. Prefer centered local coordinates. Bound live debris separately from the per-asset budget. Use `group.cull(predicate)` for game-specific bounds or age, then `group.destroy()` on teardown. The group drops detached or re-registered bodies without destroying them, even if a culling predicate transfers a body or invokes cleanup itself. Culling removes their mass and momentum from the simulation.

Run `pnpm build` then `pnpm perf cloth-fracture` for local CPU timings. Each case warms up for 80 ticks and records 300 samples. Residuals are final maximum vertical edge strain, relative area error for the polygon cut, or relative mass error for a swap. Prepared and runtime swaps use identical cuts and include body creation and cleanup. The timer excludes rendering and recurring rigid-world solves.

## License

MIT © Codexo
