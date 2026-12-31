import type { NetworkCodec } from '@codexo/exojs/network';

import type { SessionOptions, SessionSchema } from '../../src/types.ts';

export type Point = [number, number];
const codec = <T>(valid: (value: unknown) => boolean): NetworkCodec<T> => ({
  encode: value => value,
  decode: value => {
    if (!valid(value)) {
      throw new Error('Invalid value');
    }

    return value as T;
  },
});
export const point = codec<Point>(v => Array.isArray(v) && v.length === 2 && v.every(n => Number.isFinite(n) && n >= 0 && n <= 1));
export const schema: SessionSchema<number, Point, number[]> = {
  version: 1,
  intent: codec<number>(v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 64),
  sample: point,
  view: codec<number[]>(v => Array.isArray(v) && v.length <= 64 && v.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 64)),
};
export const stars: Point[] = [
  [0.17, 0.54],
  [0.31, 0.29],
  [0.48, 0.46],
  [0.62, 0.21],
  [0.84, 0.37],
  [0.72, 0.59],
  [0.5, 0.67],
];
export const rules = (board: boolean): SessionOptions<number[], number, Point, number[]> => ({
  schema,
  state: schema.view,
  initial: board ? Array<number>(64).fill(0) : [0],
  admit: () => true,
  project: state => state,
  priority: (a, b) => (a.id === b.id ? undefined : 1),
  decide(state, _, n) {
    if (board) {
      state[n] = state[n] ? 0 : 1;

      return state;
    }

    if (n !== state[0]) {
      return;
    }

    return [(n + 1) % (stars.length + 1)];
  },
});
