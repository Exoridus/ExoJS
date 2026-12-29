import type { InteractionObservation } from '#core/scene/SceneInteraction';
import type { Stage } from '#core/Stage';
import type { RenderNode } from '#rendering/RenderNode';

interface RootBinding {
  readonly stage: Stage;
  /** A structural root outlives individual observations. */
  readonly observations: Set<InteractionObservation> | null;
}

/** Tracks the scene roots whose Stage bindings belong to one interaction system. @internal */
export class InteractionRootBindings {
  private readonly _roots = new Map<RenderNode, RootBinding>();
  private _destroyed = false;

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Identity of the registration before a user callback can replace it. */
  public binding(root: RenderNode, stage: Stage): RootBinding | undefined {
    const current = this._roots.get(root);

    return current?.stage === stage ? current : undefined;
  }

  public attach(root: RenderNode, stage: Stage, observation?: InteractionObservation): void {
    if (this._destroyed) {
      return;
    }

    const alreadyAttached = root._getStage() === stage;
    const current = this._roots.get(root);

    if (observation && alreadyAttached && current?.stage === stage) {
      current.observations?.add(observation);

      return;
    }

    const binding = { stage, observations: observation ? new Set([observation]) : null };
    this._roots.set(root, binding);

    try {
      root._setStage(stage);
      stage.interaction._notifyNodeAdded(root);
    } catch (error) {
      if (this._roots.get(root) === binding) {
        if (alreadyAttached && current) {
          this._roots.set(root, current);
        } else {
          this.detach(root, stage, observation);
        }
      }

      throw error;
    }
  }

  /** Observations borrow the stage. Only structural teardown owns subtree scopes. */
  public detach(root: RenderNode, stage: Stage, observation?: InteractionObservation, releaseScopes?: () => void): void {
    const current = this._roots.get(root);

    if (observation) {
      const owners = current?.observations;

      if (current?.stage !== stage || !owners?.delete(observation) || owners.size > 0) {
        return;
      }
    }

    if (current?.stage === stage) {
      this._roots.delete(root);
    }

    // The scene tree can also own this node, including a root parented
    // after observation began. Its parent will propagate the real detach.
    if (root._getStage() !== stage || (observation && root.parent?._getStage() === stage)) {
      return;
    }

    // Focus and pointer callbacks may throw or bind the root again.
    let failure: { error: unknown } | undefined;

    try {
      releaseScopes?.();
    } catch (error) {
      failure = { error };
    }

    for (const service of [stage.focus, stage.interaction]) {
      if (this._roots.get(root)?.stage === stage) {
        break;
      }

      try {
        service._notifyNodeRemoved(root);
      } catch (error) {
        failure ??= { error };
      }
    }

    if (this._roots.get(root)?.stage !== stage && root._getStage() === stage) {
      root._setStage(null);
    }

    if (failure) {
      throw failure.error;
    }
  }

  public destroy(): boolean {
    if (this._destroyed) {
      return false;
    }

    this._destroyed = true;

    for (const [root, { stage }] of this._roots) {
      if (root._getStage() === stage) {
        root._setStage(null);
      }
    }

    this._roots.clear();

    return true;
  }
}
