import { ComputedObservable, type ReadonlyObservable } from './Observable';

type SynchronousValue<T> = T extends PromiseLike<unknown> ? never : T;

/**
 * Create a lazy, cached, synchronous read-only observable. Reads executed by
 * the callback determine its current dependencies; ordinary getters track too.
 * Reuse the handle to share memoization. Unobserved handles retain no upstream subscriptions.
 *
 * As an instance getter decorator, returns the ordinary value and keeps a
 * separate memo per instance. Standard TypeScript decorators are required.
 */
export function computed<This extends object, T>(
  getter: (this: This) => T & SynchronousValue<T>,
  context: ClassGetterDecoratorContext<This, T> & { readonly static: false },
): (this: This) => T;

export function computed<T>(read: () => T & SynchronousValue<T>): ReadonlyObservable<T>;

export function computed<This extends object, T>(
  read: (this: This) => T,
  context?: ClassGetterDecoratorContext<This, T>,
): ReadonlyObservable<T> | ((this: This) => T) {
  if (context === undefined) {
    return new ComputedObservable(read);
  }

  if (context.kind !== 'getter' || context.static) {
    throw new TypeError('@computed supports instance getters only.');
  }

  const instances = new WeakMap<This, ReadonlyObservable<T>>();

  return function (this: This): T {
    let memo = instances.get(this);

    if (memo === undefined) {
      memo = new ComputedObservable(() => read.call(this));
      instances.set(this, memo);
    }

    return memo.value;
  };
}
