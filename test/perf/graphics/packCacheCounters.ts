import { allocationObserverDisabledReason, installObserverMethods, nullableCounterDelta, readObserverMethod } from './observerMethods';

export interface GraphicsPackCacheCounts {
  readonly calls: number | null;
  readonly creations: number | null;
  readonly hits: number | null;
  readonly declines: number | null;
}

interface PackCache {
  readonly _entries: Map<object, { readonly mesh: object }>;
  get(sources: ReadonlyArray<{ readonly mesh: object }>, start: number, end: number, frame: number): object | null;
}

/** Structural discovery keeps the harness runnable on checkouts without native packs. */
export const observeGraphicsPackCache = (candidate: object | null, enabled = true) => {
  const cache = candidate as PackCache | null;
  const original = cache === null ? undefined : readObserverMethod(cache, 'get');
  let calls = 0;
  let creations = 0;
  let hits = 0;
  let declines = 0;
  let issue: string | null = enabled ? 'native pack-cache hook unavailable or not replaceable' : allocationObserverDisabledReason;
  let restore = (): void => {};

  if (enabled && cache !== null && cache._entries instanceof Map && typeof original === 'function') {
    const get = original as PackCache['get'];

    const observedGet: PackCache['get'] = function (this: PackCache, sources, start, end, frame) {
      const first = sources[start]!.mesh;
      const before = this._entries.get(first)?.mesh;
      const result = get.call(this, sources, start, end, frame);
      const after = this._entries.get(first)?.mesh;
      calls++;

      if (result === null) {
        declines++;
      } else if (result !== after) {
        issue = 'unrecognized native pack-cache result or entry identity';
      } else if (result === before) {
        hits++;
      } else {
        creations++;
      }

      return result;
    };

    const installed = installObserverMethods([{ target: cache, name: 'get', replacement: observedGet }]);

    if (installed !== null) {
      issue = null;
      restore = installed;
    }
  }

  return {
    read: (): GraphicsPackCacheCounts => ({
      calls: issue === null ? calls : null,
      creations: issue === null ? creations : null,
      hits: issue === null ? hits : null,
      declines: issue === null ? declines : null,
    }),
    availability: (): string | null => issue,
    restore,
  };
};

export const graphicsPackCacheDelta = (current: GraphicsPackCacheCounts, previous: GraphicsPackCacheCounts): GraphicsPackCacheCounts => ({
  calls: nullableCounterDelta(current.calls, previous.calls),
  creations: nullableCounterDelta(current.creations, previous.creations),
  hits: nullableCounterDelta(current.hits, previous.hits),
  declines: nullableCounterDelta(current.declines, previous.declines),
});
