import type { Destroyable } from './types';
import { removeArrayItems } from './utils';

/**
 * Listener function for a {@link Signal}. A Signal is a pure notification -
 * a handler's return value carries no meaning. Routable engine events that
 * need to stop propagating expose `stopPropagation()` on the event instead,
 * so control flow is never hidden in a return value.
 */
type SignalHandler<Args extends unknown[]> = (...params: Args) => void;

/**
 * A handler as the signal stores it. Storage is kept independent of `Args` so a
 * signal is compared by its public methods alone: `Signal<['idle']>` then stays
 * assignable to `Signal<[string]>`, which is what lets a class generic over
 * the names it emits (an `AnimatedSprite<'idle'>`) be used as the plain type.
 */
type StoredHandler = (...params: never) => void;

/** Options for a subscription created by {@link Signal.subscribe}. */
export interface SignalSubscribeOptions {
  /** Remove this subscription before delivering its first notification. Defaults to false. */
  readonly once?: boolean;
}

/** Callable cleanup for a signal listener, also owned by native resource scopes. */
export interface SignalSubscription extends Destroyable {
  (): void;
}

/** A deferred mutation queued while a Signal is mid-dispatch, resolved once the outermost dispatch finishes. */
type PendingOp = 'add' | 'remove';

const createSubscription = <Args extends unknown[]>(
  signal: Signal<Args>,
  handler: SignalHandler<Args>,
  once: boolean,
): SignalSubscription => {
  let listener: SignalHandler<Args> | undefined = handler;
  let owner: Signal<Args> | undefined = signal;

  const wrapper = (...params: Args): void => {
    const callback = listener;

    if (callback === undefined) {
      return;
    }

    if (once) {
      const current = owner;

      listener = undefined;
      owner = undefined;
      current?.remove(wrapper);
    }

    callback(...params);
  };

  try {
    signal.add(wrapper);
  } catch (error) {
    listener = undefined;
    owner = undefined;

    try {
      signal.remove(wrapper);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], '[ExoJS] Signal.subscribe(): registration and cleanup failed.', {
        cause: cleanupError,
      });
    }

    throw error;
  }

  const unsubscribe = (): void => {
    if (listener !== undefined) {
      const current = owner;

      listener = undefined;
      owner = undefined;
      current?.remove(wrapper);
    }
  };

  unsubscribe.destroy = unsubscribe;

  return unsubscribe;
};

/**
 * Lightweight typed event emitter. Each `Signal` represents one named
 * notification channel (e.g. `onResize`, `onFrame`). Listeners are added with
 * {@link Signal.add}, {@link Signal.once} or {@link Signal.subscribe}, and
 * notified with {@link Signal.dispatch}. A subscription returns its own
 * cleanup function; direct registrations use {@link Signal.remove}.
 *
 * `Args` is the tuple of arguments passed to listeners - type-checked end to
 * end so a `new Signal<[number, string]>()` enforces both `dispatch(1, 'x')`
 * and the listener signature `(n: number, s: string) => ...`.
 *
 * Handlers are stored as direct function references (no wrapper objects).
 * `dispatch` tracks re-entrancy with a depth counter instead of a snapshot
 * copy, so iteration needs no snapshot allocation and a listener that dispatches
 * this same Signal again nests safely. Calls to `add` and `remove` made during
 * dispatch take effect on the next call, never the dispatch in progress -
 * both methods mid-dispatch defer their mutation until after the
 * outermost dispatch finishes, and reconcile per handler (the *last*
 * `add`/`remove` requested for a given handler during one outermost dispatch
 * wins, resolved against whether `_handlers` - never mutated while any
 * dispatch is in progress - actually contained that handler when dispatch
 * started) rather than each call consulting the other's un-flushed queue as
 * if it were already-applied state. {@link Signal.destroy} is safe to call
 * from inside a listener: it terminates the dispatch that triggered it (and
 * every dispatch nested inside it on the same call stack) immediately,
 * without invoking any further listener at any nesting level.
 */
export class Signal<Args extends unknown[] = []> {
  private readonly _handlers: StoredHandler[] = [];
  private _indexedHandlers: Set<StoredHandler> | null = null;
  private _dispatchDepth = 0;
  private _pendingOps: Map<StoredHandler, PendingOp> | null = null;
  private _destroyed = false;

  /** Use indexed membership for shared textures with many listeners. @internal */
  public static _createIndexed<Args extends unknown[]>(): Signal<Args> {
    const signal = new Signal<Args>();

    signal._indexedHandlers = new Set();

    return signal;
  }

  /** Number of registered listeners, including removals deferred until dispatch finishes. */
  public get count(): number {
    const length = this._handlers.length;

    return length > 0 ? length : (this._indexedHandlers?.size ?? 0);
  }

  /** `true` when `handler` is currently registered. */
  public has(handler: SignalHandler<Args>): boolean {
    return this._indexedHandlers?.has(handler) ?? this._handlers.includes(handler);
  }

  /**
   * Register a listener. Idempotent - adding the same handler reference
   * twice is a no-op. Use arrow functions or pre-bound methods to ensure
   * correct `this` inside the handler. Adding a handler while this Signal is
   * dispatching defers registration until the outermost dispatch finishes -
   * it does not receive the dispatch in progress, only the next one. A
   * `remove` followed by an `add` for the same handler within one outermost
   * dispatch nets to "still registered" - the add is not silently dropped
   * just because the remove was queued first. No-op once {@link
   * Signal.destroy} has been called.
   */
  public add(handler: SignalHandler<Args>): this {
    if (this._destroyed) {
      return this;
    }

    if (this._dispatchDepth > 0) {
      // Reconcile the latest intent in `_flushPending` against `_handlers`,
      // whose membership stays unchanged until the outermost dispatch ends.
      (this._pendingOps ??= new Map()).set(handler, 'add');
    } else {
      this._addHandler(handler);
    }

    return this;
  }

  /**
   * Register an independently owned listener and return its unsubscribe
   * function. Calling it or its `destroy()` method repeatedly is safe. Each call creates a
   * separate registration, even for the same handler; cancelling it leaves
   * other subscriptions and direct {@link add} registrations untouched.
   * Use the returned function, not {@link remove} with the original handler.
   *
   * Unsubscribing suppresses this listener immediately, including later in
   * the current dispatch and in nested dispatches. Physical removal still
   * waits until the outermost dispatch finishes, like {@link remove}.
   * Registration during dispatch remains deferred, like {@link add}.
   *
   * With `once: true`, the subscription cancels before invoking the handler,
   * so it fires at most once even when the handler throws or dispatches
   * reentrantly. Options are read when subscribing. A destroyed signal accepts
   * no registration and returns a harmless cleanup function.
   *
   * The returned function also implements {@link Destroyable}. Pass it to
   * {@link DestroyScope.track} or
   * {@link Scene.track} to release the subscription with its owner.
   */
  public subscribe(handler: SignalHandler<Args>, options?: SignalSubscribeOptions): SignalSubscription {
    return createSubscription(this, handler, options?.once ?? false);
  }

  /**
   * Register a listener that auto-removes itself after the first dispatch.
   * The internal wrapper reference differs from `handler`, so calling
   * {@link Signal.remove} with the original `handler` reference does NOT
   * remove it. Use {@link Signal.subscribe} with `once: true` when the
   * listener needs individual cancellation.
   *
   * The wrapper latches after its first call, so `handler` fires at most
   * once even if the wrapper is still present in `_handlers` for more than
   * one dispatch pass - e.g. a nested dispatch of this same Signal sees the
   * same wrapper the outer dispatch does, since the self-removal below is
   * itself deferred until the outermost dispatch completes.
   */
  public once(handler: SignalHandler<Args>): this {
    let fired = false;

    const wrapper = (...params: Args): void => {
      if (fired) {
        return;
      }

      fired = true;
      this.remove(wrapper);
      handler(...params);
    };

    this.add(wrapper);

    return this;
  }

  /**
   * Remove a previously registered handler. No-op if absent, and no-op once
   * {@link Signal.destroy} has been called. See {@link Signal.add} for how a
   * `remove` and a later `add` for the same handler reconcile when both are
   * requested during the same outermost dispatch.
   */
  public remove(handler: SignalHandler<Args>): this {
    if (this._destroyed) {
      return this;
    }

    if (this._dispatchDepth > 0) {
      (this._pendingOps ??= new Map()).set(handler, 'remove');
    } else if (this._indexedHandlers !== null) {
      this._updateIndexedHandler(this._indexedHandlers, handler, 'remove');
    } else {
      const index = this._handlers.indexOf(handler);

      if (index !== -1) {
        removeArrayItems(this._handlers, index, 1);
      }
    }

    return this;
  }

  /** Remove every listener. No-op once {@link Signal.destroy} has been called. */
  public clear(): this {
    if (this._destroyed) {
      return this;
    }

    if (this._dispatchDepth > 0) {
      // Every handler currently, actually present in `_handlers` must end
      // up removed, and anything only *pending* addition from earlier in
      // this same dispatch (not yet applied to `_handlers`) must never land
      // - replacing the whole map (rather than layering onto it) discards
      // those pending adds instead of carrying them past the clear.
      this._pendingOps = new Map(this._handlers.map(handler => [handler, 'remove'] as const));
    } else {
      this._handlers.length = 0;
      this._indexedHandlers?.clear();
    }

    return this;
  }

  /**
   * Notify every registered listener in registration order. Listeners may
   * safely add or remove themselves or others during dispatch - both kinds
   * of mutation are deferred until after the outermost dispatch completes.
   * A listener that calls {@link Signal.destroy} aborts this dispatch (and
   * every dispatch nested inside it) immediately: no further listener, at
   * any nesting level, is invoked, and any add/remove queued earlier in the
   * now-aborted dispatch(es) is discarded rather than applied.
   */
  public dispatch(...params: Args): this {
    let length = this._handlers.length;

    if (length === 0 && this._indexedHandlers !== null) {
      length = this._rebuildHandlerSnapshot(this._indexedHandlers);
    }

    if (!length) {
      return this;
    }

    this._dispatchDepth++;

    try {
      for (let i = 0; i < length; i++) {
        // Checked every iteration (not just once) so a `destroy()` called by
        // an earlier listener in *this* pass - or by a listener several
        // nested-dispatch frames down, unwinding back up through every
        // enclosing loop on the call stack - stops each of those loops
        // before it can index into `_handlers`, which `destroy()` has
        // already emptied. Without this, the loop below would throw
        // (`this._handlers[i]` no longer a function) instead of terminating
        // cleanly.
        if (this._destroyed) {
          break;
        }

        (this._handlers[i] as SignalHandler<Args>)(...params);
      }
    } finally {
      // A normal dispatch deliberately propagates listener exceptions, but
      // the emitter's own bookkeeping must never remain stuck in its
      // mid-dispatch state when that happens. A listener that dispatches
      // this same Signal again nests another call here - the depth counter
      // (rather than a boolean) ensures the outer dispatch, still mid-loop
      // above it on the stack, keeps seeing itself as "dispatching" until
      // that outer frame's own `finally` runs, so pending adds/removes flush
      // exactly once, after the outermost dispatch completes.
      this._dispatchDepth--;

      if (this._dispatchDepth === 0) {
        this._flushPending();
      }
    }

    return this;
  }

  /**
   * Notify every registered listener in registration order, isolating each
   * listener's exceptions individually instead of letting the first throw
   * abort the whole dispatch - used for lifecycle signals
   * (`Scene.onActivate`/`onSuspend`, `SceneDirector.onStateChange`/
   * `onChangeScene`/`onStartScene`/`onStopScene`) where a listener must
   * never be able to abort a state transition that already happened, or
   * silently prevent every listener registered after it from running.
   *
   * A throwing listener is reported to `onError` (itself guarded - a
   * throwing `onError` callback never propagates back into this dispatch)
   * and dispatch continues to the remaining listeners. A listener that calls
   * {@link Signal.destroy} still aborts this dispatch immediately, the same
   * as in {@link Signal.dispatch} - destruction is not a "throw" `onError`
   * can observe or recover from.
   * Both dispatch variants restore their bookkeeping in `finally` and share
   * the same depth counter, so nesting either variant inside the other still
   * defers adds/removals correctly until the
   * outermost call finishes.
   */
  public dispatchIsolated(onError: (error: unknown) => void, ...params: Args): this {
    let length = this._handlers.length;

    if (length === 0 && this._indexedHandlers !== null) {
      length = this._rebuildHandlerSnapshot(this._indexedHandlers);
    }

    if (!length) {
      return this;
    }

    this._dispatchDepth++;

    try {
      for (let i = 0; i < length; i++) {
        if (this._destroyed) {
          break;
        }

        try {
          (this._handlers[i] as SignalHandler<Args>)(...params);
        } catch (error) {
          try {
            onError(error);
          } catch {
            // A throwing onError listener must never propagate back into
            // the lifecycle dispatch that triggered it.
          }
        }
      }
    } finally {
      this._dispatchDepth--;

      if (this._dispatchDepth === 0) {
        this._flushPending();
      }
    }

    return this;
  }

  private _addHandler(handler: StoredHandler): void {
    // Keep small signals array-only. Bound linear scans and shifts on fan-out
    // channels by promoting them to the indexed representation once.
    if (this._indexedHandlers === null && this._handlers.length >= 64) {
      this._indexedHandlers = new Set(this._handlers);
    }

    if (this._indexedHandlers !== null) {
      this._updateIndexedHandler(this._indexedHandlers, handler, 'add');
    } else if (!this._handlers.includes(handler)) {
      this._handlers.push(handler);
    }
  }

  private _rebuildHandlerSnapshot(index: Set<StoredHandler>): number {
    for (const handler of index) {
      this._handlers.push(handler);
    }

    return this._handlers.length;
  }

  private _updateIndexedHandler(index: Set<StoredHandler>, handler: StoredHandler, op: PendingOp): void {
    const count = index.size;

    if (op === 'add') {
      index.add(handler);
    } else {
      index.delete(handler);
    }

    if (count !== index.size) {
      // Drop removed listener references even if the signal never dispatches again.
      this._handlers.length = 0;
    }
  }

  /**
   * Apply every deferred `add`/`remove`/`clear` once the outermost dispatch
   * has finished - each handler's *last* requested op wins, resolved against
   * whatever `_handlers` actually contains at this point (unchanged since
   * before the outermost dispatch began).
   */
  private _flushPending(): void {
    if (this._pendingOps === null) {
      return;
    }

    for (const [handler, op] of this._pendingOps) {
      if (op === 'add') {
        this._addHandler(handler);
      } else if (this._indexedHandlers !== null) {
        this._updateIndexedHandler(this._indexedHandlers, handler, op);
      } else {
        const index = this._handlers.indexOf(handler);

        if (index !== -1) {
          removeArrayItems(this._handlers, index, 1);
        }
      }
    }

    this._pendingOps = null;
  }

  /**
   * Permanently empty and disable this Signal. Idempotent - calling it more
   * than once, or on an already-empty Signal, is safe. `add`/`remove`/
   * `clear` become no-ops afterward.
   *
   * Safe to call from inside a listener while this Signal is dispatching:
   * the dispatch that triggered it (and every dispatch nested inside it on
   * the same call stack) terminates immediately after - no further
   * listener, at any nesting level, is invoked, and any add/remove queued
   * earlier in the now-aborted dispatch(es) is discarded rather than
   * applied once the call stack unwinds.
   */
  public destroy(): void {
    this._destroyed = true;
    this._handlers.length = 0;
    this._indexedHandlers = null;
    this._pendingOps = null;
  }
}
