import type { MotionWarp3D, WarpedMotion3D } from '#animation/3d/MotionWarp3D';
import type { Vector3Like as V } from '#math/Vector3';

import type { Body } from './Body';
import type { CharacterController3D } from './CharacterController3D';
import { dot, Rot, scalar, squared, validate, Vec } from './math';
import type { RayHit3D } from './RayQuery';

/** Identifies the movement needed to cross an obstacle, from a step or jump to a vault, mantle or grab. */
export type TraversalKind3D = 'step' | 'jump' | 'vault' | 'mantle' | 'grab';

/** Bounds which obstacles a character can traverse using reach, clearance, drop distance and action-specific heights. */
export interface TraversalLimits3D {
  /** Maximum horizontal travel and drop from the current soles, in meters. */
  distance: number;
  drop: number;
  /** Height above the higher endpoint of a parabolic jump, also bounds its rise. */
  jumpHeight: number;
  vaultHeight: number;
  mantleHeight: number;
  /** Vertical distance from soles to grip while hanging. */
  hangHeight: number;
  /** Horizontal reach to the lip, measured from the capsule center. */
  reach: number;
  /** Extra lift above the obstacle for step, vault and mantle. */
  clearance: number;
  /** Maximum difference between requested and probed landing height. */
  tolerance?: number;
}

/** Describes the intended landing and facing direction of a traversal and any grip or hanging position it requires. */
export interface TraversalTarget3D {
  readonly kind: TraversalKind3D;
  /** World foot position, unit forward vector and optional lip contact. */
  readonly landing: V;
  readonly forward: V;
  readonly grip: V | null;
  readonly hang: V | null;
}

type Outcome = 'running' | 'complete' | 'failed';
const down = new Vec(0, -1, 0);
const smooth = (t: number): number => t * t * (3 - 2 * t);

// Keep both identity and pose. A stale operation must never follow a replaced or moving ledge.
const watch = (hit: RayHit3D): (() => boolean) => {
  const { collider, body } = hit;
  const { id, geometryEpoch } = body as Body;
  const { layer, mask, group } = collider;
  const p = new Vec().copy(body.position);
  const q = new Rot().copy(body.rotation);

  return () =>
    body.active &&
    body.attached &&
    !collider.destroyed &&
    body.id === id &&
    (body as Body).geometryEpoch === geometryEpoch &&
    squared(p, body.position) === 0 &&
    squared(q, body.rotation) === 0 &&
    q.w === body.rotation.w &&
    !collider.sensor &&
    collider.layer === layer &&
    collider.mask === mask &&
    collider.group === group;
};

interface Route extends TraversalTarget3D {
  readonly start: V;
  readonly finish: V;
  readonly apex: number;
  readonly warp: WarpedMotion3D | null;
  readonly valid: () => boolean;
}

const sample = (route: Route, t: number, out: Vec): Vec => {
  const { start, finish, hang, kind, apex } = route;

  if (route.warp) {
    return out.copy(route.warp.position(t * route.warp.duration));
  }

  if (kind === 'jump') {
    out.sub(finish, start).scale(t).add(start);
    // Quadratic through the endpoints with an apex at the requested height.
    const lift = Math.sqrt(apex - start.y) + Math.sqrt(apex - finish.y);
    out.y += lift * lift * t * (1 - t);

    return out;
  }

  if (hang && t <= 0.3) {
    return out
      .sub(hang, start)
      .scale(smooth(t / 0.3))
      .add(start);
  }

  const from = hang ?? start;
  const phase = hang ? (t - 0.3) / 0.7 : t;
  const rise = kind === 'vault' ? 0.28 : 0.48;
  const fall = kind === 'vault' ? 0.7 : 0.85;

  if (phase < rise) {
    out.copy(from);
    out.y += (apex - from.y) * smooth(phase / rise);
  } else if (phase < fall) {
    out
      .sub(finish, from)
      .scale(smooth((phase - rise) / (fall - rise)))
      .add(from);
    out.y = apex;
  } else {
    out.copy(finish);
    out.y += (apex - finish.y) * smooth((1 - phase) / (1 - fall));
  }

  return out;
};

/** One optional motion owner per controller. Schedule instead of walking, once per fixed tick after physics. */
export class CharacterTraversal3D {
  private readonly limits: TraversalLimits3D;
  private route: Route | null = null;
  private readonly expected = new Vec();
  private readonly next = new Vec();
  private readonly delta = new Vec();
  private elapsed = 0;
  private duration = 1;
  private heading = 0;
  private holding = false;
  private waiting = false;

  public constructor(
    private readonly actor: CharacterController3D,
    limits: TraversalLimits3D,
  ) {
    this.limits = { ...limits };

    for (const n of [
      limits.distance,
      limits.drop,
      limits.jumpHeight,
      limits.vaultHeight,
      limits.mantleHeight,
      limits.hangHeight,
      limits.reach,
      limits.clearance,
      limits.tolerance ?? 0,
    ]) {
      scalar(n, 0, 1e6);
    }
  }

  public get active(): TraversalTarget3D | null {
    return this.route;
  }

  public get hanging(): boolean {
    return this.holding;
  }

  /** Last accepted visual yaw offset. Apply relative to the starting heading on the upright capsule. */
  public get yawOffset(): number {
    return this.heading;
  }

  public get progress(): number {
    return this.elapsed / this.duration;
  }

  /** Test a world-space foot destination without acquiring motion ownership. */
  public detect(kind: TraversalKind3D, to: V): TraversalTarget3D | null {
    return this.plan(kind, to);
  }

  private plan(kind: TraversalKind3D, to: V, clip?: MotionWarp3D, yaw = 0): Route | null {
    const { actor, limits } = this;
    validate(to);

    if (!['jump', 'vault', 'grab', 'step', 'mantle'].includes(kind)) {
      throw new RangeError('Unknown traversal kind.');
    }

    if (!actor.grounded || actor.stuck) {
      return null;
    }

    const start = new Vec().copy(actor.position);
    const forward = new Vec().sub(to, start);
    forward.y = 0;
    const distance = Math.sqrt(dot(forward, forward));

    if (distance < 1e-6 || distance > limits.distance) {
      return null;
    }

    forward.scale(1 / distance);
    const h = actor.centerHeight,
      skin = actor.skinWidth,
      sole = start.y - h - skin;
    const tolerance = limits.tolerance ?? 0.05;
    const origin = new Vec().copy(to);
    origin.y += tolerance + skin * 4;
    const floor = actor.probe(origin, down, 2 * tolerance + skin * 8);

    if (!floor || !actor.walkable(floor.normal) || Math.abs(floor.point.y - to.y) > tolerance + 1e-8) {
      return null;
    }

    const landing = new Vec().copy(floor.point);
    const rise = landing.y - sole;

    if (rise < -limits.drop - 1e-7) {
      return null;
    }

    const finish = new Vec().copy(landing);
    finish.y += h + skin + actor.radius * (1 / floor.normal.y - 1);
    let apex = Math.max(start.y, finish.y);
    let grip: Vec | null = null;
    let hang: Vec | null = null;
    let valid = watch(floor);

    if (kind === 'jump') {
      if (limits.jumpHeight === 0 || rise > limits.jumpHeight + 1e-7) {
        return null;
      }

      apex += limits.jumpHeight;
    } else {
      const obstacle = this.obstacle(kind, start, forward, distance, rise, sole, tolerance);

      if (!obstacle) {
        return null;
      }

      grip = obstacle.grip;
      hang = obstacle.hang;
      apex = Math.max(apex, grip.y + h + skin) + limits.clearance;
      const supported = valid;
      valid = () => supported() && obstacle.valid();
    }

    return this.preview(
      {
        kind,
        landing: Object.freeze(landing),
        forward: Object.freeze(forward),
        grip: Object.freeze(grip),
        hang: Object.freeze(hang),
        start: Object.freeze(start),
        finish: Object.freeze(finish),
        apex,
        valid,
      },
      clip,
      yaw,
    );
  }

  private preview(path: Omit<Route, 'warp'>, clip: MotionWarp3D | undefined, yaw: number): Route | null {
    const { actor } = this;
    const { start, finish } = path;
    const warp = clip?.match(start, finish, yaw) ?? null;

    if (clip && !warp) {
      return null;
    }

    const route = Object.freeze({ ...path, warp });
    // Reject low ceilings, occupied exits and intervening solids before leaving support.
    const p = new Vec().copy(start);

    for (let i = 1; i <= 24; i++) {
      sample(route, i / 24, this.next);

      if (
        (warp && squared(this.next, p) > ((warp.maxSpeed * warp.duration) / 24 + 1e-8) ** 2) ||
        actor.sweep(p, this.delta.sub(this.next, p))
      ) {
        return null;
      }

      p.copy(this.next);
    }

    return route;
  }

  private obstacleHeight(kind: TraversalKind3D): number {
    return kind === 'vault' ? this.limits.vaultHeight : this.limits.mantleHeight;
  }

  private obstacle(
    kind: TraversalKind3D,
    start: V,
    forward: V,
    distance: number,
    rise: number,
    sole: number,
    tolerance: number,
  ): { grip: Vec; hang: Vec | null; valid: () => boolean } | null {
    const { actor, limits } = this;
    const h = actor.centerHeight,
      skin = actor.skinWidth,
      origin = new Vec();
    const max = kind === 'step' ? actor.stepHeight : this.obstacleHeight(kind);

    if (!max || rise > max + 1e-7) {
      return null;
    }

    const front = actor.probe(origin.set(start.x, sole + skin * 4, start.z), forward, Math.min(distance, limits.reach));

    if (!front || dot(front.normal, forward) > -0.5) {
      return null;
    }

    const inset = Math.max(skin * 4, actor.radius * 0.08);
    origin.copy(front.point).add(forward, inset);
    origin.y = sole + max + skin * 4;
    const lip = actor.probe(origin, down, max + skin * 4);

    if (!lip || !actor.walkable(lip.normal) || lip.body !== front.body) {
      return null;
    }

    const grip = new Vec().copy(lip.point);
    const height = grip.y - sole;

    if (height <= skin || height > max + 1e-7) {
      return null;
    }

    if (kind === 'vault') {
      if (rise >= height - skin || distance - front.distance <= actor.radius) {
        return null;
      }
    } else if (Math.abs(height - rise) > tolerance + 1e-7 || distance - front.distance < inset) {
      return null;
    }

    let hang: Vec | null = null;

    if (kind === 'grab') {
      if (height <= limits.hangHeight || limits.hangHeight <= 0) {
        return null;
      }

      hang = new Vec().copy(grip).add(forward, -inset - (actor.radius + skin * 4) / -dot(front.normal, forward));
      hang.y = grip.y - limits.hangHeight + h;
    }

    const anchored = watch(lip),
      faced = watch(front);

    return { grip, hang, valid: () => anchored() && faced() };
  }

  /** A grab waits for climb() unless automatic continuation is requested. */
  public start(kind: TraversalKind3D, to: V, seconds: number, autoClimb = false): boolean {
    return this.begin(kind, to, seconds, autoClimb);
  }

  /** Traverse the matched native clip once. A warped grab follows the authored timing without a procedural pause. */
  public startWarped(kind: TraversalKind3D, to: V, clip: MotionWarp3D, yaw = 0): boolean {
    return this.begin(kind, to, clip.duration, true, clip, yaw);
  }

  private begin(kind: TraversalKind3D, to: V, seconds: number, autoClimb: boolean, clip?: MotionWarp3D, yaw = 0): boolean {
    scalar(seconds, 1e-6, 1e6);

    if (this.route) {
      return false;
    }

    const route = this.plan(kind, to, clip, yaw);

    if (!route) {
      return false;
    }

    this.route = route;
    this.heading = 0;
    this.duration = seconds;
    this.elapsed = 0;
    this.expected.copy(route.start);
    this.waiting = kind === 'grab' && !autoClimb;

    return true;
  }

  public climb(): boolean {
    if (!this.holding) {
      return false;
    }

    this.waiting = this.holding = false;

    return true;
  }

  /** Release at the last resolved position. The caller resumes gravity, including after failure. */
  public cancel(): void {
    this.route = null;
    this.holding = this.waiting = false;
  }

  public step(seconds: number): Outcome {
    scalar(seconds, 1e-6, 1);
    const { actor, route, expected, delta, next } = this;

    if (!route) {
      return 'failed';
    }

    const tolerance = Math.max(1e-7, actor.skinWidth * 2);

    // A large frame must not shortcut the arc or consume the entire climb in one move.
    if (seconds > this.duration / 8 || !route.valid() || squared(actor.position, expected) > tolerance * tolerance) {
      this.cancel();

      return 'failed';
    }

    const limit = this.waiting ? this.duration * 0.3 : this.duration;
    this.elapsed = limit - this.elapsed <= seconds + this.duration * 1e-12 ? limit : this.elapsed + seconds;
    this.holding = this.waiting && this.elapsed === limit;
    sample(route, this.progress, next);
    delta.sub(next, actor.position);

    if ((route.warp && squared(next, actor.position) > (route.warp.maxSpeed * seconds + 1e-8) ** 2) || actor.sweep(actor.position, delta)) {
      this.cancel();

      return 'failed';
    }

    actor.move(delta, seconds);
    expected.copy(next);

    if (actor.stuck || squared(actor.position, next) > tolerance * tolerance) {
      this.cancel();

      return 'failed';
    }

    this.heading = route.warp?.yaw(this.elapsed) ?? 0;

    if (this.elapsed < this.duration) {
      return 'running';
    }

    this.cancel();

    return actor.grounded ? 'complete' : 'failed';
  }

  /** Factory for NavigationActions. A rejected or superseded operation cannot cancel another owner. */
  public handler(kind: TraversalKind3D, seconds: number): (link: { readonly to: V }) => { step(dt: number): Outcome; cancel(): void } {
    return link => {
      const token = this.start(kind, link.to, seconds, true) ? this.route : null;

      return {
        step: dt => (token && token === this.route ? this.step(dt) : 'failed'),
        cancel: () => {
          if (token && token === this.route) {
            this.cancel();
          }
        },
      };
    };
  }
}
