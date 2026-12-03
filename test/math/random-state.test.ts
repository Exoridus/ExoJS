import { Random } from '#math/Random';

const state = () => ({ algorithm: 'xoshiro128**', version: 1, seed: 42, words: [1, 2, 3, 4], value: -7 });

describe('Random state persistence', () => {
  test('continues the same stream after an independent JSON save and load', () => {
    const original = new Random(123456);

    for (let i = 0; i < 37; i++) {
      original.next(-100, 200);
    }

    const snapshot = original.captureState();
    const saved: unknown = JSON.parse(JSON.stringify(snapshot));
    const restored = new Random(1);

    expect(restored.restoreState(saved)).toBe(restored);
    expect(restored.seed).toBe(123456);
    expect(restored.value).toBe(original.value);

    for (let i = 0; i < 512; i++) {
      expect(restored.next(-17, 83)).toBe(original.next(-17, 83));
    }

    restored.reset();
    const seeded = new Random(123456);

    expect(restored.value).toBe(0);
    expect(restored.next()).toBe(seeded.next());
  });

  test('restores authored words with the documented xoshiro128** output', () => {
    const random = new Random().restoreState(state());

    expect(random.value).toBe(-7);
    expect(random.next()).toBe(11520 / 2 ** 32);
    expect(random.captureState().words).toEqual([7, 0, 1026, 12288]);
  });

  test('snapshots and restored arrays never alias a live stream', () => {
    const random = new Random(27);
    const first = random.captureState();
    const second = random.captureState();
    const reference = new Random().restoreState(second);

    expect(first).not.toBe(second);
    expect(first.words).not.toBe(second.words);
    Reflect.set(first.words, '0', 0);
    expect(random.next()).toBe(reference.next());

    const input = state();
    const restored = new Random().restoreState(input);

    input.words.fill(0);
    expect(restored.next()).toBe(11520 / 2 ** 32);
  });

  test.each([
    null,
    undefined,
    4,
    'state',
    [],
    {},
    { ...state(), algorithm: 'other' },
    { ...state(), version: 2 },
    { ...state(), seed: '42' },
    { ...state(), seed: Number.NaN },
    { ...state(), seed: Infinity },
    { ...state(), value: undefined },
    { ...state(), value: '0' },
    { ...state(), value: Number.NaN },
    { ...state(), value: -Infinity },
    { ...state(), words: new Uint32Array([1, 2, 3, 4]) },
    { ...state(), words: [1, 2, 3] },
    { ...state(), words: [1, 2, 3, 4, 5] },
    { ...state(), words: [0, 0, 0, 0] },
    { ...state(), words: [1, 2, 3, -1] },
    { ...state(), words: [1, 2, 3, 2 ** 32] },
    { ...state(), words: [1, 2, 3, 0.1] },
    { ...state(), words: [1, 2, 3, Number.NaN] },
    { ...state(), words: [1, 2, 3, '4'] },
    { ...state(), words: [1, 2, 3, undefined] },
  ])('rejects malformed state atomically: %j', invalid => {
    const random = new Random(91);

    random.next(100, 200);
    const before = random.captureState();

    expect(() => random.restoreState(invalid)).toThrow(expect.objectContaining({ name: 'RandomStateError' }));
    expect(random.captureState()).toEqual(before);
    expect(random.next()).toBe(new Random().restoreState(before).next());
  });

  test('reads all external fields before publishing any part of the state', () => {
    const random = new Random(73);
    const before = random.captureState();
    const failure = new Error('unreadable saved word');
    const words = [1, 2, 3, 4];

    Object.defineProperty(words, 3, {
      get: () => {
        throw failure;
      },
    });

    expect(() => random.restoreState({ ...state(), words })).toThrow(failure);
    expect(random.captureState()).toEqual(before);
  });

  test('snapshots external words once before validating and copying them', () => {
    const words = [1, 2, 3, 4];
    let reads = 0;

    Object.defineProperty(words, 0, { get: () => (++reads === 1 ? 1 : 0) });
    const random = new Random().restoreState({ ...state(), words });

    expect(reads).toBe(1);
    expect(random.captureState().words).toEqual([1, 2, 3, 4]);
  });

  test.each([Number.NaN, Infinity, -Infinity])('preserves legacy seed behavior but rejects a nonfinite snapshot seed: %s', seed => {
    const random = new Random(seed);

    expect(random.next()).toBe(new Random(0).next());
    expect(() => random.captureState()).toThrow(expect.objectContaining({ name: 'RandomStateError' }));
    expect(random.seed).toBe(seed);
  });

  test('rejects nonfinite last values without changing existing range behavior', () => {
    const random = new Random(2);

    expect(random.next(Infinity, Infinity)).toBeNaN();
    expect(() => random.captureState()).toThrow(expect.objectContaining({ name: 'RandomStateError' }));
    random.next();
    expect(() => random.captureState()).not.toThrow();
  });

  test.each([0, -42, 0.5, 2 ** 40 + 3])('preserves finite seed/reset semantics for %s', seed => {
    const random = new Random(seed);

    random.next();
    const restored = new Random().restoreState(JSON.parse(JSON.stringify(random.captureState())));

    expect(restored.seed).toBe(seed);
    expect(restored.next()).toBe(random.next());
    restored.reset();
    expect(restored.next()).toBe(new Random(seed).next());
  });
});
