import { graphicsPackCacheDelta, observeGraphicsPackCache } from './packCacheCounters';

class CacheFixture {
  public readonly _entries = new Map<object, { mesh: object }>();
  public decline = false;
  public replace = false;

  public get(sources: ReadonlyArray<{ mesh: object }>, start: number, _end: number, _frame: number): object | null {
    if (this.decline) {
      return null;
    }

    const first = sources[start].mesh;
    let entry = this._entries.get(first);

    if (entry === undefined || this.replace) {
      entry = { mesh: {} };
      this._entries.set(first, entry);
    }

    return entry.mesh;
  }
}

describe('Graphics native pack cache observations', () => {
  test('distinguishes creations, surviving identity hits, replacements, and declines', () => {
    const cache = new CacheFixture();
    const source = [{ mesh: {} }];
    const observer = observeGraphicsPackCache(cache);

    try {
      const first = cache.get(source, 0, 1, 1);
      expect(cache.get(source, 0, 1, 2)).toBe(first);
      cache.replace = true;
      expect(cache.get(source, 0, 1, 3)).not.toBe(first);
      cache.decline = true;
      expect(cache.get(source, 0, 1, 4)).toBeNull();
      expect(observer.read()).toEqual({ calls: 4, creations: 2, hits: 1, declines: 1 });
      expect(observer.availability()).toBeNull();
    } finally {
      observer.restore();
    }

    expect(Object.hasOwn(cache, 'get')).toBe(false);
  });

  test('records new admission after source disposal without inventing eviction counts', () => {
    const cache = new CacheFixture();
    const source = [{ mesh: {} }];
    const observer = observeGraphicsPackCache(cache);

    try {
      cache.get(source, 0, 1, 1);
      const before = observer.read();
      cache._entries.clear();
      cache.get(source, 0, 1, 2);
      expect(graphicsPackCacheDelta(observer.read(), before)).toEqual({ calls: 1, creations: 1, hits: 0, declines: 0 });
    } finally {
      observer.restore();
    }
  });

  test('makes an unexpected result unavailable instead of assuming it was a new pack', () => {
    const cache = new CacheFixture();
    cache.get = () => ({});
    const observer = observeGraphicsPackCache(cache);

    try {
      cache.get([{ mesh: {} }], 0, 1, 1);
      expect(Object.values(observer.read()).every(value => value === null)).toBe(true);
      expect(observer.availability()).toContain('unrecognized');
    } finally {
      observer.restore();
    }
  });

  test('keeps absent old hooks and allocation-mode hooks explicitly unavailable', () => {
    const absent = observeGraphicsPackCache(null);
    const cache = new CacheFixture();
    const disabled = observeGraphicsPackCache(cache, false);

    expect(Object.values(absent.read()).every(value => value === null)).toBe(true);
    expect(absent.availability()).toContain('unavailable');
    expect(disabled.availability()).toBe('disabled during sampled allocation to preserve existing attribution');
    expect(Object.hasOwn(cache, 'get')).toBe(false);
    expect(graphicsPackCacheDelta(disabled.read(), disabled.read())).toEqual(disabled.read());
    absent.restore();
    disabled.restore();
  });
});
