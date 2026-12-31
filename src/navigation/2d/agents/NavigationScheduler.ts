import type { Scene } from '#core/scene/Scene';
import type { Seconds } from '#core/units';
import type { SystemContext } from '#core/System';

import type { NavigationAgentComponent } from './NavigationAgentComponent';

/** Construction options for {@link NavigationScheduler}. */
export interface NavigationSchedulerOptions {
  /** Maximum complete path queries started in one fixed step. Must be a positive safe integer. */
  readonly maxQueriesPerStep: number;
}

/** Live counters owned by one {@link NavigationScheduler}. */
export interface NavigationSchedulerStats {
  /** Agents waiting for a query. Completed results awaiting their component phase are not queued. */
  readonly queued: number;
  /** Scheduled attempts that returned, including superseded preparation, unreachable, partial and discarded results. Cumulative. */
  readonly completed: number;
  /** Queued requests removed before service by stop, disable, removal or teardown. Coalesced replacements do not count. Cumulative. */
  readonly cancelled: number;
  /** Scheduled query attempts started in the most recent fixed step, including failures in preparation, search or validation. */
  readonly queriesThisStep: number;
  /**
   * Nodes settled by queries that returned in the most recent fixed step,
   * including fallback search passes. Excludes work before a thrown query,
   * successor scans, nearest-node lookup, reconstruction and smoothing.
   */
  readonly expandedNodesThisStep: number;
}

/**
 * Shares a fixed-step query allowance between navigation agents in one scene.
 * Register an instance in `scene.systems` for agents to discover automatically.
 * Requests keep their FIFO position when their goal or space revision changes;
 * each agent has at most one queued request, always for its latest command.
 *
 * Agents queue in their component phase. This system searches afterwards, and
 * agents consume the results in their next component phase. Query completion
 * never commands movement. Removing or disabling the system cancels pending
 * work and stops its agents until it becomes available in their scene again.
 *
 * The allowance bounds complete path-query calls, not milliseconds or total
 * node expansions. Each agent's search options still apply: `maxExpandedNodes`
 * bounds each search pass, and snapping can require a second pass.
 *
 * @example
 * ```ts
 * scene.systems.add(new NavigationScheduler({ maxQueriesPerStep: 14 }));
 * const agent = actor.addComponent(new NavigationAgentComponent({ space, movement }));
 * agent.moveTo(destination);
 * ```
 */
export class NavigationScheduler {
  private readonly _maxQueriesPerStep: number;
  private readonly _queue = new Set<NavigationAgentComponent>();
  private readonly _agents = new Set<NavigationAgentComponent>();
  private readonly _stats = { queued: 0, completed: 0, cancelled: 0, queriesThisStep: 0, expandedNodesThisStep: 0 };
  private _context: SystemContext | null = null;
  private _enabled = false;
  private _destroyed = false;
  private _stepping = false;

  /** @throws RangeError when `maxQueriesPerStep` is not a positive safe integer. */
  public constructor(options: NavigationSchedulerOptions) {
    if (!Number.isSafeInteger(options.maxQueriesPerStep) || options.maxQueriesPerStep <= 0) {
      throw new RangeError(
        `NavigationScheduler: maxQueriesPerStep must be a positive safe integer, received ${options.maxQueriesPerStep}.`,
      );
    }

    this._maxQueriesPerStep = options.maxQueriesPerStep;
  }

  /** Stable live view; copy its fields to retain a snapshot. */
  public get stats(): Readonly<NavigationSchedulerStats> {
    return this._stats;
  }

  /** Registered and enabled in a scene, and not destroyed. A paused scene retains its requests. */
  public get available(): boolean {
    return this._enabled && !this._destroyed && this._context !== null && this._context.scene !== null;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Native system hook: the scheduler belongs to this scene's registry until detached. */
  public onAttach(context: SystemContext): void {
    if (__DEV__ && (this._destroyed || context.scene === null)) {
      throw new Error('NavigationScheduler: register a live scheduler in scene.systems.');
    }

    this._context = context;
  }

  /** Native system hook: agents can join again in their next component phase. */
  public onEnable(): void {
    this._enabled = true;
  }

  /** Native system hook: cancel queued and completed work and halt the subscribed agents. */
  public onDisable(): void {
    this._enabled = false;
    this._releaseAgents();
  }

  /** Native system hook: release the registry and any remaining requests. */
  public onDetach(): void {
    try {
      this.onDisable();
    } finally {
      this._context = null;
    }
  }

  /** Execute at most the configured number of complete queries, in FIFO order. */
  public fixedUpdate(_step: Seconds): void {
    if (this._stepping) {
      return;
    }

    this._stats.queriesThisStep = 0;
    this._stats.expandedNodesThisStep = 0;

    if (!this.available) {
      return;
    }

    this._stepping = true;
    const queuedAtStart = this._queue.size;

    try {
      // The visit limit also bounds churn from user-supplied space hooks
      // cancelling requests while a query is in progress.
      for (let visited = 0; visited < queuedAtStart && this._stats.queriesThisStep < this._maxQueriesPerStep; visited++) {
        const agent = this._queue.values().next().value;

        if (agent === undefined || this._destroyed || !this._enabled) {
          break;
        }

        this._queue.delete(agent);
        this._stats.queued = this._queue.size;

        if (!this._register(agent)) {
          this._stats.cancelled++;
          agent._schedulerUnavailable();

          continue;
        }

        this._stats.queriesThisStep++;
        const expandedNodes = agent._runScheduledQuery();

        this._stats.completed++;
        this._stats.expandedNodesThisStep += expandedNodes;
      }
    } finally {
      this._stepping = false;
    }
  }

  /** Cancel all work and release this system's registration. Idempotent. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    const context = this._context;

    try {
      this.onDisable();
    } finally {
      context?.systems.remove(this);
    }
  }

  /** Whether this scheduler can serve agents in the given scene. @internal */
  public _isAvailableIn(scene: Scene | null): boolean {
    return this.available && this._context?.scene === scene;
  }

  /** Subscribe an active agent only while its scheduler belongs to the same scene. @internal */
  public _register(agent: NavigationAgentComponent): boolean {
    if (!agent.active || agent.destroyed || !this._isAvailableIn(agent.scene)) {
      return false;
    }

    this._agents.add(agent);

    return true;
  }

  /** Preserve an existing queue position when an agent refreshes its request. @internal */
  public _enqueue(agent: NavigationAgentComponent): boolean {
    if (!this._register(agent)) {
      return false;
    }

    this._queue.add(agent);
    this._stats.queued = this._queue.size;

    return true;
  }

  /** Cancel a request while retaining its navigation component's lifecycle subscription. @internal */
  public _cancel(agent: NavigationAgentComponent): void {
    if (this._queue.delete(agent)) {
      this._stats.cancelled++;
      this._stats.queued = this._queue.size;
    }
  }

  /** Release every scheduler-owned reference to an inactive or stopped agent. @internal */
  public _unregister(agent: NavigationAgentComponent): void {
    this._cancel(agent);
    this._agents.delete(agent);
  }

  private _releaseAgents(): void {
    const agents = [...this._agents];

    this._stats.cancelled += this._queue.size;
    this._stats.queued = 0;
    this._queue.clear();
    this._agents.clear();

    let failed = false;
    let failure: unknown;

    for (const agent of agents) {
      try {
        agent._schedulerUnavailable();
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
}
