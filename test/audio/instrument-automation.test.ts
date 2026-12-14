import { InstrumentAutomation } from '#audio/InstrumentAutomation';

const referenceIntegral = (curve: InstrumentAutomation, from: number, to: number, origin: number, quantum: number): number => {
  let total = 0;
  let cursor = from;

  while (cursor < to - 1e-12) {
    const block = Math.floor((origin + cursor) / quantum + 1e-10);
    const end = Math.min(to, (block + 1) * quantum - origin);
    total += (end - cursor) * curve.valueAt(block * quantum - origin);
    cursor = end;
  }

  return total;
};

test.each([44100, 48000, 96000])('integrates a native k-rate pitch curve at %i Hz without stepping through render quanta', sampleRate => {
  const curve = new InstrumentAutomation(1);
  curve.schedule(2, 0.1, 0.17, 0);
  curve.schedule(0.5, 0.23, 0.08, 0);
  curve.schedule(1.25, 0.5, 0, 0);
  const quantum = 128 / sampleRate;

  for (const origin of [0, 0.12345, 0.75]) {
    for (const [from, to] of [
      [0, 0.9],
      [0.19, 0.63],
      [0.3, 0.31],
      [0.51, 2],
    ]) {
      expect(curve.integral(from!, to!, origin, quantum)).toBeCloseTo(referenceIntegral(curve, from!, to!, origin, quantum), 10);
    }
  }
});

test('preserves the ramp before a replacement and cancels future targets only for that parameter', () => {
  const curve = new InstrumentAutomation(1);
  curve.schedule(2, 0.1, 0.2, 0);
  curve.schedule(5, 0.8, 0.2, 0);
  curve.schedule(0.5, 0.2, 0.1, 0);
  expect(curve.valueAt(0.15)).toBeCloseTo(1.25);
  expect(curve.valueAt(0.2)).toBeCloseTo(1.5);
  expect(curve.valueAt(0.25)).toBeCloseTo(1);
  expect(curve.valueAt(10)).toBe(0.5);
});

test('bounds future automation while pruning already rendered controller traffic', () => {
  const future = new InstrumentAutomation(1);

  for (let index = 0; index < 128; index++) {
    future.schedule(index % 2, index + 1, 0.01, 0);
  }

  expect(() => future.schedule(1, 130, 0, 0)).toThrow(/128/);
  const live = new InstrumentAutomation(1);

  for (let index = 0; index < 1000; index++) {
    live.schedule(index % 2, index / 100, 0.01, index / 100 - 0.01);
  }

  expect(live.valueAt(10)).toBe(1);
});
