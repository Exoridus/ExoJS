import type { Vector3Like } from '#math/Vector3';
import { ActiveTraversal, type NavigationActions, type NavigationFailure } from '#navigation/NavigationActions';

import { type NavigationLink3D, type NavigationProfile3D, validateProfile } from './bake';
import { distance, point } from './geometry';
import type { NavigationPath3D, NavigationQuery3D } from './NavigationQuery3D';

/** Synchronous, world-space foot motion. The application owns the actor. */
export interface NavigationMotion3D {
  readonly feet: Vector3Like;
  /** A grounded motor owns the vertical part of walking across a riser. */
  readonly resolvesSteps?: boolean;
  move(displacement: Vector3Like, seconds: number): void;
}

/** Structural subset of CharacterController3D. Pathfinding does not load a physics world. */
export interface NavigationController3D {
  readonly position: Vector3Like;
  readonly grounded: boolean;
  readonly groundNormal: Vector3Like;
  move(displacement: Vector3Like, seconds: number): void;
}

/** One horizontal intent per physics step. The controller resolves slopes, steps and ground snap. */
export class CharacterNavigation3D implements NavigationMotion3D {
  private readonly origin = { x: 0, y: 0, z: 0 };
  private readonly delta = { x: 0, y: 0, z: 0 };
  public readonly resolvesSteps = true;
  private readonly radius: number;
  private readonly centerHeight: number;

  public constructor(
    private readonly controller: NavigationController3D,
    dimensions: { readonly radius: number; readonly halfHeight: number },
    private readonly groundSpeed = 0.1,
  ) {
    this.radius = dimensions.radius;
    this.centerHeight = this.radius + dimensions.halfHeight;

    if (
      !Number.isFinite(groundSpeed) ||
      groundSpeed < 0 ||
      !Number.isFinite(this.centerHeight) ||
      !(this.radius > 0) ||
      dimensions.halfHeight < 0
    ) {
      throw new RangeError('Invalid capsule dimensions');
    }
  }

  public get feet(): Vector3Like {
    const p = this.controller.position;
    this.origin.x = p.x;
    // A sphere touching a slope stands higher above the plane at its centerline.
    const ny = this.controller.grounded ? this.controller.groundNormal.y : 1;
    this.origin.y = p.y - this.centerHeight - (ny > 0 ? this.radius * (1 / ny - 1) : 0);
    this.origin.z = p.z;

    return this.origin;
  }

  public move(displacement: Vector3Like, seconds: number): void {
    this.delta.x = displacement.x;
    // Keep a small downward intent at a riser, including exact tangencies.
    this.delta.y = -this.groundSpeed * seconds;
    this.delta.z = displacement.z;
    this.controller.move(this.delta, seconds);
  }
}

/** Sets how a spatial agent follows a path, detects stalled motion and hands traversal actions to the application. */
export interface NavigationAgentOptions3D {
  readonly speed: number;
  /** Optional physical limits. Reject a bake too permissive for this body. */
  readonly body?: NavigationProfile3D;
  /** When present, only these named handlers are offered. Otherwise traverse declares support for all kinds. */
  readonly actions?: NavigationActions<NavigationLink3D>;
  readonly tolerance?: number;
  readonly blockedSeconds?: number;
  /** Called instead of ordinary motion. Completion requires actual arrival at the exit. */
  readonly traverse?: (link: NavigationLink3D, seconds: number) => 'running' | 'complete' | 'failed';
}

/** Describes an agent's progress from waiting for a route through movement, special traversal and arrival or blockage. */
export type NavigationStatus3D = 'idle' | 'pending' | 'moving' | 'traversing' | 'arrived' | 'blocked' | 'unreachable' | 'partial';

/** Explicitly scheduled corridor follower. Call plan when budget permits and step after physics. */
export class NavigationAgent3D {
  private readonly traversal = new ActiveTraversal();
  private fault: NavigationFailure | null = null;
  private targetPolygon: number | undefined;
  private readonly offered = { has: (kind: string) => this.options.actions?.has(kind) ?? this.options.traverse !== undefined };
  private goal: Vector3Like | null = null;
  private route: NavigationPath3D | null = null;
  private state: NavigationStatus3D = 'idle';
  private index = 0;
  private stalled = 0;
  private retries = 0;
  private readonly tolerance: number;
  private readonly timeout: number;
  private readonly delta = { x: 0, y: 0, z: 0 };

  public constructor(
    private readonly query: NavigationQuery3D,
    private readonly motion: NavigationMotion3D,
    private readonly options: NavigationAgentOptions3D,
  ) {
    if (options.body) {
      const shape = options.body,
        baked = query.mesh.profile;
      validateProfile(shape);

      if (
        shape.height > baked.height ||
        shape.radius > baked.radius ||
        shape.stepHeight < baked.stepHeight ||
        shape.maxSlope < baked.maxSlope
      ) {
        throw new RangeError('Body incompatible with navigation bake');
      }
    }

    this.tolerance = options.tolerance ?? 0.035;
    this.timeout = options.blockedSeconds ?? 0.5;

    if (![options.speed, this.tolerance, this.timeout].every(n => Number.isFinite(n) && n > 0)) {
      throw new RangeError('Invalid navigation agent options');
    }
  }

  public get failure(): NavigationFailure | null {
    return this.fault;
  }

  public get status(): NavigationStatus3D {
    if (this.goal && this.state !== 'traversing' && this.route && this.route.revision !== this.query.revision) {
      return 'pending';
    }

    return this.state;
  }

  public get path(): NavigationPath3D | null {
    return this.route;
  }

  /** Queue a world-space foot target, or cancel with null. Cancels an active named operation. The application owns legacy callback cleanup. */
  public setDestination(goal: Vector3Like | null, goalPolygon?: number): void {
    this.traversal.cancel();
    this.targetPolygon = goalPolygon;
    this.fault = null;
    this.goal = goal ? point(goal) : null;
    this.state = this.goal ? 'pending' : 'idle';
    this.route = null;
    this.retries = 0;
  }

  /** At most one bounded search. Retry a partial result explicitly with a larger budget. */
  public plan(maxExpandedNodes = 2048): void {
    if (!this.goal || this.state === 'traversing') {
      return;
    }

    this.fault = null;
    this.route = this.query.findPath(this.motion.feet, this.goal, {
      maxExpandedNodes,
      actions: this.offered,
      ...(this.targetPolygon !== undefined && { goalPolygon: this.targetPolygon }),
    });
    this.index = 0;
    this.stalled = 0;
    this.state = this.route.status === 'found' ? 'moving' : 'unreachable';

    if (this.route.status === 'partial') {
      this.state = 'partial';
    }
  }

  private near(p: Vector3Like, walking: boolean): boolean {
    const feet = this.motion.feet;

    return (
      Math.hypot(feet.x - p.x, feet.z - p.z) <= this.tolerance &&
      Math.abs(feet.y - p.y) <= this.tolerance + (walking && this.motion.resolvesSteps === true ? this.query.mesh.profile.stepHeight : 0)
    );
  }

  /** Advance the current plan by one fixed tick. Pending agents wait for plan(). */
  public step(seconds: number): void {
    if (!(seconds >= 1e-6 && seconds <= 1)) {
      throw new RangeError('Expected a positive fixed step of at most one second');
    }

    if (!this.route || (this.status !== 'moving' && this.status !== 'traversing')) {
      return;
    }

    const points = this.route.points;

    while (this.index < points.length) {
      const { link, position } = points[this.index]!;

      if (link) {
        this.traverse(link, seconds);

        return;
      }

      if (this.near(position, this.index < points.length - 1 && !points[this.index + 1]?.link)) {
        this.index++;
        this.stalled = 0;
        continue;
      }

      const p = this.motion.feet;

      // Reject a push outside the current segment before steering through a wall.
      if (
        this.index > 0 &&
        offSegment(p, points[this.index - 1]!.position, position, Math.max(this.tolerance * 2, this.query.mesh.profile.radius))
      ) {
        this.state = 'pending';

        return;
      }

      this.walk(p, position, seconds);

      return;
    }

    this.goal = null;
    this.state = 'arrived';
  }

  private traverse(link: NavigationLink3D, seconds: number): void {
    const route = this.route;
    this.state = 'traversing';
    const actions = this.options.actions;

    try {
      if (actions && !this.traversal.active && !this.traversal.start(actions, link.kind, link)) {
        return;
      }

      const outcome = actions ? this.traversal.step(seconds) : (this.options.traverse?.(link, seconds) ?? 'failed');

      if (this.route !== route || outcome === 'running') {
        return;
      }

      if (outcome === 'complete' && this.near(link.to, false)) {
        this.state = 'moving';
        this.index++;
      } else {
        this.fault = outcome === 'complete' ? 'wrong-exit' : outcome;
        this.state = 'blocked';
      }
    } catch (error) {
      if (this.route === route) {
        this.state = 'blocked';
        this.fault = 'failed';
      }

      throw error;
    }
  }

  private walk(p: Vector3Like, position: Vector3Like, seconds: number): void {
    const before = distance(p, position);
    const travel = this.motion.resolvesSteps === true ? Math.hypot(position.x - p.x, position.z - p.z) : before;
    const scale = travel === 0 ? 0 : Math.min(1, (this.options.speed * seconds) / travel);
    this.delta.x = (position.x - p.x) * scale;
    this.delta.y = (position.y - p.y) * scale;
    this.delta.z = (position.z - p.z) * scale;
    this.motion.move(this.delta, seconds);

    if (before - distance(this.motion.feet, position) < this.options.speed * seconds * 0.001) {
      this.stalled += seconds;

      if (this.stalled >= this.timeout) {
        this.state = this.retries++ < 2 ? 'pending' : 'blocked';

        if (this.state === 'blocked') {
          this.fault = 'stalled';
        }
      }
    } else {
      this.retries = 0;
      this.stalled = 0;
    }
  }
}

const offSegment = (p: Vector3Like, a: Vector3Like, b: Vector3Like, margin: number): boolean => {
  const x = b.x - a.x,
    z = b.z - a.z;
  const length = x * x + z * z;
  const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * x + (p.z - a.z) * z) / length));

  return Math.hypot(p.x - a.x - x * t, p.z - a.z - z * t) > margin;
};
