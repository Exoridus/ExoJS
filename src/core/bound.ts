/**
 * Bind a public instance method once during instance initialization. Repeated
 * reads return the same function; inherited decorators bind the most-derived
 * override. Private and static methods are rejected. Does not batch calls.
 */
export const bound = <This extends object, Args extends unknown[], Result>(
  _method: (this: This, ...args: Args) => Result,
  context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Result> & {
    readonly static: false;
    readonly private: false;
  },
): void => {
  if (context.kind !== 'method' || context.static || context.private) {
    throw new TypeError('@bound supports public instance methods only.');
  }

  context.addInitializer(function (this: This): void {
    // A base initializer may already have bound the derived override.
    if (Object.hasOwn(this, context.name)) {
      return;
    }

    const method = context.access.get(this);
    Object.defineProperty(this, context.name, {
      value: method.bind(this),
      writable: true,
      configurable: true,
      enumerable: false,
    });
  });
};
