import { derive, type ObservedValue, type ReadonlyObservable } from './Observable';
import { runPureProjection } from './reactivity';

type ObservableValues<Sources extends ReadonlyArray<ReadonlyObservable<unknown>>> = {
  -readonly [K in keyof Sources]: ObservedValue<Sources[K]>;
};

/**
 * Derive a read-only value from several observable sources.
 *
 * ```ts
 * const fraction = combineObservables([health, maximum], (hp, max) => max > 0 ? hp / max : 0);
 * ```
 *
 * `project` receives current values in source order and must depend only on
 * those arguments. The source list is copied during construction; repeated
 * sources keep their argument positions but are subscribed to only once.
 *
 * The result follows {@link ReadonlyObservable.map}'s lazy caching, equality,
 * batching and notification rules. It observes its sources only while it has
 * subscribers and never destroys them. An empty list produces a lazy constant.
 */
export const combineObservables = <const Sources extends ReadonlyArray<ReadonlyObservable<unknown>>, Result>(
  sources: Sources,
  project: (...values: ObservableValues<Sources>) => Result,
): ReadonlyObservable<Result> => {
  const inputs = [...sources];
  const dependencies = [...new Set(inputs)];
  let availableValues: unknown[] | undefined = new Array(inputs.length);

  return derive(dependencies, () => {
    // A source getter can reenter this projection while an outer read is in progress.
    const values = availableValues ?? new Array<unknown>(inputs.length);
    availableValues = undefined;

    try {
      for (let index = 0; index < inputs.length; index++) {
        values[index] = inputs[index]!.value;
      }

      return runPureProjection(() => project(...(values as ObservableValues<Sources>)));
    } finally {
      // Reuse the argument buffer without retaining old source values while unobserved.
      values.fill(undefined);
      availableValues = values;
    }
  });
};
