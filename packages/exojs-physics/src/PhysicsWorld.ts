import type { AabbLike, PointLike, SceneNode, Seconds, SystemContext } from '@codexo/exojs';
import { logger, Signal, Time, Vector } from '@codexo/exojs';

import { aabbOverlap, createAabb } from './Aabb';
import { assertBodyKeepsItsMass } from './assertBodyKeepsItsMass';
import { NativePhysicsBackend } from './backend/NativePhysicsBackend';
import type { PhysicsBackend } from './backend/PhysicsBackend';
import { BindingRegistry } from './binding/BindingRegistry';
import { createBodyForNode } from './binding/createBodyForNode';
import type { PhysicsBinding, PhysicsBindingOptions } from './binding/PhysicsBinding';
import { SceneWorldMembership } from './binding/SceneWorldMembership';
import { authoredCollider, type Collider } from './Collider';
import type { SweepHit } from './collision/sweep';
import { canSweep, sweepProxies } from './collision/sweep';
import { bodyPairKey, type ContactRecord } from './ContactGraph';
import type { ContactModifier } from './ContactModifier';
import type { ContactSolvedEvent } from './ContactSolvedEvent';
import { destroyWorldBodies } from './destroyWorldBodies';
import { dispatchContactEvents } from './dispatchContactEvents';
import type { CollisionEvent, SensorEvent } from './events';
import { type Joint, softConstraint } from './joints/Joint';
import type { BodyOwner } from './PhysicsBody';
import { type PhysicsBody } from './PhysicsBody';
import type { QueryFilter, RayHit, ShapeCastHit, ShapeCastOptions } from './query/QueryEngine';
import { QueryEngine } from './query/QueryEngine';
import type { AnyShape } from './shapes/AnyShape';
import { sleepPenetrationTolerance, sleepPushOutProgressSpeed } from './solver/tolerances';
import { TimeStepper } from './TimeStepper';
import type { BodyType, CollisionFilter } from './types';
import { shouldCollide } from './types';

/**
 * Overlap left after clamping a bullet at its time of impact (the clamp
 * overshoots the contact by this much along the motion), so the next step's
 * discrete detection forms a real contact and the solver owns resting,
 * friction and events from then on.
 */
const ccdEmbed = 0.05;
/** Impact speed (px/s) below which a bullet's CCD response does not bounce (mirrors the contact solver). */
const ccdRestitutionThreshold = 1;

/**
 * Keep a host-supplied blend factor inside `[0, 1]`. A caller's own accumulator
 * can hand over a value outside it (a stale read, a custom scheduler), and an
 * unclamped one extrapolates the node past the simulated state instead of
 * blending between two known ones.
 */
const clampAlpha = (alpha: number): number => {
  // Written as two comparisons rather than Math.min/Math.max so a NaN factor
  // lands on 0 instead of propagating into every bound node's transform.
  if (!(alpha > 0)) {
    return 0;
  }

  return alpha < 1 ? alpha : 1;
};

const assertDestructionOwner = (body: PhysicsBody, owner: BodyOwner): void => {
  if (body._isForeignTo(owner)) {
    throw new Error('PhysicsWorld: cannot destroy a body or collider owned by another world.');
  }
};

/**
 * Dev-only: boundary geometry is never swept as the moving operand, so a bullet
 * body carrying it is not protected against tunnelling on that collider.
 * Reporting it beats a silent pass-through.
 */
const warnUnsweptBulletShape = (collider: Collider, warnedKinds: Set<string>): void => {
  const kind = collider.shape.type;

  if (canSweep(kind, 'polygon') || warnedKinds.has(kind)) {
    return;
  }

  warnedKinds.add(kind);
  logger.warn(
    `PhysicsWorld: a bullet body carries a '${kind}' collider. Boundary geometry is level structure and is only ever a ` +
      'sweep target, never the moving operand, so this collider can still cross thin geometry within one step. ' +
      'Give a fast body a solid collider (circle, capsule or polygon).',
    { source: 'physics' },
  );
};

/**
 * `true` when a static/kinematic body - an island boundary, never an island
 * member - is being driven this step, either through its velocity or by a
 * {@link PhysicsBody.setTransform} teleport. Speed is deliberately not compared
 * against the sleep thresholds: a platform creeping along at 1 px/s still has to
 * push its passengers, and it is exactly that sub-threshold case where nothing
 * else would keep them awake.
 */
const isMovingBoundary = (body: PhysicsBody): boolean =>
  body._teleported || body.linearVelocityX !== 0 || body.linearVelocityY !== 0 || body.angularVelocity !== 0;

/**
 * `true` while a contact carries overlap the push-out is still working off, so
 * neither of its bodies may bank sleep time. Read from the manifold detection
 * just produced, which is the same separation the solver's bias is about to act
 * on - the sleep gate and the constraint it gates therefore agree by
 * construction.
 *
 * Depth alone cannot answer this. A loaded contact rests at the depth its own
 * soft-constraint deflection holds it at, and in a dense pile that is several
 * times the depth a lone body on a floor reaches; a depth-only gate therefore
 * never lets such a pile sleep, and the scene keeps being solved in full long
 * after it stopped moving. Progress is the distinguishing quantity: either the
 * last step still closed the overlap, or the contact has reached its
 * equilibrium and waiting changes nothing about it.
 *
 * A point with no penetration history - a fresh overlap, or one whose contact
 * was disabled last step - counts as unresolved whatever its depth, so geometry
 * appearing inside a sleeping body reopens the sleep decision.
 */
const isUnresolved = (record: ContactRecord, dt: number): boolean => {
  const manifold = record.manifold;
  const stall = sleepPushOutProgressSpeed * dt;

  for (let i = 0; i < manifold.pointCount; i++) {
    // i in 0..pointCount-1 and pointCount ≤ 2, so the manifold point exists.
    const penetration = (i === 0 ? manifold.points[0] : manifold.points[1]).penetration;

    if (penetration <= sleepPenetrationTolerance) {
      continue;
    }

    const previous = i === 0 ? record.previousPenetration[0] : record.previousPenetration[1];

    if (previous < 0 || Math.abs(previous - penetration) > stall) {
      return true;
    }
  }

  return false;
};

/**
 * Something that resolves its body's motion at the start of every fixed step,
 * against the geometry as the step finds it.
 * @internal
 */
export interface StepController {
  /**
   * `true` while the controller reads other bodies' velocities for the step
   * about to run (a character carried by a moving platform). Such controllers
   * resolve after every other controller, so a platform moved by a controller
   * of its own has its velocity for the step set before it is read.
   */
  readonly _followsOthers: boolean;
  _beforeStep(fixedDelta: number): void;
  /** Runs once the step has moved every body and re-synced collider geometry. */
  _afterStep(): void;
}

/** Construction options for a {@link PhysicsWorld}. */
export interface PhysicsWorldOptions {
  /** Gravity in px/s² (+Y down). Integrated each sub-step. Default `(0, 0)`. */
  gravity?: Readonly<PointLike>;
  /**
   * Fixed timestep in seconds. Default `1 / 60`.
   *
   * A world registered as a system steps once per host fixed step and must
   * use the host's duration - pass `app.fixedTimeStep`. A mismatch throws on
   * the first step; see {@link PhysicsWorld.fixedUpdate}.
   */
  fixedDelta?: number;
  /** Maximum fixed steps per `step` call (spiral-of-death guard). Default `8`. */
  maxSubSteps?: number;
  /**
   * TGS-Soft sub-steps per fixed step (the solver's stiffness scales with this,
   * not iteration count). Default `4`. Must be ≥ 1. Values below `2` visibly
   * degrade tall-stack stability (a 10-box tower jitters at `1`), so the default
   * is load-bearing - do not lower it for performance.
   */
  subStepCount?: number;
  /** Soft-contact stiffness in Hz (the contact behaves as a damped spring at this frequency). Default `30`. */
  contactHertz?: number;
  /** Soft-contact damping ratio (≥ 1 keeps contacts from oscillating). Default `10`. */
  dampingRatio?: number;
  /** Put resting bodies to sleep so they skip integration and solving. Default `true`. */
  enableSleeping?: boolean;
  /**
   * Adjust each solid contact for the coming step (one-way platforms,
   * conditional friction, per-pair material overrides). At most one per world;
   * see {@link PhysicsWorld.contactModifier}. Default none.
   */
  contactModifier?: ContactModifier | null;
  /**
   * Place bound nodes between the last two fixed states instead of snapping them
   * to the latest one, which smooths motion when the fixed rate is below the
   * frame rate. Default `false`.
   *
   * The blend factor comes from {@link frameAlphaSource}; a world registered
   * as a system has to supply one.
   */
  interpolation?: boolean;
  /**
   * Where interpolated bindings read their blend factor, in `[0, 1)`.
   *
   * Defaults to this world's own accumulator - correct when the world is driven
   * with {@link PhysicsWorld.step}, which is what advances it. A world
   * registered as a system is stepped by its host and has no fraction of its
   * own: pass the host's, `() => app.frameAlpha`. Without one, a hosted world
   * presents the latest step unsmoothed and development builds warn.
   */
  frameAlphaSource?: () => number;
  /** Linear speed at or below which a body is a sleep candidate, px/s. Default `5`. */
  sleepLinearVelocity?: number;
  /** Angular speed at or below which a body is a sleep candidate, rad/s. Default `0.06`. */
  sleepAngularVelocity?: number;
  /** Seconds a body must stay below the sleep thresholds before it sleeps. Default `0.5`. */
  timeToSleep?: number;
}

/**
 * {@link PhysicsWorld.attach} convenience options: a body type plus a single
 * collider, attached to a scene node in one call.
 */
export interface AttachOptions {
  /** Simulation role of the created body. Default `'dynamic'`. */
  type?: BodyType;
  /** Initial world position of the body. Default the node's current WORLD position ({@link SceneNode.getWorldTransform}) at attach time. */
  position?: Readonly<PointLike>;
  /** Initial rotation (radians) of the body. Default the angle matching the node's current WORLD rotation at attach time, so the node keeps its orientation once the body syncs it. */
  angle?: number;
  /** Per-body multiplier on world gravity. Default `1`. */
  gravityScale?: number;
  /** When `true`, the body never rotates under contacts. Default `false`. */
  fixedRotation?: boolean;
  /** The collider geometry. */
  shape: AnyShape;
  /** Body-local offset of the collider. Default `(0, 0)`. */
  offset?: Readonly<PointLike>;
  /** Body-local rotation of the collider (radians). Default `0`. */
  rotation?: number;
  /** Collider density (mass per px²). Default `1`. */
  density?: number;
  /** Coulomb friction coefficient. Default `0.2`. */
  friction?: number;
  /** Restitution / bounciness in `[0, 1]`. Default `0`. */
  restitution?: number;
  /** When `true`, the collider generates overlap events but no contact response. Default `false`. */
  isSensor?: boolean;
  /** Category/mask/group collision filter; partials merge over the defaults. */
  filter?: Partial<CollisionFilter>;
}

/**
 * The collision/query world: owns bodies, colliders, the detection backend,
 * bindings, the query engine and the fixed-step accumulator. Stepped by the
 * caller (commonly from a `Scene.update`): each fixed step runs broad- and
 * narrow-phase detection once, then sub-steps that integrate body velocities,
 * solve contacts and integrate positions; the step then fires immutable
 * contact/sensor events. Bound node transforms are not written per sub-step:
 * a manual step presents them once when it returns, while a hosted fixed
 * step defers to the variable update, which presents interpolated transforms. It holds
 * **no module-level state**, so any number of worlds run in isolation.
 *
 * The dynamics are a native, warm-started **TGS-Soft** solver (Box2D-v3 "soft
 * step"): each fixed step runs detection once, then several sub-steps, each
 * integrating gravity over the sub-step and solving contacts with a soft
 * position bias plus a bias-free relax pass; a 2-point block normal solve
 * propagates stack loads, and restitution is a separate final pass. Decoupling
 * stiffness from the iteration count keeps tall towers stable. The detection
 * backend sits behind an internal seam, so the solver is swappable without
 * touching this public surface.
 *
 * **Operating envelope.** The soft solver trades a little accuracy for
 * robustness, so it has a few documented limits - each stays finite and stable,
 * and each is pinned by a gate in `dynamics.test.ts` or
 * `contact-push-out.test.ts`:
 * - **Resting contacts** settle within a small, fixed tolerance. A face contact
 *   settles at exactly that tolerance; a single-point contact settles slightly
 *   deeper, and that gap grows with acceleration. Very high accelerations
 *   eventually exceed what the push-out can resolve within a step, at which
 *   point the contact holds a slightly deeper resting depth instead of the
 *   tolerance - keep gravity in the range ordinary 2D games use.
 * - **Mass ratio** - contacts between bodies of very different mass degrade
 *   gradually rather than at a fixed ratio. What sets the practical limit is how
 *   thick the supporting geometry is relative to the lighter body, not the ratio
 *   alone: a light body squeezed against a boundary thinner than itself is the
 *   case that fails first, and it fails by sinking through.
 * - **Scale-relative behaviour** - the solver's tolerances are absolute lengths,
 *   so a very small shape sees them as a large fraction of itself, and a very
 *   large one as a negligible one. Keep the shapes of one world within a couple
 *   of orders of magnitude of each other.
 * - **CCD is opt-in and translation-only** - detection runs once per fixed
 *   step, so an ordinary body that crosses more than roughly half a barrier's
 *   total thickness within one step may end up on the wrong side of it, either
 *   passing through or being resolved out of the far face. Flag fast
 *   projectiles with {@link PhysicsBody.isBullet}: each of the body's colliders
 *   is then shape-cast along the step's motion (an exact translation-only sweep
 *   of the full shape, not just the centre) and clamped at the first impact.
 *   Rotation over the step is not swept - a long body spinning fast enough to
 *   sweep past an obstacle within one step can still miss it.
 * - **{@link PhysicsWorldOptions.subStepCount}** - the default `4` is
 *   load-bearing for tall-stack stability; lowering it below `2` visibly
 *   degrades stacking, so do not reduce it for performance.
 * - **Broad phase is a dynamic AABB tree** (`AabbTreeBroadPhase`), stateful
 *   across fixed steps: a collider whose tight AABB stays inside its stored
 *   fat AABB costs nothing to re-sync, and only colliders that actually move
 *   outside their margin trigger a tree update and a local re-query for new
 *   neighbours. Detection still walks every live collider once per step (a
 *   cheap containment check for each), so there is a small linear floor, but
 *   the dominant cost - reinsertion and neighbour discovery - is driven by
 *   how much actually moved, not by the total live collider count; sleeping
 *   bodies skip that dominant cost entirely. Scales to tens of thousands of
 *   simultaneously-live colliders, including dense clusters that would
 *   degrade a sort-and-sweep broad phase; very large or highly dynamic
 *   worlds may still benefit from splitting into several smaller
 *   `PhysicsWorld` instances (e.g. per room/chunk).
 */
export class PhysicsWorld implements BodyOwner {
  /** Fires when two solid colliders begin touching. Argument is an immutable snapshot. */
  public readonly onCollisionStart = new Signal<[CollisionEvent]>();
  /**
   * Fires when two solid colliders stop touching. A pair also ends when one of
   * its colliders leaves the world (destroyed or removed); that end arrives with
   * the next step's events, ahead of them. `destroy()` ends no pairs.
   */
  public readonly onCollisionEnd = new Signal<[CollisionEvent]>();
  /**
   * Observes solved discrete manifolds after collision/sensor events. Snapshots
   * are captured only when subscribed at the end of the solve. Delivery uses
   * current Signal membership: a listener added during collision dispatch can
   * receive snapshots already captured for another observer. Removal commands
   * use the same deferral as collision callbacks. Destroying the world stops
   * remaining notifications. See {@link ContactSolvedEvent} for sampling phases,
   * chain identity, exclusions and the per-substep impulse meaning.
   */
  public readonly onContactSolved = new Signal<[ContactSolvedEvent]>();
  /** Fires when a collider enters a sensor. */
  public readonly onSensorEnter = new Signal<[SensorEvent]>();
  /** Fires when a collider leaves a sensor, including by leaving the world; see {@link onCollisionEnd}. */
  public readonly onSensorExit = new Signal<[SensorEvent]>();

  /** World gravity (px/s², +Y down). Integrated each sub-step. */
  public readonly gravity: Vector;
  /** The fixed-step accumulator. */
  public readonly timeStepper: TimeStepper;
  /** TGS-Soft sub-steps per fixed step. */
  public readonly subStepCount: number;
  /** Soft-contact stiffness in Hz. */
  public readonly contactHertz: number;
  /** Soft-contact damping ratio. */
  public readonly dampingRatio: number;
  /** Whether resting bodies are put to sleep. */
  public readonly enableSleeping: boolean;
  /** Linear sleep threshold (px/s). */
  public readonly sleepLinearVelocity: number;
  /** Angular sleep threshold (rad/s). */
  public readonly sleepAngularVelocity: number;
  /** Seconds below the thresholds before a body sleeps. */
  public readonly timeToSleep: number;

  /**
   * Runs once per solid contact per fixed step, after contact generation and
   * before island building and the solver, so a contact it disables applies no
   * impulse and does not couple its two bodies into one sleeping island.
   *
   * At most one modifier per world - it mutates simulation state, so a
   * multi-listener signal would make the outcome depend on registration order.
   * Set to `null` to remove it; the per-contact values then stay at the
   * defaults derived from the two colliders.
   */
  public contactModifier: ContactModifier | null;

  /**
   * Whether bound nodes are placed between the last two fixed states rather than
   * snapped to the latest one. Toggleable at runtime; switching it off snaps
   * every bound node back to the current fixed state on the next sync.
   */
  public interpolation: boolean;

  /**
   * Supplies the `[0, 1)` blend factor for interpolated bindings. Defaults to
   * this world's own accumulator; point it at the host's own fraction
   * (`() => app.frameAlpha`) when the world runs as a system, because
   * {@link fixedUpdate} never advances the local accumulator. The default
   * presents a hosted world's latest step as it stands.
   */
  public frameAlphaSource: () => number;

  private readonly _backend: PhysicsBackend = new NativePhysicsBackend();
  private readonly _bodies: PhysicsBody[] = [];
  private readonly _colliders: Collider[] = [];
  /**
   * What detection actually runs over: the authored colliders, with a chain
   * replaced by the edge proxies it fans out into. The broad phase, the narrow
   * phase and the queries all read this list; `_colliders` stays the authored
   * set every public surface reports.
   */
  private readonly _detectionColliders: Collider[] = [];
  /** Pooled scratch for re-syncing a single body's broad-phase leaves. */
  private readonly _leafScratch: Collider[] = [];
  private readonly _joints: Joint[] = [];
  /**
   * The joints `_prepare` left active this fixed step, in `_joints` order -
   * what the sub-step warm-start and solve passes iterate instead of the full
   * list. Reused across steps; a scene whose joints are all asleep leaves it
   * empty and the sub-steps touch no joint at all.
   */
  private readonly _activeJoints: Joint[] = [];
  /**
   * The bodies this fixed step's sub-steps integrate (non-static and awake),
   * collected once per step. Reused across steps; sleep state cannot change
   * between the sub-steps, so the snapshot stays valid for all of them.
   */
  private readonly _steppedBodies: PhysicsBody[] = [];
  /**
   * Body pairs the live joints have taken out of collision, reference-counted:
   * several joints may connect one pair, and the pair collides again only once
   * the last of them is gone.
   *
   * Keyed on the pair rather than expressed through collision filters, because
   * a ragdoll limb has to keep colliding with everything except the limb it is
   * jointed to - which a category/mask pair cannot say.
   */
  private readonly _uncollidableJointPairs = new Map<number, number>();
  private readonly _bindings = new BindingRegistry(this);
  private readonly _query: QueryEngine;
  private readonly _commands: Array<() => void> = [];
  private readonly _stepControllers: StepController[] = [];
  /** @internal */
  public _sceneMembership: SceneWorldMembership | null = null;
  /** Colliders with a deferred removal queued but not yet applied; see {@link assertBodyKeepsItsMass}. */
  private readonly _pendingColliderRemovals = new Set<Collider>();
  /**
   * Bodies with a `remove` queued but not applied yet. An `add` of such a body
   * before the queue drains cancels the removal instead of failing, and a
   * second `remove` is a no-op.
   */
  private readonly _pendingBodyRemovals = new Set<PhysicsBody>();
  /** Joints with a deferred registration queued; `remove` counts them as live. */
  private readonly _pendingJoints = new Set<Joint>();
  /** Shape kinds already reported as unswept by this world; see {@link warnUnsweptBulletShape}. */
  private readonly _warnedUnsweptKinds = new Set<string>();
  /** Pooled union-find parent array for the per-step island pass (reused; sized to the body count). */
  private readonly _islandParent: number[] = [];
  /** Pooled per-island minimum sleep time, indexed by union-find root. */
  private readonly _islandMinSleep: number[] = [];
  /** Pooled scratch for the CCD pass (per-pair sweep hit, best hit, swept AABB) - keeps the sweep allocation-free. */
  private readonly _ccdSweepHit: SweepHit = { t: 0, normalX: 0, normalY: 0 };
  private readonly _ccdBestHit: SweepHit = { t: 0, normalX: 0, normalY: 0 };
  private readonly _ccdSweptAabb: AabbLike = createAabb();
  /** Pooled result buffer for the CCD pass's broad-phase query (refilled per bullet collider). */
  private readonly _ccdCandidates: Collider[] = [];

  /**
   * Narrow-phase sweep tests run by the CCD pass since world creation. Pairs
   * rejected by the swept-AABB prune never count, so slow bullets far from any
   * geometry keep this at zero (the cheap path).
   *
   * @internal - test/diagnostic hook.
   */
  public _ccdSweepTests = 0;

  /**
   * Colliders the CCD pass pulled out of the broad phase since world creation -
   * the size of the candidate set the swept-AABB prune and the narrow-phase
   * sweep then work on. Counted separately from {@link _ccdSweepTests} because
   * the two measure different halves: this is what the pass looks at, that is
   * what it actually sweeps. Stays proportional to the geometry near the
   * bullets, not to the world's collider count.
   *
   * @internal - test/diagnostic hook.
   */
  public _ccdBroadPhaseCandidates = 0;

  /**
   * @internal - counts the {@link step} and {@link fixedUpdate} calls that
   * advanced the simulation. A movement command records it, which is how a
   * command lasts exactly until the call that consumed it.
   */
  public _stepEpoch = 0;
  private _nextBodyId = 1;
  private _nextColliderId = 1;
  private _dispatching = false;
  private readonly _solvedContacts: ContactSolvedEvent[] = [];
  private _destroyed = false;

  public constructor(options: PhysicsWorldOptions = {}) {
    this.gravity = new Vector(options.gravity?.x ?? 0, options.gravity?.y ?? 0);
    this.timeStepper = new TimeStepper({
      ...(options.fixedDelta !== undefined && { fixedDelta: options.fixedDelta }),
      ...(options.maxSubSteps !== undefined && { maxSubSteps: options.maxSubSteps }),
    });

    const subStepCount = options.subStepCount ?? 4;

    if (!Number.isInteger(subStepCount) || subStepCount < 1) {
      throw new RangeError(`PhysicsWorld: subStepCount must be an integer ≥ 1, received ${subStepCount}.`);
    }

    this.subStepCount = subStepCount;
    this.contactHertz = options.contactHertz ?? 30;
    this.dampingRatio = options.dampingRatio ?? 10;
    this.enableSleeping = options.enableSleeping ?? true;
    this.sleepLinearVelocity = options.sleepLinearVelocity ?? 5;
    this.sleepAngularVelocity = options.sleepAngularVelocity ?? 0.06;
    this.timeToSleep = options.timeToSleep ?? 0.5;
    this.contactModifier = options.contactModifier ?? null;
    this.interpolation = options.interpolation ?? false;
    this.frameAlphaSource = options.frameAlphaSource ?? this.timeStepper._ownAlpha;
    this._query = new QueryEngine(this._detectionColliders, this._backend.spatialIndex);
    this._backend.contactGraph._useUncollidablePairs(this._uncollidableJointPairs);
  }

  /** Live bodies (read-only view). */
  public get bodies(): readonly PhysicsBody[] {
    return this._bodies;
  }

  /** Whether this world has released its simulation resources. */
  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Live colliders (read-only view). */
  public get colliders(): readonly Collider[] {
    return this._colliders;
  }

  /**
   * @internal - the geometry the broad phase and the narrow phase actually hold:
   * every authored collider, with a chain replaced by its per-edge proxies.
   * Consumed by the debug draw layer, which visualises what the solver sees;
   * public identity stays {@link colliders}.
   */
  public get detectionGeometry(): readonly Collider[] {
    return this._detectionColliders;
  }

  // ── lifecycle ──────────────────────────────────────────────────────────

  /**
   * Add a body to the world: allocates the body and its collider ids, registers
   * the colliders, computes the mass model and tracks the body for stepping.
   * Construct the body freely first (`new PhysicsBody({ ... })`), then add it.
   * Safe to call inside an event callback - the body push is deferred to the end
   * of the step, exactly like collider registration. Returns the body. A body
   * taken out with {@link remove} can be added again, here or to another world.
   *
   * @throws if the body has already been added to a world.
   */
  public add(body: PhysicsBody): PhysicsBody {
    this._assertAlive();

    if (this._pendingBodyRemovals.delete(body)) {
      return body;
    }

    if (body.attached) {
      throw new Error('PhysicsWorld.add: this body has already been added to a world.');
    }

    // Allocate the id + link/register colliders + aggregate mass now (matches the
    // old createBody, which allocated the id synchronously); only the body-list
    // push is deferred so it is safe inside an event dispatch.
    body._attachToWorld(this, this._nextBodyId++);

    // A body coming back from `remove` may have slept through the loss of
    // whatever it rested on; only the removal woke its neighbours, never it.
    body.wake();

    this._defer(() => {
      if (!body.destroyed) {
        this._bodies.push(body);
      }
    });

    return body;
  }

  /**
   * Convenience: create a body carrying a single collider, add it to the world
   * and bind it to `node` in one call. The node tracks `body.position` after each
   * step. Returns the body. Equivalent to `new PhysicsBody(...)` + `add` + `bind`.
   * If binding fails, the newly created body and collider are destroyed with the usual callback deferral.
   *
   * When `options.position`/`options.angle` are omitted, the body starts at
   * `node`'s current WORLD position pivot/rotation (including its origin and
   * composed through any transform-group boundary) rather than `(0, 0)` -
   * otherwise a body attached to an already-placed node would visibly "teleport"
   * to the origin on the next step. Pass `position`/`angle` explicitly to override.
   */
  public attach(node: SceneNode, options: AttachOptions): PhysicsBody {
    const body = createBodyForNode(node, options);

    this.add(body);

    try {
      this.bind(body, node);
    } catch (error) {
      this.destroyBody(body);

      throw error;
    }

    return body;
  }

  /**
   * Take a body out of the simulation without destroying it. Its transform,
   * velocities, mass model and colliders are kept and its ids are released; a
   * later {@link add}, into this world or another, assigns new ones and wakes
   * it. Touching pairs end with the usual end and exit events, delivered with
   * the next step's events, and bodies resting on it are woken. A binding to a
   * node ends.
   *
   * The colliders in those end events are the body's own, so by the time the
   * events arrive their ids read `-1`, or the new ids of a re-add. A removed
   * body cannot be constrained by a joint until it is added again.
   *
   * Deferred when called inside an event callback. Adding the body back before
   * that dispatch ends cancels the removal, and calling `remove` again in the
   * meantime does nothing.
   *
   * @throws if the body is destroyed, does not belong to this world, or is
   *   constrained by a joint of this world (remove the joint first, or end the
   *   body with {@link destroyBody}).
   */
  public remove(body: PhysicsBody): void {
    this._assertAlive();

    if (body.destroyed) {
      throw new Error('PhysicsWorld.remove: cannot remove a destroyed body.');
    }

    if (!body._isMemberOf(this)) {
      throw new Error('PhysicsWorld.remove: this body does not belong to this world.');
    }

    if (this._pendingBodyRemovals.has(body)) {
      return;
    }

    if (this._isJointed(body)) {
      throw new Error(
        'PhysicsWorld.remove: this body is constrained by a joint. Remove the joint with removeJoint() first, or end the body with destroyBody().',
      );
    }

    this._pendingBodyRemovals.add(body);
    this._defer(() => {
      if (this._pendingBodyRemovals.delete(body)) {
        this._detachBody(body);
      }
    });
  }

  /**
   * Destroy a body and its colliders. Every dynamic body touching it is woken,
   * so anything that was resting on the destroyed body falls once its support is
   * gone. Deferred when called inside a callback.
   * Rejects bodies owned by another world before changing either world.
   */
  public destroyBody(body: PhysicsBody): void {
    assertDestructionOwner(body, this);

    this._pendingBodyRemovals.delete(body);
    this._defer(() => this._removeBody(body));
  }

  /**
   * Destroy a single collider, recomputing its body's mass. Wakes every dynamic
   * body touching it, the same way {@link destroyBody} does. Deferred when
   * called inside a callback.
   * Rejects colliders owned by another world before changing either world.
   */
  public destroyCollider(collider: Collider): void {
    assertDestructionOwner(collider.body, this);

    // Checked here rather than in the deferred removal so the error surfaces at
    // the call site that caused it, not out of the middle of a `step()`.
    assertBodyKeepsItsMass(collider, this._pendingColliderRemovals);

    this._pendingColliderRemovals.add(collider);
    this._defer(() => {
      this._pendingColliderRemovals.delete(collider);
      this._removeCollider(collider);
    });
  }

  /** Live joints (read-only view). */
  public get joints(): readonly Joint[] {
    return this._joints;
  }

  /**
   * Add a constraint joint. Construct it first (`new DistanceJoint({ ... })`),
   * then add it. Wakes both bodies; safe inside a callback (registration is
   * deferred). Returns the joint.
   */
  public addJoint<T extends Joint>(joint: T): T {
    this._assertAlive();

    if (joint.bodyA._componentManaged || joint.bodyB._componentManaged) {
      throw new Error(
        'PhysicsWorld.addJoint: PhysicsBodyComponent-managed bodies do not support joints yet. Use a manually managed PhysicsBody for jointed bodies.',
      );
    }

    if (joint.bodyA === joint.bodyB) {
      throw new Error('PhysicsWorld.addJoint: a joint needs two different bodies.');
    }

    if (joint.bodyA.destroyed || joint.bodyB.destroyed) {
      throw new Error('PhysicsWorld.addJoint: a joint cannot constrain a destroyed body.');
    }

    if (joint.bodyA._wasRemoved || joint.bodyB._wasRemoved) {
      throw new Error('PhysicsWorld.addJoint: a joint cannot constrain a body that was removed from its world. Add the body back first.');
    }

    if (this._pendingBodyRemovals.has(joint.bodyA) || this._pendingBodyRemovals.has(joint.bodyB)) {
      throw new Error('PhysicsWorld.addJoint: a joint cannot constrain a body that is being removed from the world.');
    }

    joint.bodyA.wake();
    joint.bodyB.wake();

    this._pendingJoints.add(joint);
    this._defer(() => {
      this._pendingJoints.delete(joint);

      // Checked here rather than above: the bodies may legitimately be added in
      // the same dispatch as the joint, and the command queue is FIFO, so this
      // is the first point at which their membership is settled. A joint whose
      // bodies belong to another world would key its pair on ids that world
      // handed out, which name a different pair here.
      if (joint.bodyA._isForeignTo(this) || joint.bodyB._isForeignTo(this)) {
        throw new Error('PhysicsWorld.addJoint: a joint cannot constrain a body of another world.');
      }

      // Destroying a body in the same dispatch that added the joint is
      // legitimate, and the joint is then simply never registered - dropped
      // rather than refused, because the caller did nothing wrong.
      if (joint.bodyA.destroyed || joint.bodyB.destroyed) {
        return;
      }

      if (!this._joints.includes(joint)) {
        this._joints.push(joint);
        this._holdPairApart(joint, 1);
      }
    });

    return joint;
  }

  /** Remove a joint, waking both bodies so they respond to the lost constraint. Deferred when called inside a callback. */
  public removeJoint(joint: Joint): void {
    joint.bodyA.wake();
    joint.bodyB.wake();

    this._defer(() => {
      const index = this._joints.indexOf(joint);

      if (index !== -1) {
        this._joints.splice(index, 1);
        this._holdPairApart(joint, -1);
      }
    });
  }

  /**
   * Reference-count one joint's claim that its two bodies do not collide.
   *
   * Driven from the deferred add and remove rather than from the constructor,
   * so the set describes the joints the world is actually stepping.
   */
  private _holdPairApart(joint: Joint, delta: 1 | -1): void {
    // An unattached body carries no id, so it can be in no pair. A single-body
    // joint's private anchor is the case that reaches this.
    if (joint.collideConnected || joint.bodyA.id < 0 || joint.bodyB.id < 0) {
      return;
    }

    const key = bodyPairKey(joint.bodyA.id, joint.bodyB.id);
    const held = (this._uncollidableJointPairs.get(key) ?? 0) + delta;

    if (held > 0) {
      this._uncollidableJointPairs.set(key, held);
    } else {
      this._uncollidableJointPairs.delete(key);
    }
  }

  // ── stepping ───────────────────────────────────────────────────────────

  /**
   * Advance the world by `frameDeltaSeconds` on its own clock. Accumulates into
   * fixed steps of {@link PhysicsWorldOptions.fixedDelta}; each fixed step runs
   * detection once, then a TGS-Soft sub-step loop (integrate gravity, solve
   * contacts with a soft bias, integrate positions, relax) and a restitution
   * pass, then writes the accumulated motion into each body. Finally dispatches
   * events and presents bound nodes.
   *
   * **In a scene, prefer registering the world as the scene's system instead**
   * (`this.systems.add(world, { order: SystemOrder.Physics })`), so
   * {@link fixedUpdate} steps it on the application's fixed-step clock. `step`
   * is the manual path for a world with no host: pass any delta and the
   * accumulator converts it into 0, 1 or several fixed steps, at most
   * {@link PhysicsWorldOptions.maxSubSteps}, dropping the backlog beyond that.
   * A world is driven one way or the other; a registered world that is also
   * stepped by hand advances twice, which development builds report.
   *
   * The same sequence of deltas replays identically. `timeStepper.alpha`
   * (`[0, 1)`) is the leftover fraction of a step after this call, which an
   * interpolating world uses by default to place bound nodes.
   * Calling `step` or `fixedUpdate` during event dispatch throws before changing
   * the clock or simulation; callbacks may queue existing world commands.
   */
  public step(frameDeltaSeconds: number): void {
    this._assertCanAdvance();

    const steps = this.timeStepper.advance(frameDeltaSeconds);

    if (steps > 0) {
      const subStepCount = this.subStepCount;
      const h = this.timeStepper.fixedDelta / subStepCount;
      const gravityX = this.gravity.x;
      const gravityY = this.gravity.y;
      const contactHertz = this.contactHertz;
      const dampingRatio = this.dampingRatio;
      const hasJoints = this._joints.length > 0;
      const hasBullets = this._hasBullets();

      for (let step = 0; step < steps; step++) {
        this._stepOnce(h, subStepCount, gravityX, gravityY, contactHertz, dampingRatio, hasJoints, hasBullets);

        // Commands span this entire advance. Its final callbacks issue commands
        // for the next advance, after the current commands have expired.
        this._stepEpoch += step === steps - 1 ? 1 : 0;

        this._dispatchEvents();
      }
    }

    // `step` is called once per rendered frame, so presenting here is already
    // the variable-rate slot an interpolated binding needs.
    this._syncBindings();
    this._drainCommands();
  }

  /**
   * Advance by exactly one fixed step on the host's clock. Called by the system
   * registry the world is registered with (`scene.systems` or `app.systems`),
   * once per host fixed step; the world's own accumulator is not involved.
   *
   * `step` must equal this world's {@link PhysicsWorldOptions.fixedDelta}:
   * construct a hosted world with `fixedDelta: app.fixedTimeStep`. A step that
   * differs by more than 1e-9 relative to fixedDelta, or is not a positive finite
   * number, throws before anything in the world changes - no body, controller,
   * contact or queued command is touched - because simulating `fixedDelta` per
   * host step would run the world faster or slower than its host.
   * Like {@link step}, rejects nested advancement during event dispatch.
   */
  public fixedUpdate(step: Seconds): void {
    this._assertCanAdvance();

    const subStepCount = this.subStepCount;
    const h = this.timeStepper._hostStep(step) / subStepCount;

    this._stepOnce(
      h,
      subStepCount,
      this.gravity.x,
      this.gravity.y,
      this.contactHertz,
      this.dampingRatio,
      this._joints.length > 0,
      this._hasBullets(),
    );

    this._stepEpoch++;
    this._dispatchEvents();

    // Interpolated presentation is a per-FRAME job and moves to `update`; this
    // phase can run several times per frame, and the blend factor is only final
    // once the last of them has run.
    if (!this.interpolation) {
      this._bindings.sync();
    }

    this._drainCommands();
  }

  /**
   * Variable-rate `System` phase: places bound nodes for the frame that is about
   * to be drawn. Only does work while {@link interpolation} is on - otherwise
   * {@link fixedUpdate} has already snapped them to the latest fixed state.
   */
  public update(_delta: Seconds): void {
    this._assertAlive();

    if (this.interpolation) {
      this._bindings.syncInterpolated(clampAlpha(this.timeStepper._readAlpha(this.frameAlphaSource)));
    }
  }

  /** Present bound nodes, snapping or interpolating according to {@link interpolation}. */
  private _syncBindings(): void {
    if (this.interpolation) {
      this._bindings.syncInterpolated(clampAlpha(this.frameAlphaSource()));
    } else {
      this._bindings.sync();
    }
  }

  private _stepOnce(
    h: number,
    subStepCount: number,
    gravityX: number,
    gravityY: number,
    contactHertz: number,
    dampingRatio: number,
    hasJoints: boolean,
    hasBullets: boolean,
  ): void {
    this._bindings.syncNodeInputs();
    this._solvedContacts.length = 0;

    // Controllers cast against the geometry the previous step left behind and
    // only set velocities, so one index sync serves all of them and the step
    // below integrates exactly the motion they resolved.
    const followers = this._stepControllers.length > 0 && this._runControllersBeforeStep();

    // Detection runs once per fixed step (collider geometry is already current
    // from the previous frame's finalize / attach / setTransform). TGS-Soft
    // reuses the manifolds across the sub-steps below.
    this._backend.detect(this._detectionColliders);

    // The contact modifier runs between detection and the sleep decision: a
    // contact it disables must neither reach the solver nor union its two bodies
    // into one island, and both of those are decided below.
    if (this.contactModifier !== null) {
      this._backend.applyContactModifier(this.contactModifier);
    }

    // Sleep decision runs after detection (islands need the current contact
    // set) and before the solver (so sleeping contacts are skipped, and a
    // sleeping island touched by an awake body is woken first).
    if (this.enableSleeping) {
      this._updateSleeping(this.timeStepper.fixedDelta);
    }

    this._backend.prepareSolve(h, contactHertz, dampingRatio);

    if (hasJoints) {
      this._prepareJoints(h, contactHertz, dampingRatio);
    }

    if (hasBullets) {
      this._recordBulletPositions();
    }

    const stepped = this._collectSteppedBodies();

    for (let subStep = 0; subStep < subStepCount; subStep++) {
      // Integrate gravity/forces over the sub-step (forces persist across
      // sub-steps; cleared once per frame by `_finalizePosition`).
      for (const body of stepped) {
        body._integrateVelocity(h, gravityX, gravityY);
      }

      // Warm-start every sub-step (Box2D-v3 soft step): the relax pass leaves
      // each contact's normal velocity at zero, so re-applying the
      // accumulated impulse re-balances exactly this sub-step's gravity - the
      // impulse converges to the per-sub-step load (m·h·g), not the per-frame
      // load, which is what keeps tall stacks from pumping energy.
      this._backend.warmStart();

      if (hasJoints) {
        this._warmStartJoints();
      }

      // Main soft-bias velocity solve, integrate positions (accumulating
      // per-body delta), then the bias-free relax pass. Joints solve right
      // after the contacts in each pass (contacts are the stiffer constraint).
      this._backend.solveVelocities(true);

      if (hasJoints) {
        this._solveJoints(true);
      }

      for (const body of stepped) {
        body._integratePosition(h);
      }

      this._backend.solveVelocities(false);

      if (hasJoints) {
        this._solveJoints(false);
      }
    }

    // Separate restitution pass, then write the accumulated delta into each
    // body's transform and re-sync collider geometry.
    this._backend.applyRestitution();

    if (this.onContactSolved.count > 0) {
      this._backend.captureSolvedContacts(Time.seconds(this.timeStepper.fixedDelta), this._solvedContacts);
    }

    for (const body of stepped) {
      body._finalizePosition();
    }

    if (hasBullets) {
      this._advanceBullets();
    }

    if (followers) {
      this._runControllersAfterStep();
    }
  }

  /**
   * Resolves every controller's motion for the step about to run, the ones
   * that follow other bodies last. Returns whether any of them follows.
   */
  private _runControllersBeforeStep(): boolean {
    const fixedDelta = this.timeStepper.fixedDelta;
    let followers = false;

    this._query._syncIndex();

    for (const controller of this._stepControllers) {
      if (controller._followsOthers) {
        followers = true;
      } else {
        controller._beforeStep(fixedDelta);
      }
    }

    if (followers) {
      for (const controller of this._stepControllers) {
        if (controller._followsOthers) {
          controller._beforeStep(fixedDelta);
        }
      }
    }

    return followers;
  }

  private _runControllersAfterStep(): void {
    this._query._syncIndex();

    for (const controller of this._stepControllers) {
      if (controller._followsOthers) {
        controller._afterStep();
      }
    }
  }

  /**
   * Collect the bodies this step touches: non-static and awake. The sub-step
   * integrators and the finalize pass all reject a static or sleeping body
   * anyway, so filtering here changes nothing but how often the rejection is
   * paid - once per step instead of once per body per sub-step.
   *
   * Nothing between this call and the end of the step changes a body's sleep
   * state, so one snapshot serves every pass.
   *
   * A sleeping body needs nothing from the finalize pass: every API that puts a
   * force on a body or teleports it wakes the body first, so it cannot reach
   * this set carrying either, and `_setSleeping` does the rest as it goes to
   * sleep. A static body can, because nothing ever takes it out of this set, so
   * its per-step inputs are dropped here instead - at the same point in the step
   * the finalize pass used to, after the island pass has read the teleport flag.
   */
  private _collectSteppedBodies(): readonly PhysicsBody[] {
    const stepped = this._steppedBodies;

    stepped.length = 0;

    for (const body of this._bodies) {
      if (body.type === 'static') {
        body._clearStepInputs();
      } else if (!body.isSleeping) {
        stepped.push(body);
      }
    }

    return stepped;
  }

  // ── binding ────────────────────────────────────────────────────────────

  /**
   * Link a body to a scene node. The default writes the simulated pose to the
   * node after stepping. With node authority, the world samples a kinematic
   * sensor's node before contact detection instead.
   * Destroying the node is enough to end the link - the next step drops it
   * rather than writing into the node's released transform, so an explicit
   * {@link unbind} is only needed to stop tracking a node that stays alive.
   * Translated and rotated parents are supported. See {@link PhysicsBinding}
   * for the transform contract.
   *
   * @throws If the node is destroyed, has an unsupported transform, or is
   * already bound to another body in this world.
   */
  public bind(body: PhysicsBody, node: SceneNode, options?: PhysicsBindingOptions): PhysicsBinding {
    return this._bindings.bind(body, node, options);
  }

  /** Remove a body↔node link. */
  public unbind(body: PhysicsBody): void {
    this._bindings.unbind(body);
  }

  // ── queries ────────────────────────────────────────────────────────────

  /** Colliders containing `point`. Fresh array. */
  public queryPoint(point: Readonly<PointLike>, filter?: QueryFilter): Collider[] {
    return this._query.queryPoint(point, filter);
  }

  /** Colliders whose AABB overlaps `bounds`. Writes into `out` (cleared) if given. */
  public queryAabb(bounds: AabbLike, filter?: QueryFilter, out?: Collider[]): Collider[] {
    return this._query.queryAabb(bounds, filter, out);
  }

  /** Invoke `callback` for each collider whose AABB overlaps `bounds`. Allocation-free. */
  public forEachAabbHit(bounds: AabbLike, filter: QueryFilter | undefined, callback: (collider: Collider) => void): void {
    this._query.forEachAabbHit(bounds, filter, callback);
  }

  /** Nearest collider entry hit by the ray, or `null`. Solids containing the origin are ignored. */
  public rayCast(origin: Readonly<PointLike>, direction: Readonly<PointLike>, filter?: QueryFilter, maxDistance?: number): RayHit | null {
    return this._query.rayCast(origin, direction, filter, maxDistance);
  }

  /** All collider entry hits along the ray, sorted by distance. Solids containing the origin are ignored. Writes into `out` (cleared) if given. */
  public rayCastAll(
    origin: Readonly<PointLike>,
    direction: Readonly<PointLike>,
    filter?: QueryFilter,
    out?: RayHit[],
    maxDistance?: number,
  ): RayHit[] {
    return this._query.rayCastAll(origin, direction, filter, out, maxDistance);
  }

  /** Colliders overlapping `shape` placed at `position`/`angle`. Fresh array. */
  public overlapShape(shape: AnyShape, position: Readonly<PointLike>, filter?: QueryFilter, angle?: number): Collider[] {
    return this._query.overlapShape(shape, position, filter, angle);
  }

  /**
   * Translates `shape` from `position` by `displacement` and returns the first
   * collider in its way, or `null` when the whole motion is free. The cast is
   * exact and translation-only, the same sweep {@link PhysicsBody.isBullet}
   * relies on, so thin geometry cannot be skipped however long the motion is.
   *
   * Static, kinematic and dynamic colliders block alike, at their current
   * placement. Sensors block only with {@link ShapeCastOptions.includeSensors}.
   * Chains stay one-sided: a shape crossing a chain from its back face passes.
   *
   * A collider the shape already overlaps or touches at `position` is reported with
   * {@link ShapeCastHit.initialOverlap} set and fraction `0` - but only when the
   * displacement does not lead out of it, so a shape resting against a wall
   * can still cast along it or away from it. With a zero displacement the cast
   * reports the deepest such overlap, or `null`.
   *
   * Pass `out` to reuse a hit object; the cast then allocates nothing.
   *
   * @throws TypeError for a segment or chain, which enclose no area to cast.
   * @throws RangeError for a non-finite position or displacement.
   *
   * @example
   * ```ts
   * const hit = world.shapeCast(new CircleShape(8), body.position, { x: 0, y: 120 }, { exclude: [body] });
   *
   * if (hit !== null && !hit.initialOverlap) {
   *   console.log(`ground ${hit.distance}px below, normal`, hit.normal);
   * }
   * ```
   */
  public shapeCast(
    shape: AnyShape,
    position: Readonly<PointLike>,
    displacement: Readonly<PointLike>,
    options?: ShapeCastOptions,
    out?: ShapeCastHit,
  ): ShapeCastHit | null {
    this._assertAlive();

    return this._query.shapeCast(shape, position, displacement, options, out);
  }

  /** @internal - the query engine, for controllers that cast bodies through it. */
  public get _queries(): QueryEngine {
    return this._query;
  }

  /** @internal - run `controller` at the start of every fixed step until it is removed. */
  public _addStepController(controller: StepController): void {
    this._assertAlive();

    if (!this._stepControllers.includes(controller)) {
      this._stepControllers.push(controller);
    }
  }

  /** @internal */
  public _removeStepController(controller: StepController): void {
    const index = this._stepControllers.indexOf(controller);

    if (index !== -1) {
      this._stepControllers.splice(index, 1);
    }
  }

  /** Records the registry that owns this world's stepping and teardown. */
  public onAttach(context: SystemContext): void {
    this._assertAlive();
    this._sceneMembership = new SceneWorldMembership(context, this);
  }

  /** Releases automatically resolved bodies when the registry lets go of this world. */
  public onDetach(): void {
    const membership = this._sceneMembership;
    this._sceneMembership = null;
    membership?.detach();
  }

  /**
   * Release every body, collider, binding and backend resource. Changes queued
   * from an event callback are applied first; if one of them throws, the world
   * is still fully released and the first such error is rethrown afterwards.
   * If registered as a system, the destroyed world is removed from its registry.
   */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    // Apply queued commands first: a body added (or a collider registered)
    // from inside the event dispatch that triggered this destroy() is not in
    // `_bodies` yet, and clearing `_commands` without running them first would
    // leave it reporting `attached === true` / `destroyed === false` forever.
    // A command that throws is reported only once the teardown below is done,
    // so a failure there never leaves a half-destroyed world.
    let drainFailed = false;
    let drainFailure: unknown;

    try {
      this._drainCommands();
    } catch (error) {
      drainFailed = true;
      drainFailure = error;
    }

    // Mark colliders before their bodies: a collider that still reported
    // `destroyed === false` while `collider.body.destroyed === true` would look
    // usable after the world that owned it is gone. Walk each body's own list
    // rather than `this._colliders`, so colliders whose deferred registration
    // never ran are covered too. `_backend.destroy()` below releases their
    // broad-phase proxies.
    destroyWorldBodies(this._bodies, this._colliders, this._detectionColliders);
    this._leafScratch.length = 0;
    this._joints.length = 0;
    this._activeJoints.length = 0;
    this._steppedBodies.length = 0;
    this._ccdCandidates.length = 0;
    this._islandParent.length = 0;
    this._islandMinSleep.length = 0;
    this._uncollidableJointPairs.clear();
    this._commands.length = 0;
    this._stepControllers.length = 0;
    this._pendingColliderRemovals.clear();
    this._pendingBodyRemovals.clear();
    this._pendingJoints.clear();
    this._bindings.clear();
    this._query.clear();
    this._backend.destroy();
    this.onCollisionStart.destroy();
    this.onCollisionEnd.destroy();
    this.onContactSolved.destroy();
    this._solvedContacts.length = 0;
    this.onSensorEnter.destroy();
    this.onSensorExit.destroy();

    try {
      this._sceneMembership?.removeWorld();
    } catch (error) {
      if (!drainFailed) {
        throw error;
      }
    }

    if (drainFailed) {
      throw drainFailure;
    }
  }

  // ── BodyOwner ──────────────────────────────────────────────────────────

  /** @internal */
  public _allocateColliderId(): number {
    return this._nextColliderId++;
  }

  /** @internal */
  public _registerCollider(collider: Collider): void {
    this._defer(() => {
      // A body removed after queueing this registration has already left;
      // registering now would leave a live collider behind for a body the
      // world no longer steps, and register it twice on re-add.
      if (collider.destroyed || !collider.body._isMemberOf(this)) {
        return;
      }

      this._colliders.push(collider);

      const edges = collider.chainEdges;

      if (edges === null) {
        this._detectionColliders.push(collider);

        return;
      }

      for (const edge of edges) {
        this._detectionColliders.push(edge);
      }
    });
  }

  // ── internals ──────────────────────────────────────────────────────────

  /** The detection backend (internal; consumed by the debug draw layer). */
  public get backend(): PhysicsBackend {
    return this._backend;
  }

  private _dispatchEvents(): void {
    this._dispatching = true;

    try {
      dispatchContactEvents(this._backend.contactGraph, this);

      for (const event of this._solvedContacts) {
        this.onContactSolved.dispatch(event);
      }
    } finally {
      this._solvedContacts.length = 0;
      this._dispatching = false;
    }
  }

  /**
   * Accumulate per-body sleep timers and put/keep islands of resting bodies
   * asleep so a stack sleeps and wakes as one unit. An island is a connected
   * component of dynamic bodies joined by touching solid contacts (static and
   * kinematic bodies are boundaries, not nodes); it sleeps once every member has
   * stayed below the sleep thresholds for `timeToSleep`, and wakes the instant
   * any member does (e.g. an awake body merges into it via a new contact).
   * A boundary that is itself moving resets the sleep timer of every dynamic
   * body it touches, so a platform keeps its passengers awake however slowly it
   * travels; so does a contact whose overlap the push-out is still working off,
   * because that push-out moves bodies without showing up in their velocity and
   * a body would otherwise be frozen embedded. Deterministic: union-find roots
   * break ties by lower index and the contact set is id-sorted.
   */
  private _updateSleeping(dt: number): void {
    const bodies = this._bodies;
    const count = bodies.length;
    const parent = this._islandParent;
    const minSleep = this._islandMinSleep;
    const timeToSleep = this.timeToSleep;
    // Whether every dynamic body is already asleep. A sleeping body's timer is
    // frozen at or above `timeToSleep` - the only thing that lowers it is
    // `_unionContactIslands`, which wakes it in the same pass - and
    // `timeToSleep` cannot be raised under it. So no island can hold a member
    // below the threshold, every sleep decision below would come out as it
    // already stands, and the pass has nothing left to do. Tracked while the
    // loop below runs anyway.
    let settled = true;

    // Assign dense indices, reset the union-find, and accumulate sleep timers for
    // awake dynamic bodies (a sleeping body's timer stays frozen ≥ timeToSleep).
    for (let i = 0; i < count; i++) {
      const body = bodies[i]!;

      body._islandIndex = i;
      parent[i] = i;
      minSleep[i] = Infinity;

      if (body.type === 'dynamic' && !body.isSleeping) {
        body._accumulateSleepTime(dt, this.sleepLinearVelocity, this.sleepAngularVelocity);
        settled = false;
      }
    }

    parent.length = count;
    minSleep.length = count;

    // A contact that zeroes a sleep timer is the one way a fully settled world
    // still has a wake decision to make, so it cancels the shortcut.
    if (!this._unionContactIslands(dt) && settled) {
      return;
    }

    // Joints couple their two bodies into the same island (sleep/wake together).
    for (const joint of this._joints) {
      const bodyA = joint.bodyA;
      const bodyB = joint.bodyB;

      if (joint.enabled && bodyA.type === 'dynamic' && bodyB.type === 'dynamic') {
        this._union(bodyA._islandIndex, bodyB._islandIndex);
      }
    }

    // Per-island minimum sleep time over its dynamic members.
    for (let i = 0; i < count; i++) {
      const body = bodies[i]!;

      if (body.type === 'dynamic') {
        const root = this._find(i);

        if (body._sleepTime < minSleep[root]!) {
          minSleep[root] = body._sleepTime;
        }
      }
    }

    // Sleep an island iff every member has rested for `timeToSleep`; otherwise
    // wake it (which also wakes any member dragged awake by a fresh contact).
    for (let i = 0; i < count; i++) {
      const body = bodies[i]!;

      if (body.type === 'dynamic') {
        body._setSleeping(minSleep[this._find(i)]! >= timeToSleep);
      }
    }
  }

  /**
   * Union dynamic↔dynamic solid contacts into islands. A dynamic body touching a
   * MOVING static/kinematic body has its sleep timer reset instead: those types
   * are island boundaries, not members, so nothing else would keep the passenger
   * of a slow-moving platform awake - and the solver skips a contact whose
   * dynamic side is asleep, letting the platform drive straight through it.
   *
   * The same traversal resets the sleep timer of both sides of a contact the
   * push-out is still working off (see {@link isUnresolved}), so the island it
   * belongs to stays awake until the overlap has reached the depth the contact's
   * own load holds it at.
   *
   * Returns whether any sleep timer was reset.
   */
  private _unionContactIslands(dt: number): boolean {
    let reset = false;

    for (const contact of this._backend.contactGraph.solidContacts) {
      // A contact the modifier disabled carries no load this step, so it neither
      // forms an island, nor keeps a passenger of a moving platform awake, nor
      // has an overlap anything is going to resolve.
      if (!contact.enabled) {
        continue;
      }

      const bodyA = contact.a.body;
      const bodyB = contact.b.body;
      const dynamicA = bodyA.type === 'dynamic';
      const dynamicB = bodyB.type === 'dynamic';

      if (dynamicA && dynamicB) {
        this._union(bodyA._islandIndex, bodyB._islandIndex);
      } else if (dynamicA && isMovingBoundary(bodyB)) {
        bodyA._sleepTime = 0;
        reset = true;
      } else if (dynamicB && isMovingBoundary(bodyA)) {
        bodyB._sleepTime = 0;
        reset = true;
      }

      // Unresolved overlap only matters where there is a dynamic body to hold
      // awake; a static↔static pair reaches the contact set but has no sleep
      // decision to gate.
      if ((dynamicA || dynamicB) && isUnresolved(contact, dt)) {
        if (dynamicA) {
          bodyA._sleepTime = 0;
        }

        if (dynamicB) {
          bodyB._sleepTime = 0;
        }

        reset = true;
      }
    }

    return reset;
  }

  /** Union-find union by lower index (deterministic roots). */
  private _union(a: number, b: number): void {
    const rootA = this._find(a);
    const rootB = this._find(b);

    if (rootA < rootB) {
      this._islandParent[rootB] = rootA;
    } else if (rootB < rootA) {
      this._islandParent[rootA] = rootB;
    }
  }

  /** Union-find find with path halving. */
  private _find(index: number): number {
    const parent = this._islandParent;

    while (parent[index]! !== index) {
      const grandparent = parent[parent[index]!]!;
      parent[index] = grandparent;
      index = grandparent;
    }

    return index;
  }

  /** Build each joint's per-frame constraint data and collect the active ones (once per fixed step). */
  private _prepareJoints(h: number, contactHertz: number, dampingRatio: number): void {
    // Twice the contact stiffness: a joint is the harder constraint of the two,
    // and the pair has to stay separable or the softer one is solved away.
    const rigid = softConstraint(2 * contactHertz, dampingRatio, h);
    const active = this._activeJoints;

    active.length = 0;

    for (const joint of this._joints) {
      joint._prepare(h, rigid);

      // Read after `_prepare` rather than derived from the body states before
      // it: a joint may find nothing to solve while preparing (a slack rope
      // limit) and clear the flag itself.
      if (joint._active) {
        active.push(joint);
      }
    }
  }

  /** Re-apply each active joint's accumulated impulse (each sub-step). */
  private _warmStartJoints(): void {
    for (const joint of this._activeJoints) {
      joint._warmStart();
    }
  }

  /** One joint velocity pass over the active joints (each sub-step, after the contacts). */
  private _solveJoints(useBias: boolean): void {
    for (const joint of this._activeJoints) {
      joint._solve(useBias);
    }
  }

  /** Whether any dynamic body is flagged for continuous collision (bullet mode). */
  private _hasBullets(): boolean {
    for (const body of this._bodies) {
      if (body.isBullet && body.type === 'dynamic') {
        return true;
      }
    }

    return false;
  }

  /** Snapshot each bullet's centre of mass at the start of the fixed step (the swept-test origin). */
  private _recordBulletPositions(): void {
    for (const body of this._bodies) {
      if (body.isBullet && body.type === 'dynamic') {
        body._ccdPrevX = body.worldCenterOfMassX;
        body._ccdPrevY = body.worldCenterOfMassY;
      }
    }
  }

  /**
   * Shape-cast each bullet's colliders along this fixed step's motion against
   * every other body's colliders; if any would cross one, clamp the body at the
   * earliest impact and exchange a mass-weighted normal impulse with the
   * target, using their relative velocity and combined restitution. The sweep
   * is an exact translation-only cast of the full shapes
   * (Minkowski ray for circles, swept SAT for polygon pairs) - the step's
   * rotation is applied before the sweep, not swept through. Pairs already
   * overlapping at the start of the step are skipped: the discrete solver owns
   * them (that hand-off is what lets a landed bullet rest on real contacts).
   * Filters and sensors behave exactly as in the discrete narrow phase.
   */
  private _advanceBullets(): void {
    // `_finalizePosition` moved collider geometry after this step's detection
    // pass, so the index's leaves are stale for the sweep queries below. A leaf
    // whose tight AABB is still inside its fat one costs nothing to re-sync.
    this._backend.spatialIndex?.sync(this._detectionColliders);

    for (const body of this._bodies) {
      if (!body.isBullet || body.type !== 'dynamic' || body.isSleeping) {
        continue;
      }

      // The step's centre-of-mass motion; every collider translated by it too.
      const dx = body.worldCenterOfMassX - body._ccdPrevX;
      const dy = body.worldCenterOfMassY - body._ccdPrevY;
      const distance = Math.hypot(dx, dy);

      if (distance < 1e-6) {
        continue;
      }

      const blocked = this._sweepBulletColliders(body, dx, dy);

      if (blocked === null) {
        continue;
      }

      // Clamp the step's translation at the impact, overshooting by a small
      // embed along the motion (a pure translation - the rotation is already
      // applied) so the next step's detection forms a real discrete contact.
      const best = this._ccdBestHit;
      const clampDistance = Math.min(distance, best.t * distance + ccdEmbed);

      if (clampDistance < distance) {
        const pullBack = (clampDistance - distance) / distance;

        body._correctPosition(dx * pullBack, dy * pullBack);

        // The clamp pulled this body back behind the pose the index was synced
        // from; refresh just its own leaves so a later bullet's query still sees it.
        this._backend.spatialIndex?.sync(this._detectionLeavesOf(body));
      }

      const other = blocked.body;
      const vn =
        (body.linearVelocityX - other.linearVelocityX) * best.normalX + (body.linearVelocityY - other.linearVelocityY) * best.normalY;

      if (vn < 0) {
        const restitution = vn < -ccdRestitutionThreshold ? Math.max(this._bulletRestitution(body), blocked.restitution) : 0;
        const impulse = (-(1 + restitution) * vn) / (body.invMass + other.invMass);

        body.applyImpulse(impulse * best.normalX, impulse * best.normalY);
        other.applyImpulse(-impulse * best.normalX, -impulse * best.normalY);
      }
    }
  }

  /**
   * Find the earliest impact for a bullet whose colliders translated by
   * `(dx, dy)` this step. Each of the bullet's colliders queries the broad
   * phase with its swept AABB, so the pass costs what the geometry around the
   * bullet's path costs - not one iteration per collider in the world. Returns
   * the blocking collider (with the impact written into {@link _ccdBestHit}),
   * or `null` when nothing blocks the motion.
   */
  private _sweepBulletColliders(body: PhysicsBody, dx: number, dy: number): Collider | null {
    const hit = this._ccdSweepHit;
    const best = this._ccdBestHit;
    const swept = this._ccdSweptAabb;
    const spatialIndex = this._backend.spatialIndex;
    let blocked: Collider | null = null;

    best.t = Infinity;

    for (const collider of body.colliders) {
      if (collider.isSensor) {
        continue; // Sensors never block — not even their own body's motion.
      }

      if (__DEV__) {
        warnUnsweptBulletShape(collider, this._warnedUnsweptKinds);
      }

      // The collider's end-pose AABB unioned with its start pose; anything
      // outside it cannot be hit, so no narrow-phase sweep runs.
      const aabb = collider.aabb;

      swept.minX = dx > 0 ? aabb.minX - dx : aabb.minX;
      swept.maxX = dx < 0 ? aabb.maxX - dx : aabb.maxX;
      swept.minY = dy > 0 ? aabb.minY - dy : aabb.minY;
      swept.maxY = dy < 0 ? aabb.maxY - dy : aabb.maxY;

      // Tree hits are keyed on the leaves' fat AABBs, so the candidate set is a
      // conservative superset - the exact `aabbOverlap` below still decides.
      // A backend without a spatial index falls back to the full collider list.
      const candidates = spatialIndex === undefined ? this._detectionColliders : spatialIndex.queryAabb(swept, this._ccdCandidates);

      this._ccdBroadPhaseCandidates += candidates.length;

      for (const other of candidates) {
        // A chain edge proxy blocks under its chain's material and filter, and
        // reports the chain as the blocking collider - the sweep never hands a
        // caller a solver-side proxy.
        const target = authoredCollider(other);

        // Sweep against every other body (static, kinematic, dynamic) under the
        // discrete narrow phase's rules: sensors never block, filtered pairs never collide.
        // The same pair filter the discrete path applies. CCD is a second
        // collision path, not a second collision semantics: a bullet whose
        // joint took it out of collision with its neighbour must not be stopped
        // by that neighbour's swept shape either.
        if (
          target.isSensor ||
          other.body === body ||
          !shouldCollide(collider.filter, target.filter) ||
          this._uncollidableJointPairs.has(bodyPairKey(body.id, other.body.id))
        ) {
          continue;
        }

        if (!aabbOverlap(swept, other.aabb)) {
          continue;
        }

        this._ccdSweepTests++;

        if (sweepProxies(collider, dx, dy, other, hit) && hit.t < best.t) {
          best.t = hit.t;
          best.normalX = hit.normalX;
          best.normalY = hit.normalY;
          blocked = target;
        }
      }
    }

    return blocked;
  }

  /** The highest restitution among a body's colliders (its CCD bounce factor). */
  private _bulletRestitution(body: PhysicsBody): number {
    let restitution = 0;

    for (const collider of body.colliders) {
      if (collider.restitution > restitution) {
        restitution = collider.restitution;
      }
    }

    return restitution;
  }

  /**
   * Run `command` now, or queue it while inside an event dispatch. The queue is
   * drained once per `step`/`fixedUpdate` call, after every fixed step that call
   * ran, so a command issued from a callback of a multi-step advance applies at
   * the end of that advance rather than between its steps.
   */
  private _defer(command: () => void): void {
    if (this._dispatching) {
      this._commands.push(command);
    } else {
      command();
    }
  }

  private _drainCommands(): void {
    if (this._commands.length === 0) {
      return;
    }

    const commands = this._commands.splice(0);
    let failed = false;
    let failure: unknown;

    // Every queued command runs even when one throws: a command skipped here
    // is lost for good, and the state it settles - a pending removal, a
    // pending joint - would stay half-applied.
    for (const command of commands) {
      try {
        command();
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
    }

    if (failed) {
      throw failure;
    }
  }

  private _removeBody(body: PhysicsBody): void {
    assertDestructionOwner(body, this);

    const index = this._bodies.indexOf(body);

    if (index === -1) {
      // Never added (created and destroyed within the same dispatch) - still
      // tear down its colliders and mark it dead.
      this._teardownBody(body);

      return;
    }

    this._bodies.splice(index, 1);
    this._teardownBody(body);
  }

  private _teardownBody(body: PhysicsBody): void {
    // A joint left behind would keep constraining a destroyed body every step,
    // and its entry in the uncollidable-pair map would outlive everything that
    // could ever release it - a claim on a pair that can no longer exist, held
    // for as long as the world does.
    this._removeJointsOf(body);

    for (const collider of body.colliders) {
      this._detachCollider(collider);
    }

    this._backend.contactGraph.sealRemovalEnds();
    this._bindings.unbind(body);
    body._markDestroyed();
  }

  /** Drop every joint incident to `body`, releasing the pair claims they held. */
  private _removeJointsOf(body: PhysicsBody): void {
    for (let index = this._joints.length - 1; index >= 0; index -= 1) {
      const joint = this._joints[index];

      if (joint === undefined || (joint.bodyA !== body && joint.bodyB !== body)) {
        continue;
      }

      this._joints.splice(index, 1);
      this._holdPairApart(joint, -1);
      // The body on the other side loses a constraint it was resting against.
      (joint.bodyA === body ? joint.bodyB : joint.bodyA).wake();
    }
  }

  /** Whether a live joint of this world constrains `body`. */
  private _isJointed(body: PhysicsBody): boolean {
    for (const joint of this._joints) {
      if (joint.bodyA === body || joint.bodyB === body) {
        return true;
      }
    }

    for (const joint of this._pendingJoints) {
      if (joint.bodyA === body || joint.bodyB === body) {
        return true;
      }
    }

    return false;
  }

  private _removeCollider(collider: Collider): void {
    assertDestructionOwner(collider.body, this);

    this._detachCollider(collider);
    this._backend.contactGraph.sealRemovalEnds();
    collider.body._removeCollider(collider);
  }

  private _detachCollider(collider: Collider): void {
    this._leaveDetection(collider);
    collider._markDestroyed();
  }

  /** Take a collider (and a chain's edge proxies) out of every world structure, waking what touched it. */
  private _leaveDetection(collider: Collider): void {
    const index = this._colliders.indexOf(collider);

    if (index !== -1) {
      this._colliders.splice(index, 1);
    }

    this._wakeTouchingBodies(collider);

    const edges = collider.chainEdges;

    if (edges === null) {
      this._removeDetectionCollider(collider);
    } else {
      for (const edge of edges) {
        this._removeDetectionCollider(edge);
      }
    }
  }

  /** Take a body out of the world without destroying it; see {@link remove}. */
  private _detachBody(body: PhysicsBody): void {
    const index = this._bodies.indexOf(body);

    if (index !== -1) {
      this._bodies.splice(index, 1);
    }

    for (const collider of body.colliders) {
      this._leaveDetection(collider);
    }

    // Before the ids are reset: the seal sorts by them.
    this._backend.contactGraph.sealRemovalEnds();
    this._bindings.unbind(body);
    body._detachFromWorld();
  }

  /** Drop one broad-phase leaf: an authored collider, or one chain edge proxy. */
  private _removeDetectionCollider(collider: Collider): void {
    const index = this._detectionColliders.indexOf(collider);

    if (index !== -1) {
      this._detectionColliders.splice(index, 1);
    }

    this._backend.removeCollider(collider);
  }

  /**
   * The broad-phase leaves of one body - its colliders, with a chain replaced by
   * its edge proxies. Returns pooled scratch, valid until the next call.
   */
  private _detectionLeavesOf(body: PhysicsBody): Collider[] {
    const leaves = this._leafScratch;

    leaves.length = 0;

    for (const collider of body.colliders) {
      const edges = collider.chainEdges;

      if (edges === null) {
        leaves.push(collider);

        continue;
      }

      for (const edge of edges) {
        leaves.push(edge);
      }
    }

    return leaves;
  }

  /**
   * Wake every dynamic body still touching `collider` at the moment it leaves
   * the world. A sleeping body's sleep timer is frozen, so the island pass alone
   * can never re-open its sleep decision: losing the support it rested on just
   * removes a contact, and the island (now smaller, or a lone body) still reports
   * a long-expired timer and is put straight back to sleep - a stack whose floor,
   * platform or bottom box is destroyed would hang in mid-air forever. Kinematic
   * and static supports are the sharp edge, since they are island boundaries
   * rather than nodes and so are invisible to wake propagation, but the same hole
   * exists for a dynamic support. Waking the far side of each contact is enough:
   * the woken body's reset timer propagates through the rest of its sleeping
   * island on the next step, exactly like any other wake event.
   */
  private _wakeTouchingBodies(collider: Collider): void {
    for (const contact of this._backend.contactGraph.solidContacts) {
      let other: Collider;

      if (contact.ownerA === collider) {
        other = contact.ownerB;
      } else if (contact.ownerB === collider) {
        other = contact.ownerA;
      } else {
        continue;
      }

      // Only reached for a collider that is part of a live contact, so it is
      // attached and `body` cannot throw - a free-standing collider (a body
      // destroyed before it was ever stepped) has no contacts to match.
      if (other.body.type === 'dynamic') {
        other.body.wake();
      }
    }
  }

  private _assertCanAdvance(): void {
    this._assertAlive();

    this._bindings.assertNotSamplingNodePose();

    if (this._dispatching) {
      throw new Error('PhysicsWorld: cannot advance during event dispatch.');
    }
  }

  private _assertAlive(): void {
    if (this._destroyed) {
      throw new Error('PhysicsWorld: the world has been destroyed.');
    }
  }
}
