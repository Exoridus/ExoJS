import {
  assertReactiveWrite,
  batchUpdates,
  cancelReaction,
  enqueueReaction,
  type ReactiveDependency,
  type ReactiveSource,
  releaseDependencies,
  trackCalculation,
  untrack,
} from './reactivity';
import { requireSynchronousHook } from './syncHooks';
import type { Destroyable, Synchronous } from './types';

/** Synchronous effect body; a returned cleanup runs before repetition and on destruction. */
export type ReactiveEffectCallback = () => void | (() => Synchronous);

/**
 * An owned synchronous model reaction, independent of rendering. Construction
 * runs once; changed dependencies rerun after the outermost batch. Use
 * `scope.track(new ReactiveEffect(...))` or `scene.track(...)` to give it a lifetime.
 * Cleanup runs untracked before the next body and once on destroy. Errors
 * propagate after queued reactions settle; failed reruns retry on a subsequent
 * dependency change. Destroy removes subscriptions and pending work even when
 * cleanup throws. Writes can cause bounded follow-up rounds.
 */
export class ReactiveEffect implements Destroyable {
  private _dependencies: ReactiveDependency[] = [];
  private _cleanup: (() => Synchronous) | null = null;
  private _destroyed = false;
  private _running = false;
  private _failed = false;

  public constructor(private readonly _run: ReactiveEffectCallback) {
    assertReactiveWrite();

    try {
      batchUpdates(() => this._execute());
    } catch (error) {
      try {
        this.destroy();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Effect initialization and cleanup failed.', { cause: cleanupError });
      }

      throw error;
    }
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** @internal Model effects follow public source and computed notifications. */
  public _rank(): number {
    return Number.POSITIVE_INFINITY;
  }

  /** @internal */
  public _flushQueued(): void {
    if (this._destroyed) {
      return;
    }

    const changed = this._failed || this._dependencies.some(dependency => dependency.source._version() !== dependency.version);

    if (changed) {
      this._execute();
    }
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    cancelReaction(this);

    let failure: { readonly error: unknown } | null = null;

    try {
      releaseDependencies(this._dependencies);
    } catch (error) {
      failure = { error };
    }

    this._dependencies.length = 0;
    const cleanup = this._cleanup;
    this._cleanup = null;

    if (cleanup !== null) {
      try {
        untrack(() => {
          const result = cleanup();
          requireSynchronousHook(result, 'Effect cleanup', 'Release resources synchronously.');
        });
      } catch (error) {
        failure ??= { error };
      }
    }

    if (failure !== null) {
      throw failure.error;
    }
  }

  private _execute(): void {
    if (this._running || this._destroyed) {
      return;
    }

    this._running = true;
    this._failed = true;
    const cleanup = this._cleanup;
    this._cleanup = null;
    let failure: { readonly error: unknown } | null = null;
    const collected = new Map<ReactiveSource, ReactiveDependency>();

    try {
      if (cleanup !== null) {
        try {
          untrack(() => {
            const result = cleanup();
            requireSynchronousHook(result, 'Effect cleanup', 'Release resources synchronously.');
          });
        } catch (error) {
          failure = { error };
        }
      }

      if (!this._destroyed) {
        try {
          const result = trackCalculation(this._run, collected, false);
          requireSynchronousHook(result, 'Effect callback', 'Start asynchronous work separately and cancel it in cleanup.');

          if (typeof result === 'function') {
            if (this._destroyed) {
              const returned = untrack(result);
              requireSynchronousHook(returned, 'Effect cleanup', 'Release resources synchronously.');
            } else {
              this._cleanup = result;
            }
          }
        } catch (error) {
          failure ??= { error };
        }
      }

      const previous = new Map(this._dependencies.map(dependency => [dependency.source, dependency]));
      const next = this._destroyed ? [] : [...collected.values()];

      for (const dependency of next) {
        const old = previous.get(dependency.source);
        dependency.unsubscribe = old?.unsubscribe ?? null;
        previous.delete(dependency.source);
      }

      this._dependencies = next;

      try {
        releaseDependencies(previous.values());
      } catch (error) {
        failure ??= { error };
      }

      for (const dependency of next) {
        dependency.unsubscribe ??= dependency.source._observe(this._onChange);
        const current = dependency.source._version();

        if (Number.isNaN(dependency.version) && !Number.isNaN(current)) {
          dependency.version = current;
          dependency.mutation = dependency.source._mutationVersion();
        } else if (current !== dependency.version && !Number.isNaN(current)) {
          enqueueReaction(this);
        }
      }
    } finally {
      this._running = false;
    }

    if (failure !== null) {
      throw failure.error;
    }

    this._failed = false;
  }

  private readonly _onChange = (): void => {
    if (!this._destroyed) {
      enqueueReaction(this);
    }
  };
}
