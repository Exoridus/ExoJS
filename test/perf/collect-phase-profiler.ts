import { performance } from 'node:perf_hooks';

export type CollectPhase = 'traversal' | 'cull' | 'world-transform' | 'material-key';

export interface CollectProfileMethod {
  readonly prototype: object;
  readonly method: string;
  readonly phase: CollectPhase;
}

/** Test-only scoped instrumentation; every prototype descriptor is restored on every exit. */
export const withCollectPhaseProfile = <T>(
  methods: readonly CollectProfileMethod[],
  totals: Record<CollectPhase, number>,
  run: () => T,
  now: () => number = () => performance.now(),
): T => {
  const stack: Array<{ start: number; childTime: number }> = [];
  const restore: Array<() => void> = [];

  try {
    for (const { prototype, method, phase } of methods) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, method);
      const original: unknown = Reflect.get(prototype, method);

      if (typeof original !== 'function') {
        throw new TypeError(`Cannot profile non-callable method ${method}.`);
      }

      Object.defineProperty(prototype, method, {
        configurable: true,
        enumerable: descriptor?.enumerable ?? false,
        writable: true,
        value(this: unknown, ...args: unknown[]): unknown {
          const frame = { start: now(), childTime: 0 };
          stack.push(frame);

          try {
            return Reflect.apply(original, this, args);
          } finally {
            stack.pop();
            const elapsed = now() - frame.start;
            totals[phase] += elapsed - frame.childTime;
            const parent = stack[stack.length - 1];

            if (parent !== undefined) {
              parent.childTime += elapsed;
            }
          }
        },
      });
      restore.push(() => {
        if (descriptor === undefined) {
          Reflect.deleteProperty(prototype, method);
        } else {
          Object.defineProperty(prototype, method, descriptor);
        }
      });
    }

    return run();
  } finally {
    for (let index = restore.length - 1; index >= 0; index--) {
      restore[index]!();
    }
  }
};
