import { batchUpdates } from './reactivity';

/**
 * Batch one synchronous method call, preserving its receiver, arguments,
 * result and exception. The batch ends before an asynchronous continuation;
 * returning a Promise is an error. Combines with `@bound` in either order.
 */
export const batch = <This, Args extends unknown[], Result>(
  method: ((this: This, ...args: Args) => Result) & (Result extends PromiseLike<unknown> ? never : unknown),
  context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Result>,
): ((this: This, ...args: Args) => Result) => {
  if (context.kind !== 'method') {
    throw new TypeError('@batch supports methods only.');
  }

  return function (this: This, ...args: Args): Result {
    return batchUpdates(() => method.apply(this, args));
  };
};
