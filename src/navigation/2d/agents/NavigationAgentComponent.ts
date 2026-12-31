import { BehaviorComponent } from '#core/BehaviorComponent';
import type { Scene } from '#core/scene/Scene';
import { Signal } from '#core/Signal';
import { type Seconds, Time } from '#core/units';
import type { PointLike } from '#math/PointLike';
import { Vector } from '#math/Vector';
import { Pathfinder } from '#navigation/2d/Pathfinder';
import { ActiveTraversal, type NavigationFailure } from '#navigation/NavigationActions';
import type { FindPathOptions, NavigationSpace, PathResult } from '#navigation/types';

import type { NavigationMovement } from './NavigationMovement';
import { NavigationScheduler } from './NavigationScheduler';
import { routeBinding } from './routeBinding';
import type { BoundRoutes } from './RouteQuery';

/**
 * Where a {@link NavigationAgentComponent} stands.
 *
 * - `idle` - no destination; the state before the first command and after
 *   {@link NavigationAgentComponent.stop}.
 * - `navigating` - following a route, including a partial one that a search
 *   budget cut short.
 * - `arrived` - within `arrivalDistance` of the destination. A followed target
 *   that moves away puts it back to `navigating`.
 * - `unreachable` - no route leads to the destination, the search budget is
 *   too small to get past its own node, or it has reached the
 *   closest point a `snapToNearest` search could offer.
 * - `blocked` - a route exists, but the movement made no progress along it
 *   even after a fresh search.
 *
 * `unreachable` and `blocked` are retried on their own when the space's
 * revision changes or a followed target moves to another node; `blocked` is
 * also retried after four repath intervals, since what stopped the actor - such
 * as another actor - may have moved on without any revision changing.
 */
export type NavigationStatus = 'idle' | 'navigating' | 'arrived' | 'unreachable' | 'blocked';

/** Construction options for {@link NavigationAgentComponent}. */
export interface NavigationAgentOptions<Payload = unknown> {
  /** The space routes are searched in. Any {@link NavigationSpace} works. */
  readonly space: NavigationSpace<Payload>;
  /**
   * Carries out the motion the component asks for. This component must be
   * the movement's only source of commands: a `KinematicMovementComponent`
   * that a `CharacterMovementComponent` drives rejects its commands with an
   * error for as long as the character is enabled.
   */
  readonly movement: NavigationMovement;
  /**
   * The actor's live position in navigation space, read every fixed step - a
   * physics body, a vector the game keeps up to date, or an object with
   * `x`/`y` getters that convert from another space. Defaults to the node's
   * own `x`/`y`, which only matches navigation space for a node whose parent
   * applies no transform and whose position is not a projection.
   */
  readonly position?: Readonly<PointLike> | undefined;
  /** @internal */
  readonly [routeBinding]?: BoundRoutes<Payload>;
  /**
   * Defaults to the scheduler registered in this agent's scene. Pass an
   * instance to select it explicitly, or `null` for synchronous planning.
   * If the scene has several schedulers, select one explicitly.
   */
  readonly scheduler?: NavigationScheduler | null | undefined;
  /** Search options for every route the component plans. */
  readonly search?: FindPathOptions | undefined;
  /**
   * Distance from the destination, in navigation units, at which the component
   * counts as arrived. Raise it when the actor cannot reach the destination
   * point itself - a body stopped by the target's own collider, a destination
   * closer to a wall than the actor's radius. Defaults to `0`: it steers
   * onto the destination exactly.
   */
  readonly arrivalDistance?: number | undefined;
  /**
   * Shortest time between two searches the component starts on its own - for a
   * followed target changing node, a space revision, the end of a partial
   * route or missing progress. It also sets how long the component watches for
   * progress before it decides it is stuck. A new command bypasses this
   * interval, but still waits for an optional scheduler's allowance.
   * Defaults to a quarter second.
   */
  readonly repathInterval?: Seconds | undefined;
}

/** A completed query awaiting its owning component's next fixed phase. */
interface ScheduledRoute<Payload> {
  readonly result: PathResult<Payload>;
  readonly generation: number;
  readonly revision: number;
  readonly startNode: number;
  readonly goalX: number;
  readonly goalY: number;
  readonly goalNode: number;
  readonly commanded: boolean;
  readonly stalled: boolean;
}

/** Repath intervals a `blocked` agent waits before it tries a fresh route on its own. */
const blockedRetryIntervals = 4;

/** Fraction of the commanded travel below which a window counts as no progress. */
const minProgress = 0.1;

/** Rounding slack for "standing on the destination" when `arrivalDistance` is `0`. */
const arrivalEpsilon = 1e-6;

/**
 * Spreads automatic searches of agents that react to one event - a target
 * many of them follow changing node - over up to one extra interval, by a
 * low-discrepancy phase per agent, instead of running them all in one step.
 */
const phaseStep = 0.618_033_988_75;

let agentSerial = 0;
let sharedPathfinder: Pathfinder | null = null;

/**
 * Moves its actor to a destination, or after a moving target, through any
 * {@link NavigationSpace}: it plans the route, progresses along its
 * waypoints, slows down onto the destination, notices when the route goes
 * stale and plans again.
 *
 * An agent decides where to go; a {@link NavigationMovement} performs the
 * motion. It never touches the actor's transform itself, so the same
 * agent drives a physics-backed movement, one that writes a node position, or
 * one the game provides. Positions, destinations and targets are all read in
 * the navigation space's coordinates.
 *
 * It steers in its fixed update, which a scene runs before its
 * systems, so a movement backed by a physics world registered as a scene
 * system receives each step's command before that world steps. Nothing is
 * searched every step: a route is planned on a new command and replanned only
 * when it went stale - the space's revision changed, a followed target moved
 * to another node, a budget-limited partial route ran out, or the actor made
 * no progress - and automatic replans are at most one per
 * {@link NavigationAgentOptions.repathInterval}.
 *
 * With a scene-local {@link NavigationScheduler}, every search is queued and
 * its result is applied in the component phase after the scheduler runs.
 * A route with an unknown revision is stopped while a replacement is pending.
 * Disabling the component stops the movement and keeps the command; enabling it
 * again plans a fresh route to it. Pausing the scene pauses it.
 *
 * @example
 * ```ts
 * const agent = zombie.addComponent(new NavigationAgentComponent({ space: navigation, movement, position: physics.body }));
 *
 * agent.moveTo({ x: 500, y: 300 });
 * agent.follow(player.getComponent(PhysicsBodyComponent)!.body);
 * agent.onStatusChange.add(status => console.log(status));
 * agent.stop();
 * ```
 */
export class NavigationAgentComponent<Payload = unknown> extends BehaviorComponent {
  /** Fires with the new status whenever {@link status} changes. */
  public readonly onStatusChange = new Signal<[status: NavigationStatus]>();
  public readonly space: NavigationSpace<Payload>;
  public readonly movement: NavigationMovement;
  /** Query the same provider and space without changing the agent's destination. */
  public readonly routes: BoundRoutes<Payload>;
  private readonly _discoverScheduler: boolean;
  private _scheduler: NavigationScheduler | null;
  private _schedulerScene: WeakRef<Scene> | null = null;

  private readonly _position: Readonly<PointLike> | null;
  private readonly _traversal = new ActiveTraversal();
  private _failure: NavigationFailure | null = null;

  public get traversing(): boolean {
    return this._traversal.active;
  }

  public get failure(): NavigationFailure | null {
    return this._failure;
  }

  private readonly _search: FindPathOptions;
  private readonly _arrivalDistance: number;
  private readonly _repathInterval: number;
  private readonly _phase: number;
  private readonly _destination = new Vector();
  private readonly _direction = new Vector();
  private readonly _aim = new Vector();
  private _target: Readonly<PointLike> | null = null;
  private _hasGoal = false;
  private _status: NavigationStatus = 'idle';
  private _path: PathResult<Payload> | null = null;
  private _waypoint = 0;
  private _reachesGoal = false;
  private _plannedGoalNode = -1;
  private _plannedRevision = -1;
  private _replanRequested = false;
  private _clock = 0;
  private _lastPlanTime = -Infinity;
  private _pendingSince = -1;
  private _progressStart = 0;
  private _progressX = 0;
  private _progressY = 0;
  private _commandedTravel = 0;
  private _stalled = false;
  private _stallRetry = false;
  private _steering = false;
  private _planGeneration = 0;
  private _queued = false;
  private _scheduledGoalNode = -1;
  private _scheduledRevision = -1;
  private _scheduledCommanded = false;
  private _scheduledStalled = false;
  private _scheduledResult: ScheduledRoute<Payload> | null = null;

  /** @throws RangeError for a negative or non-finite `arrivalDistance` or `repathInterval`. */
  public constructor(options: NavigationAgentOptions<Payload>) {
    super();

    const arrivalDistance = options.arrivalDistance ?? 0;
    const repathInterval = options.repathInterval ?? Time.seconds(0.25);

    if (!Number.isFinite(arrivalDistance) || arrivalDistance < 0) {
      throw new RangeError(`NavigationAgentComponent: arrivalDistance must be finite and non-negative, received ${arrivalDistance}.`);
    }

    if (!Number.isFinite(repathInterval) || repathInterval < 0) {
      throw new RangeError(`NavigationAgentComponent: repathInterval must be finite and non-negative, received ${repathInterval}.`);
    }

    this.space = options.space;
    this.movement = options.movement;
    const space = options.space;
    this.routes = options[routeBinding] ?? {
      findPathBetween: (x, y, goalX, goalY, search) =>
        (sharedPathfinder ??= new Pathfinder()).findPathBetween(space, x, y, goalX, goalY, search),
    };
    this._discoverScheduler = options.scheduler === undefined;
    this._scheduler = options.scheduler ?? null;
    this._position = options.position ?? null;
    this._search = { ...options.search };
    this._arrivalDistance = arrivalDistance;
    this._repathInterval = repathInterval;
    this._phase = (agentSerial++ * phaseStep) % 1;
  }

  /** The selected scheduler, or `null` if none has been selected for this scene. */
  public get scheduler(): NavigationScheduler | null {
    if (this._discoverScheduler && this._schedulerScene?.deref() !== this.scene) {
      return null;
    }

    return this._scheduler;
  }

  public get status(): NavigationStatus {
    return this._status;
  }

  /** A query is queued or its result awaits the next component phase. Always false without a scheduler. */
  public get planning(): boolean {
    return this._queued || this._scheduledResult !== null;
  }

  /**
   * The most recently applied route, or `null` before the first result and
   * after {@link stop}. Scheduled agents also discard it while disabled or
   * their scheduler is unavailable. A stale revision is retained for
   * inspection but is not followed by a scheduled agent.
   */
  public get path(): PathResult<Payload> | null {
    return this._path;
  }

  /** Index into {@link path}'s points of the waypoint currently steered for. */
  public get waypointIndex(): number {
    return this._waypoint;
  }

  /**
   * Where navigation is heading: the fixed destination, or the followed target's
   * position when it was last read. `null` while idle.
   */
  public get destination(): Readonly<Vector> | null {
    return this._hasGoal ? this._destination : null;
  }

  /** The followed target, or `null` when navigating to a fixed destination or idle. */
  public get target(): Readonly<PointLike> | null {
    return this._target;
  }

  /**
   * Navigates to a fixed point, which is copied. A destination in the node the
   * current route already ends in reuses the route; any other one is searched
   * in the next fixed step, or queued there when using a scheduler.
   */
  public moveTo(destination: Readonly<PointLike>): void {
    this._target = null;
    this._setGoal(destination.x, destination.y);
  }

  /**
   * Follows a target whose position is read live every fixed step - a
   * physics body, a node in navigation coordinates, any object with `x`/`y`.
   * The route is replanned when the target enters another node, and the
   * agent steers onto the target itself once they share the final node.
   * Following continues after arrival until {@link stop} or another command.
   */
  public follow(target: Readonly<PointLike>): void {
    this._target = target;
    this._setGoal(target.x, target.y);
  }

  /** Cancels navigation: the status becomes `idle` and the movement is stopped. */
  public stop(): void {
    this._traversal.cancel();
    this._failure = null;
    const wasActive = this._hasGoal;

    this._target = null;
    this._hasGoal = false;
    this._path = null;
    this._waypoint = 0;
    this._replanRequested = false;
    this._pendingSince = -1;
    this._cancelScheduled();
    this._scheduler?._unregister(this);
    this._halt();

    if (wasActive || this._status !== 'idle') {
      this._setStatus('idle');
    }
  }

  /** Plans or queues a fresh route in the next fixed step, regardless of the repath interval. */
  public repath(): void {
    if (this._hasGoal) {
      this._planGeneration++;
      this._scheduledResult = null;
      this._replanRequested = true;
    }
  }

  public override fixedUpdate(step: Seconds): void {
    this._clock += step;

    if (!this._hasGoal) {
      return;
    }

    if (this._traversal.active) {
      this._advanceAction(step);

      return;
    }

    const generation = this._planGeneration;
    const position = this._position ?? this.node;
    const x = position.x;
    const y = position.y;

    if (this._target !== null) {
      this._destination.set(this._target.x, this._target.y);
    }

    if (this._scheduler !== null) {
      this._discoverSceneScheduler();

      if (!this._scheduler._register(this)) {
        this._schedulerUnavailable();

        return;
      }

      this._consumeScheduledResult(x, y);

      // Applying a result dispatches status listeners, which may stop, disable
      // or detach this agent before it can request movement.
      if (!this._ownsPlan(generation)) {
        return;
      }
    }

    if (this._replanRequested) {
      this._plan(x, y);
    } else if (!this._queued && this._needsReplan()) {
      if (this._pendingSince < 0) {
        this._pendingSince = this._clock;
      }

      if (
        this._clock - this._lastPlanTime >= this._repathInterval &&
        this._clock - this._pendingSince >= this._phase * this._repathInterval
      ) {
        this._plan(x, y);
      }
    } else {
      this._pendingSince = -1;
    }

    // A query or status listener can issue a new command while an older
    // path is still live. Leave steering to the new command's next step.
    if (!this._ownsPlan(generation)) {
      return;
    }

    if (this._mustWait()) {
      // A revision does not say which edges changed. Conservatively stop an
      // unknown route even while the automatic repath interval is pending.
      this._halt();

      return;
    }

    if (this._status === 'navigating' || this._status === 'arrived') {
      this._steer(x, y, step);
    }
  }

  private _mustWait(): boolean {
    return (this._scheduler !== null || this.space.validNode !== undefined) && this._path?.revision !== this.space.revision;
  }

  protected override onEnable(): void {
    if (this._discoverScheduler) {
      const scene = this.scene;

      if (this._schedulerScene?.deref() !== scene) {
        this._scheduler = null;
        this._schedulerScene = scene === null ? null : new WeakRef(scene);
      }

      this._discoverSceneScheduler();
    }

    this.repath();
  }

  protected override onDisable(): void {
    this._traversal.cancel();
    this._cancelScheduled();
    this._scheduler?._unregister(this);

    if (this._scheduler !== null) {
      this._path = null;
      this._waypoint = 0;
    }

    this._halt();
  }

  protected override onDetach(): void {
    this._traversal.cancel();
    this._cancelScheduled();
    this._scheduler?._unregister(this);
  }

  protected override onDestroy(): void {
    this._traversal.cancel();
    this._cancelScheduled();
    this._scheduler?._unregister(this);
    this._target = null;
    this._path = null;
    this._waypoint = 0;
    this._hasGoal = false;

    if (this._discoverScheduler) {
      this._scheduler = null;
    }

    this.onStatusChange.destroy();
  }

  private _setGoal(x: number, y: number): void {
    const node = this._nodeAt(x, y);

    if (node !== this._plannedGoalNode) {
      this._traversal.cancel();

      if (this.space.actions) {
        this._path = null;
      }
    }

    const status = this._status;
    // A goal in the node the current route ends in needs no new search: the
    // route still leads there and steering reads the exact point. The same
    // holds for a goal already found unreachable or blocked in an unchanged
    // space - calling moveTo every frame must not search every frame.
    const resumable =
      this._path !== null &&
      node === this._plannedGoalNode &&
      (status === 'navigating' ||
        status === 'arrived' ||
        ((status === 'unreachable' || status === 'blocked') && this.space.revision === this._plannedRevision));
    const pendingMatches = this.planning && node === this._scheduledGoalNode && this.space.revision === this._scheduledRevision;

    if (!pendingMatches) {
      this._planGeneration++;
      this._scheduledResult = null;

      if (resumable && this._queued) {
        this._cancelScheduled();
      }
    }

    this._destination.set(x, y);
    this._hasGoal = true;
    this._pendingSince = -1;
    this._replanRequested = !resumable && !pendingMatches;

    if (resumable && this._status === 'arrived') {
      this._setStatus('navigating');
    }
  }

  /** Whether the current route went stale since it was planned. */
  private _needsReplan(): boolean {
    const goalMoved = this._target !== null && this._goalMoved();

    if (this._status === 'arrived' || goalMoved) {
      return goalMoved;
    }

    if (this.space.revision !== this._plannedRevision) {
      return true;
    }

    if (this._status === 'blocked') {
      // What blocked the actor may have been another actor that has since
      // moved on, which no revision reports.
      return this._clock - this._lastPlanTime >= blockedRetryIntervals * this._repathInterval;
    }

    if (this._status !== 'navigating') {
      return false;
    }

    const path = this._path;

    return path === null || this._stalled || (path.status === 'budget-exceeded' && this._waypoint >= path.points.length - 1);
  }

  /** Whether the destination is now in another node than the one the route was planned to. */
  private _goalMoved(): boolean {
    return this._nodeAt(this._destination.x, this._destination.y) !== this._plannedGoalNode;
  }

  private _discoverSceneScheduler(): void {
    if (!this._discoverScheduler) {
      return;
    }

    const scene = this.scene;

    if (this._scheduler?._isAvailableIn(scene) !== true) {
      // Keep requiring a scheduler in this scene after its removal. Falling
      // back to synchronous searches would service the whole queue at once.
      this._scheduler = scene?.systems.find(NavigationScheduler) ?? this._scheduler;
    }
  }

  private _plan(x: number, y: number): void {
    const generation = this._planGeneration;

    if (this._scheduler === null) {
      this._discoverSceneScheduler();
    }

    if (this._scheduler !== null) {
      const goalNode = this._nodeAt(this._destination.x, this._destination.y);
      const revision = this.space.revision;

      if (!this._ownsPlan(generation)) {
        return;
      }

      this._scheduledGoalNode = goalNode;
      this._scheduledRevision = revision;
      this._scheduledCommanded ||= this._replanRequested;
      this._scheduledStalled = this._stalled && !this._scheduledCommanded;
      this._queued = this._scheduler._enqueue(this);

      if (!this._queued) {
        this._schedulerUnavailable();

        return;
      }

      this._replanRequested = false;
      this._pendingSince = -1;

      return;
    }

    const goalX = this._destination.x;
    const goalY = this._destination.y;
    const commanded = this._replanRequested;
    const stalled = this._stalled && !commanded;
    const result = this.routes.findPathBetween(x, y, goalX, goalY, this._search);

    if (this._ownsPlan(generation)) {
      this._applyPlan(result, x, y, goalX, goalY, commanded, stalled, generation);
    }
  }

  /** Run only from the scheduler's system phase; never issue movement here. @internal */
  public _runScheduledQuery(): number {
    const generation = this._planGeneration;
    this._queued = false;

    try {
      const target = this._target;

      if (target !== null) {
        const targetX = target.x;
        const targetY = target.y;

        if (!this._ownsPlan(generation)) {
          return 0;
        }

        this._destination.set(targetX, targetY);
      }

      const position = this._position ?? this.node;
      const x = position.x;
      const y = position.y;
      const goalX = this._destination.x;
      const goalY = this._destination.y;
      const goalNode = this._nodeAt(goalX, goalY);
      const startNode = this._nodeAt(x, y);
      const revision = this.space.revision;
      const commanded = this._scheduledCommanded || this._replanRequested;
      const stalled = this._scheduledStalled && !commanded;

      // Successful application callbacks can replace the command too. Publish
      // only after every preparation read still belongs to this activation.
      if (!this._ownsPlan(generation)) {
        return 0;
      }

      this._scheduledCommanded = false;
      this._scheduledStalled = false;
      this._scheduledGoalNode = goalNode;
      this._scheduledRevision = revision;
      this._replanRequested = false;
      this._pendingSince = -1;
      this._lastPlanTime = this._clock;

      const result = this.routes.findPathBetween(x, y, goalX, goalY, this._search);
      const expandedNodes = result.expandedNodes;
      const currentRevision = this.space.revision;
      const resultRevision = result.revision;

      if (this._ownsPlan(generation)) {
        if (revision === currentRevision && resultRevision === revision) {
          this._scheduledResult = { result, generation, revision, startNode, goalX, goalY, goalNode, commanded, stalled };
        } else {
          this._replanRequested = true;
        }
      }

      return expandedNodes;
    } catch (error) {
      if (this._ownsPlan(generation)) {
        // The next component phase appends the retry behind agents already waiting.
        this._replanRequested = true;
      }

      throw error;
    }
  }

  private _ownsPlan(generation: number): boolean {
    return this._hasGoal && this.active && generation === this._planGeneration;
  }

  /** Forget work from an unavailable scheduler while preserving the navigation command. @internal */
  public _schedulerUnavailable(): void {
    this._traversal.cancel();
    this._cancelScheduled();
    this._scheduler?._unregister(this);
    this._path = null;
    this._waypoint = 0;
    this._replanRequested = this._hasGoal;
    this._halt();
  }

  private _cancelScheduled(): void {
    this._planGeneration++;
    this._scheduler?._cancel(this);
    this._queued = false;
    this._scheduledResult = null;
    this._scheduledCommanded = false;
    this._scheduledStalled = false;
  }

  private _consumeScheduledResult(x: number, y: number): void {
    const pending = this._scheduledResult;

    if (pending === null) {
      return;
    }

    this._scheduledResult = null;

    try {
      const startMoved = pending.startNode !== this._nodeAt(x, y);
      const revision = this.space.revision;
      const goalNode = this._nodeAt(this._destination.x, this._destination.y);

      if (!this._ownsPlan(pending.generation)) {
        return;
      }

      if (pending.revision !== revision || pending.goalNode !== goalNode || startMoved) {
        this._replanRequested = true;

        if (startMoved) {
          // Physics can advance after the query phase. Do not join the returned
          // route from a different node, potentially cutting across an obstacle.
          this._path = null;
          this._waypoint = 0;
          this._halt();
        }

        return;
      }
    } catch (error) {
      if (this._ownsPlan(pending.generation)) {
        this._replanRequested = true;
      }

      throw error;
    }

    this._applyPlan(pending.result, x, y, pending.goalX, pending.goalY, pending.commanded, pending.stalled, pending.generation);
  }

  private _initialWaypoint(result: PathResult<Payload>): number {
    // A replan midway along an authored edge must rejoin its anchor before
    // turning onto the next edge. Cutting directly across can leave the graph.
    if (this.space.validNode && this.space.describeEdge) {
      return 0;
    }

    return result.points.length > 1 && result.edges[0]?.traversal?.action === undefined ? 1 : 0;
  }

  private _applyPlan(
    result: PathResult<Payload>,
    x: number,
    y: number,
    goalX: number,
    goalY: number,
    commanded: boolean,
    stalled: boolean,
    generation: number,
  ): void {
    let nodes: PathResult<Payload>['nodes'];
    let revision: number;
    let goalNode: number;
    let reachesGoal: boolean;
    let waypoint: number;
    let status: PathResult<Payload>['status'];

    try {
      nodes = result.nodes;
      revision = result.revision;
      goalNode = this._nodeAt(goalX, goalY);
      status = result.status;
      // A snapped outside destination is not reached by standing on its nearest node.
      reachesGoal =
        status === 'found' && nodes.length > 0 && nodes[nodes.length - 1] === goalNode && this.space.pointToNode(goalX, goalY) >= 0;
      waypoint = this._initialWaypoint(result);
    } catch (error) {
      if (this._ownsPlan(generation)) {
        this._replanRequested = true;
      }

      throw error;
    }

    if (!this._ownsPlan(generation)) {
      return;
    }

    this._failure = null;
    this._path = result;
    this._plannedRevision = revision;
    this._plannedGoalNode = goalNode;
    this._reachesGoal = reachesGoal;
    this._waypoint = waypoint;
    this._lastPlanTime = this._clock;
    this._pendingSince = -1;
    this._replanRequested = false;

    // Progress is measured on the actor, not on a route, so a replan the component
    // starts itself keeps the running window; otherwise a space whose revision
    // keeps changing would hide an actor that never moves.
    if (commanded || stalled || this._status !== 'navigating') {
      this._resetProgress(x, y);
    }

    // A route planned because the last one made no progress gets one window to
    // do better; failing that, the status turns `blocked` instead of
    // searching again and again from the same spot.
    this._stalled = false;
    // A replan the component starts itself must not forget that the last window already found the actor stuck.
    this._stallRetry = stalled || (this._stallRetry && !commanded);

    // A budget too small to get past the start leaves nothing to walk, and
    // searching again from the same spot would end the same way.
    if (status === 'unreachable' || (status === 'budget-exceeded' && nodes.length <= 1)) {
      this._halt();
      this._setStatus('unreachable');

      return;
    }

    this._setStatus('navigating');
  }

  private _approachAction(distance: number, x: number, y: number, step: Seconds): boolean {
    const edge = this._path!.edges[this._waypoint];
    const action = edge?.traversal?.action;

    if (action === undefined) {
      return false;
    }

    if (this._goalMoved() || this.planning) {
      this._halt();

      return true;
    }

    if (distance > arrivalEpsilon) {
      this._trackProgress(x, y, Math.min(distance, this.movement.maxSpeed * step));

      if (!this._hasGoal || this._status !== 'navigating') {
        return true;
      }

      this._direction.set((this._aim.x - x) / distance, (this._aim.y - y) / distance);
      this._steering = true;
      this.movement.move(this._direction, distance, step);
    } else {
      const path = this._path;
      const generation = this._planGeneration;
      this._halt();

      // Stopping the motor can synchronously change the command or the world.
      if (path === this._path && this._ownsPlan(generation) && !this._goalMoved() && !this._mustWait()) {
        this._advanceAction(step, action);
      }
    }

    return true;
  }

  private _advanceAction(step: Seconds, action?: string): void {
    const path = this._path;

    try {
      if (action !== undefined) {
        const actions = this.space.actions;

        if (actions?.has(action) !== true) {
          this._failure = 'failed';
          this._setStatus('blocked');

          return;
        }

        if (!this._traversal.start(actions, action, path!.edges[this._waypoint]!)) {
          return;
        }
      }

      this._tickAction(step);
    } catch (error) {
      if (this._path === path) {
        this._failure = 'failed';
        this._setStatus('blocked');
      }

      throw error;
    }
  }

  private _tickAction(step: Seconds): void {
    const path = this._path!;
    const outcome = this._traversal.step(step);

    if (outcome === 'running' || path !== this._path || !this._hasGoal) {
      return;
    }

    const exit = path.points[this._waypoint + 1]!;
    const position = this._position ?? this.node;

    if (outcome !== 'complete' || Math.hypot(exit.x - position.x, exit.y - position.y) > arrivalEpsilon) {
      this._failure = outcome === 'complete' ? 'wrong-exit' : outcome;
      this._setStatus('blocked');

      return;
    }

    this._waypoint++;
    this._resetProgress(position.x, position.y);
  }

  private _steer(x: number, y: number, step: Seconds): void {
    const generation = this._planGeneration;
    const points = this._path!.points;
    const last = points.length - 1;
    const maxSpeed = this.movement.maxSpeed;
    const stepDistance = maxSpeed * step;

    const aim = this._aim;

    let distance: number;

    for (;;) {
      this._aimAtWaypoint(points, last, aim);
      distance = Math.hypot(aim.x - x, aim.y - y);

      if (this._approachAction(distance, x, y, step)) {
        return;
      }

      // Passing a waypoint within this step's reach turns toward the next one
      // now, rather than spending a slowed step landing on the corner.
      if (this._waypoint >= last || distance > stepDistance) {
        break;
      }

      this._waypoint++;
    }

    const final = this._waypoint >= last;

    // A followed target that left the node the route ends in is no longer at
    // the route's end: neither arriving there nor walking on to it is right.
    // The replan it triggered arrives within the repath interval.
    if (final && this._reachesGoal && this._goalMoved()) {
      this._halt();
      this._setStatus('navigating');

      return;
    }

    // Only the destination itself is reached within `arrivalDistance`; the end
    // of a partial or snapped route has to be stood on, or the next search
    // would start from the same node and end at the same place.
    if (final && distance <= (this._reachesGoal ? this._arrivalDistance : 0) + arrivalEpsilon) {
      this._reachEnd();

      return;
    }

    if (this._status === 'arrived') {
      this._setStatus('navigating');
    }

    if (!this._ownsPlan(generation)) {
      return;
    }

    this._trackProgress(x, y, final ? Math.min(stepDistance, distance) : stepDistance);

    // A status listener or the progress check may just have ended navigation.
    if (!this._ownsPlan(generation) || this._status !== 'navigating') {
      return;
    }

    this._direction.set((aim.x - x) / distance, (aim.y - y) / distance);
    this._steering = true;
    // The distance to the final point bounds the command rather than a slowed
    // direction: a movement that applies one command to several steps would
    // otherwise cover the shortened step several times and overshoot.
    this.movement.move(this._direction, final ? distance : Infinity, step);
  }

  /**
   * The point to steer for at the current waypoint: the route's own point, or
   * the exact destination once on the final one - provided the route ends in
   * the node the destination is in now, so steering never leaves the route.
   */
  private _aimAtWaypoint(points: readonly Vector[], last: number, out: Vector): void {
    if (this._waypoint >= last && this._reachesGoal && !this._goalMoved()) {
      out.copy(this._destination);
    } else {
      out.copy(points[Math.min(this._waypoint, last)]!);
    }
  }

  private _reachEnd(): void {
    const path = this._path!;

    this._halt();

    if (this._reachesGoal) {
      this._setStatus('arrived');
    } else if (path.status === 'budget-exceeded') {
      // The end of a partial route is only a stepping stone; the replan
      // trigger picks it up within the repath interval.
      this._waypoint = path.points.length - 1;
    } else {
      this._setStatus('unreachable');
    }
  }

  private _trackProgress(x: number, y: number, travel: number): void {
    this._commandedTravel += travel;

    if (this._clock - this._progressStart < this._repathInterval || this._commandedTravel <= 0) {
      return;
    }

    const moved = Math.hypot(x - this._progressX, y - this._progressY);

    if (moved >= this._commandedTravel * minProgress) {
      this._stallRetry = false;
    } else if (this._stallRetry) {
      this._stallRetry = false;
      this._failure = 'stalled';
      this._halt();
      this._setStatus('blocked');
    } else {
      this._stalled = true;
    }

    this._resetProgress(x, y);
  }

  private _resetProgress(x: number, y: number): void {
    this._progressStart = this._clock;
    this._progressX = x;
    this._progressY = y;
    this._commandedTravel = 0;
  }

  private _nodeAt(x: number, y: number): number {
    const space = this.space;
    const node = space.pointToNode(x, y);

    return node < 0 && space.nearestNode !== undefined ? space.nearestNode(x, y) : node;
  }

  private _halt(): void {
    if (this._steering) {
      this._steering = false;
      this.movement.stop();
    }
  }

  private _setStatus(status: NavigationStatus): void {
    if (this._status === status) {
      return;
    }

    this._status = status;
    this.onStatusChange.dispatch(status);
  }
}
