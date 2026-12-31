import { Signal } from '#core/Signal';

describe('Signal type-level assertions', () => {
  it('dispatch parameters match the Args tuple', () => {
    expectTypeOf(new Signal<[number, string]>().dispatch).parameter(0).toBeNumber();
    expectTypeOf(new Signal<[number, string]>().dispatch).parameter(1).toBeString();
  });

  it('Signal<[]> dispatch takes no parameters', () => {
    expectTypeOf(new Signal<[]>().dispatch).parameters.toEqualTypeOf<[]>();
  });

  it('dispatch is a function', () => {
    expectTypeOf(new Signal<[number]>().dispatch).toBeFunction();
  });

  it('count is a number', () => {
    expectTypeOf(new Signal<[boolean]>().count).toBeNumber();
  });

  it('has returns boolean', () => {
    expectTypeOf(new Signal<[number]>().has).returns.toBeBoolean();
  });

  it('add, remove, clear return this for chaining', () => {
    const sig = new Signal<[]>();
    expectTypeOf(sig.add).returns.toEqualTypeOf(sig);
    expectTypeOf(sig.remove).returns.toEqualTypeOf(sig);
    expectTypeOf(sig.clear).returns.toEqualTypeOf(sig);
  });
});

describe('indexed Signal listeners', () => {
  it('keeps registration order and defers indexed membership changes through nested dispatch', () => {
    const signal = Signal._createIndexed<[phase: string]>();
    const seen: string[] = [];
    const failure = new Error('listener failure');

    const next = (phase: string): void => {
      seen.push(`next ${phase}`);
    };

    const second = (phase: string): void => {
      seen.push(`second ${phase}`);
    };

    const last = (phase: string): void => {
      seen.push(`last ${phase}`);

      if (phase === 'nested') {
        throw failure;
      }
    };

    signal
      .add(phase => {
        seen.push(`first ${phase}`);

        if (phase !== 'outer') {
          return;
        }

        signal.remove(second).add(second).remove(last).add(next).add(next);
        expect(signal.count).toBe(3);
        expect(signal.has(last)).toBe(true);
        expect(signal.has(next)).toBe(false);
        signal.dispatchIsolated(error => {
          expect(error).toBe(failure);
          seen.push('reported');
        }, 'nested');
      })
      .add(second)
      .add(last);

    signal.dispatch('outer');
    signal.dispatch('next');
    signal.remove(second).add(second).dispatch('readded');

    expect(seen).toEqual([
      'first outer',
      'first nested',
      'second nested',
      'last nested',
      'reported',
      'second outer',
      'last outer',
      'first next',
      'second next',
      'next next',
      'first readded',
      'next readded',
      'second readded',
    ]);
    expect(signal.count).toBe(3);
    expect(signal.has(last)).toBe(false);
    signal.clear().dispatch('cleared');
    expect(signal.count).toBe(0);
    expect(seen).toHaveLength(13);
  });

  it('immediately destroys the active indexed snapshot and discards deferred registrations', () => {
    const signal = Signal._createIndexed<[nested: boolean]>();
    const second = vi.fn();
    const pending = vi.fn();

    signal
      .add(nested => {
        if (nested) {
          signal.destroy();
        } else {
          signal.clear().add(pending).dispatch(true);
        }
      })
      .add(second)
      .dispatch(false);

    signal.dispatch(false);
    expect(second).not.toHaveBeenCalled();
    expect(pending).not.toHaveBeenCalled();
    expect(signal.has(pending)).toBe(false);
    expect(signal.count).toBe(0);
  });
});

describe('Signal.subscribe', () => {
  it('uses the same idempotent cleanup through callable and Destroyable contracts', () => {
    const signal = new Signal();
    const listener = vi.fn();
    const subscription = signal.subscribe(listener);

    signal.dispatch();
    subscription.destroy();
    subscription();
    subscription.destroy();
    signal.dispatch();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(signal.count).toBe(0);
  });

  it('forwards the typed arguments and returns an idempotent unsubscribe function', () => {
    const signal = new Signal<[number, string]>();
    const listener = vi.fn<(value: number, label: string) => void>();
    const unsubscribe = signal.subscribe(listener);

    signal.dispatch(42, 'ready');
    expect(listener).toHaveBeenCalledExactlyOnceWith(42, 'ready');
    expect(signal.count).toBe(1);

    unsubscribe();
    unsubscribe();
    signal.dispatch(43, 'later');

    expect(listener).toHaveBeenCalledTimes(1);
    expect(signal.count).toBe(0);
  });

  it('owns each subscription separately from the same handler added or subscribed elsewhere', () => {
    const signal = new Signal();
    const listener = vi.fn();

    signal.add(listener);
    const unsubscribeFirst = signal.subscribe(listener);
    const unsubscribeSecond = signal.subscribe(listener);

    expect(signal.count).toBe(3);
    signal.dispatch();
    expect(listener).toHaveBeenCalledTimes(3);

    unsubscribeFirst();
    expect(signal.has(listener)).toBe(true);
    signal.dispatch();
    expect(listener).toHaveBeenCalledTimes(5);

    signal.remove(listener);
    signal.dispatch();
    expect(listener).toHaveBeenCalledTimes(6);

    unsubscribeSecond();
    expect(signal.count).toBe(0);
  });

  it('suppresses an unsubscribed listener immediately while raw removals remain deferred through nested dispatch', () => {
    const signal = new Signal();
    const calls: string[] = [];
    const errors: unknown[] = [];
    let nested = false;
    let unsubscribe = (): void => {};

    const raw = (): void => {
      calls.push('raw');
    };

    signal.add(() => {
      signal.remove(raw);
      unsubscribe();

      if (!nested) {
        nested = true;
        signal.dispatchIsolated(error => errors.push(error));
      }
    });
    signal.add(raw);
    unsubscribe = signal.subscribe(() => calls.push('subscribed'));

    signal.dispatch();

    expect(calls).toEqual(['raw', 'raw']);
    expect(errors).toEqual([]);
    expect(signal.count).toBe(1);
  });

  it('defers a new subscription until the outermost dispatch finishes', () => {
    const signal = new Signal();
    const listener = vi.fn();

    signal.once(() => {
      signal.subscribe(listener);
      signal.dispatch();
    });
    signal.dispatch();
    expect(listener).not.toHaveBeenCalled();

    signal.dispatch();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('can cancel a subscription before its deferred registration takes effect', () => {
    const signal = new Signal();
    const listener = vi.fn();

    signal.once(() => {
      const unsubscribe = signal.subscribe(listener);

      unsubscribe();
    });
    signal.dispatch();
    signal.dispatch();

    expect(listener).not.toHaveBeenCalled();
    expect(signal.count).toBe(0);
  });

  it('can cancel a once subscription without removing unrelated listeners', () => {
    const signal = new Signal();
    const cancelled = vi.fn();
    const survivor = vi.fn();
    const unsubscribe = signal.subscribe(cancelled, { once: true });

    signal.add(survivor);
    unsubscribe();
    signal.dispatch();

    expect(cancelled).not.toHaveBeenCalled();
    expect(survivor).toHaveBeenCalledTimes(1);
    expect(signal.count).toBe(1);
  });

  it('latches a once subscription before a listener can dispatch reentrantly', () => {
    const signal = new Signal();
    const calls: string[] = [];

    signal.subscribe(
      () => {
        calls.push('once');
        signal.dispatch();
      },
      { once: true },
    );
    signal.subscribe(() => calls.push('persistent'));
    signal.dispatch();

    expect(calls).toEqual(['once', 'persistent', 'persistent']);
    expect(signal.count).toBe(1);
  });

  it('removes a once subscription even when its listener throws', () => {
    const signal = new Signal();
    const listener = vi.fn(() => {
      throw new Error('listener failed');
    });

    signal.subscribe(listener, { once: true });

    expect(() => signal.dispatch()).toThrow('listener failed');
    expect(() => signal.dispatch()).not.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(signal.count).toBe(0);
  });

  it('keeps isolated error delivery and later listeners for a throwing subscription', () => {
    const signal = new Signal();
    const failure = new Error('listener failed');
    const onError = vi.fn();
    const survivor = vi.fn();

    signal.subscribe(
      () => {
        throw failure;
      },
      { once: true },
    );
    signal.subscribe(survivor);
    signal.dispatchIsolated(onError);

    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(survivor).toHaveBeenCalledTimes(1);
    expect(signal.count).toBe(1);
  });

  it('captures the once option when the subscription is created', () => {
    const signal = new Signal();
    const listener = vi.fn();
    const options = { once: true };

    signal.subscribe(listener, options);
    options.once = false;
    signal.dispatch();
    signal.dispatch();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('preserves deferred clear semantics for subscribed listeners', () => {
    const signal = new Signal();
    const listener = vi.fn();

    signal.once(() => signal.clear());
    const unsubscribe = signal.subscribe(listener);

    signal.dispatch();
    signal.dispatch();
    unsubscribe();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(signal.count).toBe(0);
  });

  it('returns harmless cleanup after the signal is destroyed', () => {
    const signal = new Signal();
    const listener = vi.fn();
    const unsubscribe = signal.subscribe(listener);

    signal.destroy();
    const lateUnsubscribe = signal.subscribe(listener, { once: true });

    unsubscribe();
    lateUnsubscribe();
    lateUnsubscribe();
    signal.dispatch();

    expect(listener).not.toHaveBeenCalled();
    expect(signal.count).toBe(0);
  });

  it('uses the public registration hooks of Signal subclasses', () => {
    class ObservedSignal extends Signal<[number]> {
      public registrations = 0;
      public removals = 0;

      public override add(handler: (value: number) => void): this {
        this.registrations++;

        return super.add(handler);
      }

      public override remove(handler: (value: number) => void): this {
        this.removals++;

        return super.remove(handler);
      }
    }

    const signal = new ObservedSignal();
    const unsubscribe = signal.subscribe(() => {});

    expect(signal.registrations).toBe(1);
    unsubscribe();
    unsubscribe();
    expect(signal.removals).toBe(1);
  });

  it('rolls back a subscription when a subclass throws after registration', () => {
    const failure = new Error('registration failed');

    class FailingSignal extends Signal {
      public fail = false;

      public override add(handler: () => void): this {
        super.add(handler);

        if (this.fail) {
          throw failure;
        }

        return this;
      }
    }

    const signal = new FailingSignal();
    const survivor = vi.fn();
    const listener = vi.fn();

    signal.add(survivor);
    signal.fail = true;

    expect(() => signal.subscribe(listener)).toThrow(failure);
    expect(signal.count).toBe(1);
    signal.dispatch();
    expect(survivor).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it('cancels a failed registration queued during dispatch', () => {
    const failure = new Error('registration failed');

    class FailingSignal extends Signal {
      public fail = false;

      public override add(handler: () => void): this {
        super.add(handler);

        if (this.fail) {
          throw failure;
        }

        return this;
      }
    }

    const signal = new FailingSignal();
    const listener = vi.fn();

    signal.once(() => {
      signal.fail = true;
      expect(() => signal.subscribe(listener)).toThrow(failure);
    });
    signal.dispatch();
    signal.dispatch();

    expect(signal.count).toBe(0);
    expect(listener).not.toHaveBeenCalled();
  });

  it('retains both registration and rollback failures while suppressing the listener', () => {
    const failure = new Error('registration failed');
    const cleanupFailure = new Error('cleanup failed');

    class FailingSignal extends Signal {
      public override add(handler: () => void): this {
        super.add(handler);

        throw failure;
      }

      public override remove(): this {
        throw cleanupFailure;
      }
    }

    const signal = new FailingSignal();
    const listener = vi.fn();
    let caught: unknown;

    try {
      signal.subscribe(listener);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AggregateError);

    if (caught instanceof AggregateError) {
      expect(caught.errors).toEqual([failure, cleanupFailure]);
    }

    signal.dispatch();
    expect(listener).not.toHaveBeenCalled();
    signal.destroy();
  });
});

describe('Signal', () => {
  it('dispatches to every binding even when handlers mutate _bindings mid-iteration', () => {
    const signal = new Signal();
    const calls: string[] = [];

    signal.once(() => {
      calls.push('a');
    });
    signal.once(() => {
      calls.push('b');
    });
    signal.once(() => {
      calls.push('c');
    });

    signal.dispatch();

    expect(calls).toEqual(['a', 'b', 'c']);
    expect(signal.count).toBe(0);
  });

  it('notifies every listener regardless of what a handler returns', () => {
    const signal = new Signal();
    const calls: string[] = [];

    signal.add(() => {
      calls.push('a');
    });
    signal.add(() => {
      calls.push('b');
    });
    signal.add(() => {
      calls.push('c');
    });

    signal.dispatch();

    expect(calls).toEqual(['a', 'b', 'c']);
  });

  it('forwards arguments to handlers', () => {
    const signal = new Signal<[number, string]>();
    const received: Array<[number, string]> = [];

    signal.add((value, label) => {
      received.push([value, label]);
    });
    signal.dispatch(42, 'hello');

    expect(received).toEqual([[42, 'hello']]);
  });

  it('restores normal dispatch bookkeeping when a listener throws', () => {
    const signal = new Signal();

    const thrower = (): void => {
      signal.remove(thrower);

      throw new Error('boom');
    };

    signal.add(thrower);

    expect(() => signal.dispatch()).toThrow('boom');

    // The self-removal was deferred while dispatching, but must have been
    // flushed by finally even though the listener aborted dispatch.
    expect(signal.has(thrower)).toBe(false);

    const survivor = vi.fn();

    signal.add(survivor);
    expect(() => signal.dispatch()).not.toThrow();
    expect(survivor).toHaveBeenCalledTimes(1);
  });

  it('a nested dispatch() on the same Signal does not flush the outer dispatch early', () => {
    // Regression: a boolean re-entrancy guard would have the inner
    // dispatch's `finally` clear the flag as it returns, so the still-running
    // outer loop below would see the guard cleared and flush pending
    // removals mid-iteration instead of after the outer dispatch completes.
    const signal = new Signal();
    const calls: string[] = [];
    let nested = false;

    const b = (): void => void calls.push('b');

    const a = (): void => {
      calls.push('a');

      if (!nested) {
        nested = true;
        signal.remove(b);
        signal.dispatch(); // nested dispatch — must not flush `b`'s removal yet
      }
    };

    signal.add(a);
    signal.add(b);
    signal.dispatch();

    // Neither the nested dispatch nor the outer dispatch mutate `_handlers`
    // itself while depth > 0, so both loops still walk the full [a, b] they
    // started with: the nested dispatch reaches `b` once, then the outer
    // loop's own iteration (resumed after `a` returns) reaches it again -
    // proving the outer dispatch still sees the listener set it started
    // with instead of a set truncated by an early flush.
    expect(calls).toEqual(['a', 'a', 'b', 'b']);
    // The removal itself still lands exactly once, only after the
    // outermost dispatch's `finally` runs.
    expect(signal.has(b)).toBe(false);
    expect(signal.count).toBe(1);
  });

  it('a nested dispatch() combined with clear() during dispatch defers the clear to the outermost dispatch', () => {
    const signal = new Signal();
    const calls: string[] = [];
    let nested = false;

    const b = (): void => void calls.push('b');

    const a = (): void => {
      calls.push('a');

      if (!nested) {
        nested = true;
        signal.clear();
        signal.dispatch();
      }
    };

    signal.add(a);
    signal.add(b);
    signal.dispatch();

    // Same reasoning as the `remove()` case above: `clear()` only snapshots
    // pending removals while depth > 0, it does not touch `_handlers`, so
    // both the nested and the outer loop still run over [a, b] in full.
    expect(calls).toEqual(['a', 'a', 'b', 'b']);
    expect(signal.count).toBe(0);
  });

  it('a nested dispatch() combined with once() during dispatch still fires the handler at most once', () => {
    // Regression: the once wrapper stays in `_handlers` for both the nested
    // and the outer pass (its self-removal is deferred while depth > 0, same
    // as the plain `remove()` case above), so without an internal "already
    // fired" latch the wrapper itself would run twice and call `handler`
    // twice - quietly breaking the "once" contract instead of the old code's
    // loud crash. The latch inside the wrapper must make the second
    // invocation a no-op.
    const signal = new Signal();
    const calls: string[] = [];
    let nested = false;

    const onceHandler = vi.fn(() => calls.push('once'));

    const a = (): void => {
      calls.push('a');

      if (!nested) {
        nested = true;
        signal.dispatch(); // nested dispatch — triggers the once wrapper before the outer loop reaches it too
      }
    };

    signal.add(a);
    signal.once(onceHandler);
    signal.dispatch();

    // `a` still runs twice (nested + outer pass, same as every other test in
    // this block), but `handler` itself only ever runs once.
    expect(calls).toEqual(['a', 'a', 'once']);
    expect(onceHandler).toHaveBeenCalledTimes(1);
    // The wrapper's self-removal lands exactly once, leaving only `a` behind.
    expect(signal.count).toBe(1);
  });

  it('mixing dispatch() and dispatchIsolated() nesting shares the same depth counter', () => {
    const signal = new Signal();
    const calls: string[] = [];
    let nested = false;

    const b = (): void => void calls.push('b');

    const a = (): void => {
      calls.push('a');

      if (!nested) {
        nested = true;
        signal.remove(b);
        signal.dispatchIsolated(() => {}); // nested isolated dispatch inside a normal dispatch
      }
    };

    signal.add(a);
    signal.add(b);
    signal.dispatch();

    expect(calls).toEqual(['a', 'a', 'b', 'b']);
    expect(signal.has(b)).toBe(false);
    expect(signal.count).toBe(1);
  });

  it('add() during dispatch defers registration to the next dispatch — not even a nested dispatch of the same Signal sees it early', () => {
    const signal = new Signal();
    const calls: string[] = [];
    let nested = false;

    const c = (): void => void calls.push('c');

    const a = (): void => {
      calls.push('a');

      if (!nested) {
        nested = true;
        signal.add(c);
        signal.dispatch(); // nested dispatch — `c` must not fire here either
      }
    };

    signal.add(a);
    signal.dispatch();

    // Neither the nested dispatch nor the rest of the outer dispatch invoke
    // `c` - it was added mid-dispatch, so it only takes effect once this
    // outermost dispatch has fully returned.
    expect(calls).toEqual(['a', 'a']);
    // The add itself did land, just deferred - `c` is registered now...
    expect(signal.has(c)).toBe(true);

    calls.length = 0;
    signal.dispatch();
    // ...and fires starting with the very next dispatch.
    expect(calls).toEqual(['a', 'c']);
  });

  it('add() of the same handler twice during dispatch is still idempotent', () => {
    const signal = new Signal();
    const calls: string[] = [];
    const b = (): void => void calls.push('b');
    let addCount = 0;

    const a = (): void => {
      calls.push('a');
      addCount++;

      if (addCount <= 2) {
        signal.add(b);
      }
    };

    signal.add(a);
    signal.dispatch(); // `a` calls add(b) once while depth > 0 — must not queue duplicate pending adds

    expect(signal.count).toBe(2);

    calls.length = 0;
    signal.dispatch();
    expect(calls).toEqual(['a', 'b']); // `b` present exactly once, not duplicated
  });

  it('remove() then add() for the same handler within one dispatch nets to "still registered"', () => {
    // Regression: add() used to consult the un-flushed `_handlers` array -
    // still physically containing `h` while depth > 0 - and treat that as
    // "already registered, nothing to do", so it queued no pending op. The
    // later flush then only saw the pending remove and dropped `h` for good,
    // even though the caller's last word on `h` was "add it back".
    const signal = new Signal();
    const calls: string[] = [];
    const h = (): void => void calls.push('h');

    const trigger = (): void => {
      calls.push('trigger');
      signal.remove(h);
      signal.add(h);
    };

    signal.add(trigger);
    signal.add(h);
    signal.dispatch(); // `h` is still in the handler set dispatch() started with, so it still fires this pass

    expect(calls).toEqual(['trigger', 'h']);
    expect(signal.has(h)).toBe(true); // net effect of remove-then-add: still registered

    calls.length = 0;
    signal.dispatch();
    expect(calls).toEqual(['trigger', 'h']); // and it keeps firing on subsequent dispatches
  });

  it('add() then remove() for the same (not-yet-present) handler within one dispatch nets to "never registered"', () => {
    const signal = new Signal();
    const calls: string[] = [];
    const h = (): void => void calls.push('h');

    const trigger = (): void => {
      calls.push('trigger');
      signal.add(h);
      signal.remove(h);
    };

    signal.add(trigger);
    signal.dispatch();

    expect(calls).toEqual(['trigger']);
    expect(signal.has(h)).toBe(false);
    expect(signal.count).toBe(1); // only `trigger`
  });

  it('clear() during dispatch discards a pending add queued earlier in the same dispatch', () => {
    const signal = new Signal();
    const calls: string[] = [];
    const c = (): void => void calls.push('c');

    const trigger = (): void => {
      calls.push('trigger');
      signal.add(c);
      signal.clear();
    };

    signal.add(trigger);
    signal.dispatch();

    expect(signal.count).toBe(0); // clear() wins — `c` never lands, `trigger` is gone too

    calls.length = 0;
    signal.dispatch();
    expect(calls).toEqual([]);
  });

  it('destroy() called from a listener aborts the dispatch instead of throwing, and remaining listeners do not run', () => {
    // Regression: destroy() emptied `_handlers` in place while dispatch()
    // was still iterating a pre-captured `length`, so the very next
    // iteration indexed past the (now truncated-to-empty) array and threw
    // `this._handlers[i] is not a function`.
    const signal = new Signal();
    const calls: string[] = [];

    signal.add(() => {
      calls.push('a');
      signal.destroy();
    });
    signal.add(() => calls.push('b')); // must NOT run — destroy() happened first
    signal.add(() => calls.push('c')); // must NOT run either

    expect(() => signal.dispatch()).not.toThrow();
    expect(calls).toEqual(['a']);
    expect(signal.count).toBe(0);

    // The signal is left destroyed, not merely emptied - further mutation
    // is inert rather than resurrecting it.
    signal.add(() => calls.push('resurrected'));
    expect(signal.count).toBe(0);
    expect(() => signal.dispatch()).not.toThrow();
    expect(calls).toEqual(['a']);
  });

  it('destroy() called from a nested dispatch unwinds every enclosing dispatch on the same Signal cleanly', () => {
    const signal = new Signal();
    const calls: string[] = [];
    let nested = false;

    const c = (): void => void calls.push('c'); // registered after `a`/`b` — must never run once destroyed

    const b = (): void => {
      calls.push('b');
      signal.destroy(); // called from inside a *nested* dispatch frame
    };

    const a = (): void => {
      calls.push('a');

      if (!nested) {
        nested = true;
        signal.dispatch(); // nested dispatch — `b` (and destroy()) run inside this
      }
    };

    signal.add(a);
    signal.add(b);
    signal.add(c);

    expect(() => signal.dispatch()).not.toThrow();

    // Nested dispatch: a, a (re-entrant), b (destroys) - both the nested
    // loop (at its next index) and the outer loop (resumed after `a`
    // returns) see `_destroyed` and stop before ever reaching `c`.
    expect(calls).toEqual(['a', 'a', 'b']);
    expect(signal.count).toBe(0);
  });
});

describe('dispatchIsolated', () => {
  it('calls onError and continues to the remaining listeners when one throws', () => {
    const signal = new Signal();
    const calls: string[] = [];
    const errors: unknown[] = [];
    const failure = new Error('listener boom');

    signal.add(() => calls.push('a'));
    signal.add(() => {
      throw failure;
    });
    signal.add(() => calls.push('c'));

    signal.dispatchIsolated(error => errors.push(error));

    expect(calls).toEqual(['a', 'c']);
    expect(errors).toEqual([failure]);
  });

  it('a throwing onError itself never propagates out of dispatchIsolated', () => {
    const signal = new Signal();

    signal.add(() => {
      throw new Error('listener boom');
    });

    expect(() =>
      signal.dispatchIsolated(() => {
        throw new Error('onError boom');
      }),
    ).not.toThrow();
  });

  it('notifies every listener regardless of what a handler returns', () => {
    const signal = new Signal();
    const calls: string[] = [];

    signal.add(() => {
      calls.push('a');
    });
    signal.add(() => {
      calls.push('b');
    });

    signal.dispatchIsolated(() => {});

    expect(calls).toEqual(['a', 'b']);
  });

  it('_dispatchDepth is always cleared via finally, even after a throw — remove()/add() work normally afterward', () => {
    const signal = new Signal();

    const thrower = (): void => {
      throw new Error('boom');
    };

    signal.add(thrower);
    signal.dispatchIsolated(() => {});

    expect(signal.has(thrower)).toBe(true); // isolation does not remove the listener

    signal.remove(thrower);
    expect(signal.has(thrower)).toBe(false); // removal applies immediately — proves _dispatchDepth was decremented back to 0, not left stuck above 0 (which would defer this removal into _pendingOps instead)

    const calls: string[] = [];

    signal.add(() => calls.push('second-dispatch-listener'));
    signal.dispatch();

    expect(calls).toEqual(['second-dispatch-listener']);
  });

  it('a listener removing itself mid-dispatch (via isolated dispatch) is still deferred correctly', () => {
    const signal = new Signal();
    const calls: string[] = [];

    const selfRemoving: () => void = () => {
      calls.push('self');
      signal.remove(selfRemoving);
    };

    signal.add(selfRemoving);
    signal.add(() => calls.push('other'));

    signal.dispatchIsolated(() => {});
    expect(calls).toEqual(['self', 'other']);
    expect(signal.has(selfRemoving)).toBe(false);

    calls.length = 0;
    signal.dispatchIsolated(() => {});
    expect(calls).toEqual(['other']);
  });

  it('returns this for chaining', () => {
    const signal = new Signal();

    expect(signal.dispatchIsolated(() => {})).toBe(signal);
  });

  it('is a no-op (does not call onError) when there are no listeners', () => {
    const signal = new Signal();
    const onError = vi.fn();

    signal.dispatchIsolated(onError);

    expect(onError).not.toHaveBeenCalled();
  });
});

describe('Signal with many listeners', () => {
  it('keeps order and last intent across nested dispatch, promotion and bulk removal', () => {
    const signal = new Signal<[boolean]>();
    const calls: number[] = [];
    const listeners = Array.from({ length: 256 }, (_, i) => () => {
      calls.push(i);
    });
    signal.once(() => {
      for (const listener of listeners) {
        signal.add(listener);
      }
    });
    signal.dispatch(false);
    expect(signal.count).toBe(256);
    const first = listeners[0]!;
    signal.add(first).add(nested => {
      if (!nested) {
        signal.clear().add(first).add(listeners[5]!).remove(first);
        signal.dispatch(true);
      }
    });
    signal.dispatch(false);
    expect(calls).toEqual([...listeners.keys(), ...listeners.keys()]);
    expect(signal.count).toBe(1);
    signal.dispatch(false);
    expect(calls.at(-1)).toBe(5);
    expect(signal.has(first)).toBe(false);
  });
});
