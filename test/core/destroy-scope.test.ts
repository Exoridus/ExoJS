import { DestroyScope } from '#core/DestroyScope';
import { Scene } from '#core/scene/Scene';
import { Signal } from '#core/Signal';
import type { Destroyable } from '#core/types';

// A Destroyable that records the order in which it is torn down. `__DEV__` is
// `true` under vitest (see vitest.config.ts `define`), so DestroyScope rethrows
// collected destroy errors as an AggregateError.

class Tracker implements Destroyable {
  public destroyed = false;

  public constructor(
    public readonly name: string,
    private readonly _log: string[],
    private readonly _throwOnDestroy = false,
  ) {}

  public destroy(): void {
    this.destroyed = true;
    this._log.push(this.name);

    if (this._throwOnDestroy) {
      throw new Error(`destroy failed: ${this.name}`);
    }
  }
}

describe('DestroyScope', () => {
  test('track returns its argument and is idempotent', () => {
    const scope = new DestroyScope();
    const log: string[] = [];
    const a = new Tracker('a', log);

    expect(scope.track(a)).toBe(a);
    scope.track(a); // duplicate registration

    expect(scope.size).toBe(1);
    expect(scope.has(a)).toBe(true);

    scope.destroy();
    expect(log).toEqual(['a']); // destroyed exactly once
  });

  test('destroy tears down in reverse registration order', () => {
    const scope = new DestroyScope();
    const log: string[] = [];
    scope.track(new Tracker('a', log));
    scope.track(new Tracker('b', log));
    scope.track(new Tracker('c', log));

    scope.destroy();

    expect(log).toEqual(['c', 'b', 'a']);
  });

  test('retracking released objects restores reverse order by their last admission', () => {
    const scope = new DestroyScope();
    const log: string[] = [];
    const items = Array.from({ length: 100 }, (_, i) => scope.track(new Tracker(String(i), log)));

    for (const item of items) {
      if (Number(item.name) % 2 === 0) {
        expect(scope.untrack(item)).toBe(true);
        scope.track(item);
      }
    }

    scope.destroy();
    expect(log).toEqual(
      [...items.filter((_, i) => i % 2 === 0).reverse(), ...items.filter((_, i) => i % 2 !== 0).reverse()].map(item => item.name),
    );
  });

  test('destroy is idempotent', () => {
    const scope = new DestroyScope();
    const log: string[] = [];
    scope.track(new Tracker('a', log));

    scope.destroy();
    scope.destroy();

    expect(log).toEqual(['a']);
    expect(scope.destroyed).toBe(true);
    expect(scope.size).toBe(0);
  });

  test('untrack removes an item so it is not destroyed', () => {
    const scope = new DestroyScope();
    const log: string[] = [];
    const a = new Tracker('a', log);
    const b = new Tracker('b', log);
    scope.track(a);
    scope.track(b);

    expect(scope.untrack(a)).toBe(true);
    expect(scope.untrack(a)).toBe(false); // already removed
    expect(scope.has(a)).toBe(false);

    scope.destroy();

    expect(a.destroyed).toBe(false);
    expect(b.destroyed).toBe(true);
    expect(log).toEqual(['b']);
  });

  test('track after dispose is a no-op', () => {
    const scope = new DestroyScope();
    const log: string[] = [];
    scope.destroy();

    const late = new Tracker('late', log);
    expect(scope.track(late)).toBe(late);
    expect(scope.has(late)).toBe(false);
    expect(late.destroyed).toBe(false);
  });

  test('destroy attempts every item even when one throws, then rethrows in dev', () => {
    const scope = new DestroyScope();
    const log: string[] = [];
    const a = new Tracker('a', log);
    const b = new Tracker('b', log, true); // throws on destroy
    const c = new Tracker('c', log);
    scope.track(a);
    scope.track(b);
    scope.track(c);

    expect(() => scope.destroy()).toThrow(AggregateError);

    // Reverse order, and every item was attempted despite b throwing.
    expect(log).toEqual(['c', 'b', 'a']);
    expect(a.destroyed).toBe(true);
    expect(c.destroyed).toBe(true);
  });

  test('_destroyCollectingFailures hands the failures back instead of throwing, so an owner can report them in any build', () => {
    const scope = new DestroyScope();
    const log: string[] = [];

    scope.track(new Tracker('a', log, true));
    scope.track(new Tracker('b', log));

    const failure = scope._destroyCollectingFailures();

    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure?.errors).toHaveLength(1);
    expect(log).toEqual(['b', 'a']);
    expect(scope.destroyed).toBe(true);
    expect(scope._destroyCollectingFailures()).toBeNull();
  });
});

describe('Scene — ownership via track()', () => {
  // Scene.destroy() is a pure user hook - tracked-resource
  // disposal is engine-owned teardown, run by SceneScope via
  // Scene._teardownInternals() (see scene-scope.test.ts for the full
  // permanent-teardown sequence this participates in).
  test('_teardownInternals() disposes resources tracked via track()', () => {
    const scene = new Scene();
    const log: string[] = [];
    const resource = scene.track(new Tracker('resource', log));

    expect(scene.track(resource)).toBe(resource); // fluent + idempotent

    scene.destroy(); // user hook — no infrastructure side effect
    expect(resource.destroyed).toBe(false);

    scene._teardownInternals();

    expect(resource.destroyed).toBe(true);
    expect(log).toEqual(['resource']);
  });
});

describe('Scope-owned signal subscriptions', () => {
  test('preserves subscription identity and releases mixed resources in reverse order', () => {
    const scope = new DestroyScope();
    const signal = new Signal();
    const listener = vi.fn();
    const log: string[] = [];
    const subscription = signal.subscribe(listener);

    scope.track({
      destroy(): void {
        log.push(String(signal.count));
      },
    });
    expect(scope.track(subscription)).toBe(subscription);
    scope.track(subscription);
    scope.track({
      destroy(): void {
        log.push(String(signal.count));
      },
    });

    expect(scope.has(subscription)).toBe(true);
    expect(scope.size).toBe(3);
    scope.destroy();
    scope.destroy();
    signal.dispatch();

    expect(log).toEqual(['1', '0']);
    expect(listener).not.toHaveBeenCalled();
    expect(scope.has(subscription)).toBe(false);
    expect(scope.size).toBe(0);
  });

  test('untracking returns cleanup responsibility without cancelling the subscription', () => {
    const scope = new DestroyScope();
    const signal = new Signal();
    const listener = vi.fn();
    const subscription = scope.track(signal.subscribe(listener));

    expect(scope.untrack(subscription)).toBe(true);
    expect(scope.untrack(subscription)).toBe(false);
    scope.destroy();
    signal.dispatch();
    expect(listener).toHaveBeenCalledTimes(1);

    subscription();
    signal.dispatch();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(signal.count).toBe(0);
  });

  test('scope teardown during dispatch immediately suppresses its later subscription', () => {
    const scope = new DestroyScope();
    const signal = new Signal();
    const listener = vi.fn();

    signal.add(() => scope.destroy());
    scope.track(signal.subscribe(listener));
    signal.dispatch();

    expect(listener).not.toHaveBeenCalled();
    expect(signal.count).toBe(1);
  });

  test('scene subscriptions survive the user hook and end at permanent teardown', () => {
    const scene = new Scene();
    const signal = new Signal<[number]>();
    const notifications: number[] = [];
    const subscription = scene.track(signal.subscribe(value => notifications.push(value)));

    signal.dispatch(1);
    scene.destroy();
    signal.dispatch(2);
    scene._teardownInternals();
    subscription();
    signal.dispatch(3);

    expect(notifications).toEqual([1, 2]);
    expect(signal.count).toBe(0);
  });
});
