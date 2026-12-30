import { StreamingBudget } from '@codexo/exojs/assets/streaming';

const mb = 1_000_000;
const geometry = { kind: 'geometry', bytes: 6 * mb } as const;
const texture = { kind: 'texture', bytes: 2 * mb } as const;

describe('shared streaming admission', () => {
  test('6+2 -> 2+6 refuses both the 12 MB intermediate and the overlapping allocation', () => {
    const budget = new StreamingBudget(8 * mb);
    const oldTexture = budget.retain(6 * mb)!;
    const oldGeometry = budget.retain(2 * mb)!;
    const up = budget.request({ ...geometry, priority: 7 });
    const down = budget.request(texture);
    expect(oldTexture.bytes + geometry.bytes).toBe(12 * mb);
    expect(budget.reserve()).toBeNull();
    expect(up.deferredBy).toBe('memory');
    expect(down.deferredBy).toBe('memory');
    // Explicit owner eviction to a pre-existing fallback. No credit for promised frees.
    oldTexture.release();
    down.cancel();
    const low = budget.retain(2 * mb)!;
    expect(budget.reserve()).toBeNull();
    oldGeometry.release();
    expect(budget.reserve()).toBe(up);
    expect(budget.reservedBytes).toBe(6 * mb);
    expect(budget.retain(1)).toBeNull();
    expect(up.begin()).toBe(true);
    expect(up.begin()).toBe(false);
    expect(budget.reservedBytes).toBe(0);
    expect(budget.inFlightBytes).toBe(6 * mb);
    const high = up.commit(6 * mb)!;
    expect(up.commit(6 * mb)).toBeNull();
    up.finish();
    expect(budget.residentBytes).toBe(8 * mb);
    expect(budget.peakBytes).toBe(8 * mb);
    high.release();
    high.release();
    low.release();
    expect(budget.residentBytes).toBe(0);
  });

  test('charges old and new plus staging until a measured replacement is ready', () => {
    const budget = new StreamingBudget(9 * mb, mb);
    const old = budget.retain(2 * mb)!;
    const job = budget.request({ ...geometry, temporaryBytes: mb, uploadBytes: mb, prepareMs: 1 });
    expect(budget.reserve(0.9)).toBeNull();
    expect(job.deferredBy).toBe('cpu');
    expect(budget.reserve(1)).toBe(job);
    expect(job.commit(1)).toBeNull();
    job.begin();
    expect(budget.inFlightBytes).toBe(7 * mb);
    expect(job.commit(6 * mb + 1)).toBeNull();
    expect(job.commit(mb, mb + 1)).toBeNull();
    expect(budget.residentBytes).toBe(old.bytes);
    const replacement = job.commit(5 * mb, mb)!;
    expect(budget.inFlightBytes).toBe(0);
    expect(budget.residentBytes).toBe(7 * mb);
    old.release();
    expect(budget.residentBytes).toBe(replacement.bytes);
    expect(budget.peakBytes).toBe(9 * mb);
  });

  test('aborted work cannot activate and keeps its charge until cleanup settles', () => {
    const budget = new StreamingBudget(8 * mb);
    const owner = new AbortController();
    const job = budget.request({ ...geometry, signal: owner.signal });
    const next = budget.request(texture);
    budget.reserve()!.begin();
    owner.abort();
    expect(job.signal.aborted).toBe(true);
    expect(job.state).toBe('cancelling');
    expect(job.commit(1)).toBeNull();
    expect(budget.reserve()).toBeNull();
    expect(next.deferredBy).toBe('busy');
    expect(budget.inFlightBytes).toBe(6 * mb);
    job.finish();
    expect(budget.reserve()).toBe(next);
    job.finish();
    expect(budget.reservedBytes).toBe(2 * mb);
    next.cancel();
    expect(budget.reservedBytes).toBe(0);
    expect(next.begin()).toBe(false);
    expect(budget.request({ ...texture, signal: owner.signal }).state).toBe('cancelled');
    expect(budget.deferred).toBe(0);
  });

  test('checks the owner even before its abort event reaches the ticket', () => {
    const budget = new StreamingBudget(8 * mb);
    const owner = new AbortController();
    const publish = vi.fn(() => job.commit(1));
    owner.signal.addEventListener('abort', publish);
    const job = budget.request({ ...geometry, signal: owner.signal });
    budget.reserve()!.begin();
    owner.abort();
    expect(publish).toHaveReturnedWith(null);
    job.finish();
    expect(budget.residentBytes).toBe(0);
  });

  test('cleanup after a failed decode preserves the old owner and permits a retry', () => {
    const budget = new StreamingBudget(8 * mb);
    const old = budget.retain(2 * mb)!;

    for (let i = 0; i < 2; i++) {
      const job = budget.request(geometry);
      expect(budget.reserve()).toBe(job);
      job.begin();
      job.finish();
      expect(job.state).toBe('cancelled');
      expect(budget.inFlightBytes).toBe(0);
      expect(budget.residentBytes).toBe(old.bytes);
    }
  });

  test('destruction closes admission before abort handlers run and allows clean restoration', () => {
    const budget = new StreamingBudget(8 * mb);
    const old = budget.retain(1)!;
    const a = budget.request(texture);
    const b = budget.request(geometry);
    budget.reserve();
    let reentered = false;
    a.signal.addEventListener('abort', () => {
      reentered = budget.reserve() !== null;
    });
    budget.destroy();
    budget.destroy();
    expect(reentered).toBe(false);
    expect(b.state).toBe('cancelled');
    expect(budget.residentBytes).toBe(1);
    expect(budget.retain(1)).toBeNull();
    expect(() => budget.request(texture)).toThrow();
    old.release();
    const restored = new StreamingBudget(8 * mb);
    const next = restored.request(texture);
    restored.reserve();
    expect(next.begin()).toBe(true);
    expect(a.commit(1)).toBeNull();
    expect(restored.inFlightBytes).toBe(texture.bytes);
  });

  test('skips non-fitting requests and ages eligible work against sustained priority 7 demand', () => {
    const budget = new StreamingBudget(6 * mb);
    const base = budget.retain(1)!;
    const large = budget.request({ ...geometry, priority: 7 });
    const low = budget.request(texture);

    for (let i = 0; i < 7; i++) {
      const urgent = budget.request({ ...texture, priority: 7 });
      expect(budget.reserve()).toBe(urgent);
      urgent.cancel();
    }

    budget.request({ ...texture, priority: 7 });
    expect(budget.reserve()).toBe(low);
    low.cancel();
    base.release();
    expect(budget.reserve()).toBe(large);
  });

  test('bounds queues and rejects invalid costs before touching the ledger', () => {
    const budget = new StreamingBudget(6 * mb, 8);

    for (const bytes of [NaN, -1, 0, 0.1, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => budget.retain(bytes)).toThrow(RangeError);
      expect(() => budget.request({ ...texture, bytes })).toThrow(RangeError);
    }

    expect(() => budget.request({ ...geometry, temporaryBytes: 1 })).toThrow(RangeError);
    expect(() => budget.request({ ...geometry, uploadBytes: 9 })).toThrow(RangeError);
    expect(() => budget.request({ ...geometry, priority: 8 })).toThrow(RangeError);
    expect(() => budget.reserve(NaN)).toThrow(RangeError);

    for (let i = 0; i < 64; i++) {
      budget.request(texture);
    }

    expect(() => budget.request(texture)).toThrow(RangeError);
    budget.destroy();
    expect(budget.deferred).toBe(0);
    expect(budget.peakBytes).toBe(0);
  });
});
