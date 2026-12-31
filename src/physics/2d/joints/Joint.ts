import type { PhysicsBody } from '#physics/2d/PhysicsBody';

/**
 * Soft-constraint factors for one sub-step, as the solver's "soft step" uses
 * them: how fast a position error is turned into a bias velocity, how much of
 * the solved impulse is applied, and how much of the accumulated impulse is
 * relaxed away again.
 */
export interface JointSoftness {
  readonly biasRate: number;
  readonly massScale: number;
  readonly impulseScale: number;
}

/**
 * Soft factors for a constraint of `hertz` stiffness at `dampingRatio`, over a
 * sub-step of `h` seconds.
 *
 * The same formulation the contact solver uses. A joint asked for no stiffness
 * of its own still gets these rather than a raw Baumgarte term: an unscaled
 * `0.2 / h` bias applies the full position correction as a velocity every
 * sub-step and relaxes none of the impulse it accumulated, which a single joint
 * absorbs and a serial chain does not - each link hands its neighbour an
 * over-correction that the next sub-step corrects again.
 */
export const softConstraint = (hertz: number, dampingRatio: number, h: number): JointSoftness => {
  if (hertz <= 0) {
    return { biasRate: 0, massScale: 1, impulseScale: 0 };
  }

  const omega = 2 * Math.PI * hertz;
  const a1 = 2 * dampingRatio + h * omega;
  const a2 = h * omega * a1;
  const a3 = 1 / (1 + a2);

  return { biasRate: omega / a1, massScale: a2 * a3, impulseScale: a3 };
};

/** Options every joint accepts, whatever it constrains. */
export interface JointOptions {
  /** Detach above this endpoint load, in mass times pixels per second squared. */
  breakForce?: number;
  /** Detach above this moment about either mass center, in mass times squared pixels per second squared. */
  breakTorque?: number;
  /**
   * Whether the two bodies this joint connects also collide with each other.
   * Default `true`.
   *
   * `false` is what a chain, a ragdoll, a pendulum or a vehicle assembly
   * usually wants, and what Box2D defaults to: a joint already decides how its
   * two bodies may move relative to one another, so letting their touching
   * colliders push each other apart at the same time gives the pair two
   * constraint systems with different opinions, plus a contact per link that
   * nothing needs.
   *
   * The default is nevertheless `true`, which is the behaviour every joint has
   * had so far: an existing scene built against it would change shape under an
   * update that flipped it. Nothing else argues for `true` any more - a chain
   * of seven links and up used to gain energy without these contacts, and that
   * defect is fixed in the joint solver rather than damped by them - so the
   * default is a compatibility choice and is free to be revisited.
   *
   * Nothing about a contact is weakened under `true`: the narrow phase
   * produces it, the contact graph holds it, collision events fire, a
   * {@link ContactModifier} sees it and the solver resolves it, exactly as for
   * any unjointed pair.
   *
   * It is fixed at construction, and it follows the joint's presence in the
   * world rather than {@link Joint.enabled}: disabling a joint suspends its
   * constraint, and a ragdoll whose joints are momentarily disabled must not
   * start pushing its own limbs apart. Removing the joint from the world does
   * let the pair collide again, and both bodies are woken so they respond to it.
   */
  collideConnected?: boolean;
}

/** Maximum dynamic endpoint loads in the substep that detached the joint. */
export interface JointBreakEvent {
  readonly joint: Joint;
  readonly force: number;
  readonly torque: number;
}

class EndpointLoad {
  private _x = 0;
  private _y = 0;
  private _w = 0;
  private _dx = 0;
  private _dy = 0;
  private _dw = 0;

  public begin(body: PhysicsBody, warm: boolean): void {
    if (warm) {
      this._dx = this._dy = this._dw = 0;
    }

    this._x = body.linearVelocityX;
    this._y = body.linearVelocityY;
    this._w = body.angularVelocity;
  }

  public end(body: PhysicsBody): void {
    this._dx += body.linearVelocityX - this._x;
    this._dy += body.linearVelocityY - this._y;
    this._dw += body.angularVelocity - this._w;
  }

  public linear(body: PhysicsBody): number {
    return body.mass * Math.hypot(this._dx, this._dy);
  }

  public angular(body: PhysicsBody): number {
    return body.inertia * Math.abs(this._dw);
  }
}

const threshold = (value?: number): number => {
  if (value === undefined) {
    return Infinity;
  }

  if (!(value >= 0) || !Number.isFinite(value)) {
    throw new RangeError('Expected a finite nonnegative joint break threshold.');
  }

  return value;
};

class JointLoad {
  private readonly _a = new EndpointLoad();
  private readonly _b = new EndpointLoad();
  private readonly _force;
  private readonly _torque;

  public constructor(options: JointOptions) {
    this._force = threshold(options.breakForce);
    this._torque = threshold(options.breakTorque);
  }

  public begin(joint: Joint, warm: boolean): void {
    this._a.begin(joint.bodyA, warm);
    this._b.begin(joint.bodyB, warm);
  }

  public end(joint: Joint): void {
    this._a.end(joint.bodyA);
    this._b.end(joint.bodyB);
  }

  public finish(joint: Joint, h: number): JointBreakEvent | undefined {
    // Sample the net reaction across warm start, bias and relaxation, excluding other joints and contacts.
    const force = Math.max(this._a.linear(joint.bodyA), this._b.linear(joint.bodyB)) / h;
    const torque = Math.max(this._a.angular(joint.bodyA), this._b.angular(joint.bodyB)) / h;

    return force > this._force || torque > this._torque ? Object.freeze({ joint, force, torque }) : undefined;
  }
}

/**
 * Base class for a two-body constraint solved alongside contacts in the
 * sub-step loop. Concrete joints (distance, revolute, weld) implement the
 * three solver hooks; the world owns the joint list and drives them, and joins
 * the two bodies into one sleep island so a jointed pair sleeps and wakes
 * together.
 */
export abstract class Joint {
  /** First constrained body. */
  public readonly bodyA: PhysicsBody;
  /** Second constrained body. */
  public readonly bodyB: PhysicsBody;
  /** Whether {@link bodyA} and {@link bodyB} also collide with each other; see {@link JointOptions.collideConnected}. */
  public readonly collideConnected: boolean;
  /** When `false`, the joint is skipped by the solver (but still tracked by the world). */
  public enabled = true;

  /** @internal */
  public _isDriven?(): boolean;

  /** @internal */
  public _supportsGravity?(body: PhysicsBody, gx: number, gy: number): boolean;

  /**
   * @internal - whether this joint solves this frame. Set in {@link _prepare}
   * (disabled, sleeping or two static bodies → `false`), and read by the world
   * right after it to collect the joints the sub-steps actually have to touch.
   * A subclass may still clear it inside `_prepare` once it knows there is
   * nothing to solve (a slack rope limit, say).
   */
  public _active = false;

  /** @internal */
  public readonly _load?: JointLoad;

  protected constructor(bodyA: PhysicsBody, bodyB: PhysicsBody, collideConnected = true, options?: JointOptions) {
    this.bodyA = bodyA;
    this.bodyB = bodyB;
    this.collideConnected = collideConnected;

    if (options && (options.breakForce !== undefined || options.breakTorque !== undefined)) {
      this._load = new JointLoad(options);
    }
  }

  /**
   * @internal - build this frame's constraint data; called once per fixed step
   * after detection. `rigid` carries the solver's soft factors for a joint that
   * asks for no stiffness of its own.
   */
  public abstract _prepare(h: number, rigid: JointSoftness): void;
  /** @internal - discard impulses from an earlier registration or sub-step duration. */
  public abstract _resetImpulses(): void;
  /** @internal - re-apply the accumulated impulse; called each sub-step (TGS-Soft warm-start). */
  public abstract _warmStart(): void;
  /** @internal - one velocity pass; `useBias` is the soft-bias pass, `false` the relax pass. */
  public abstract _solve(useBias: boolean): void;
}

/** Build each joint's per-frame constraint data and collect the active ones (once per fixed step). */
export const prepareJoints = (joints: readonly Joint[], active: Joint[], h: number, contactHertz: number, dampingRatio: number): void => {
  // At twice the contact stiffness a joint is the harder constraint of the two,
  // and the pair has to stay separable or the softer one is solved away.
  const rigid = softConstraint(2 * contactHertz, dampingRatio, h);

  active.length = 0;

  for (const joint of joints) {
    joint._prepare(h, rigid);

    // Read after `_prepare` rather than derived from the body states before
    // it because a joint may find nothing to solve while preparing (a slack rope
    // limit) and clear the flag itself.
    if (joint._active) {
      active.push(joint);
    }
  }
};

/** Re-apply each active joint's accumulated impulse (each sub-step). */
export const warmStartJoints = (active: readonly Joint[]): void => {
  for (const joint of active) {
    joint._load?.begin(joint, true);
    joint._warmStart();
    joint._load?.end(joint);
  }
};
