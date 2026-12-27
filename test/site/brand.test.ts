import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import forms from '../../site/src/brand/letterforms.json';
import paths from '../../site/src/brand/paths.json';

const file = (name: string) => readFileSync(resolve(import.meta.dirname, `../../site/public/${name}.svg`), 'utf8');
const drawings = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map(([, d]) => d);
const points = (d: string) => [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => [Number(x), Number(y)] as const);
const { back, upper, middle } = paths.mark;

describe('wordmark and mark', () => {
  it('uses one drawing for every ground', () => {
    const word = Object.values(paths.word.letters);

    for (const name of ['wordmark', 'wordmark-ExoJS', 'wordmark-ExoJS-mono']) {
      expect({ name, paths: drawings(file(`brand/${name}`)) }).toEqual({ name, paths: word });
    }

    expect(drawings(file('brand/mark'))).toEqual([back, upper, middle]);

    for (const name of ['favicon', 'brand/icon', 'brand/icon-dusk', 'brand/icon-mono']) {
      expect({ name, paths: drawings(file(name)).slice(1) }).toEqual({ name, paths: [back, upper, middle] });
    }
  });

  it('starts the word with the mark, unscaled, on the line of the other letters', () => {
    const mark = points(back + upper + middle);
    const first = points(paths.word.letters.E);
    const drop = (first[0]?.[1] ?? 0) - (mark[0]?.[1] ?? 0);
    expect(first).toEqual(mark.map(([x, y]) => [x, Number((y + drop).toFixed(3))]));
    const foot = (d: string) => Math.max(...points(d).map(([, y]) => y));
    expect(foot(paths.word.letters.E)).toBe(foot(paths.word.letters.x));
  });

  it('parts the bars of the x by the same seam above and below', () => {
    const [front = '', above = '', below = ''] = paths.word.letters.x.split(/(?<=Z)/);
    const [a = [0, 0], , , b = [0, 0]] = points(front);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const distance = ([x, y]: readonly [number, number], from: readonly [number, number]) =>
      Math.abs((x - from[0]) * (b[1] - a[1]) - (y - from[1]) * (b[0] - a[0])) / length;
    const right = points(front)[1] ?? a;

    for (const point of points(above).slice(1, 3)) {
      expect(distance(point, a)).toBeCloseTo(forms.wordmark.seam, 3);
    }

    for (const point of points(below).slice(2, 4)) {
      expect(distance(point, right)).toBeCloseTo(forms.wordmark.seam, 3);
    }
  });

  it('ends the S in the cut of the E', () => {
    const { S, J, E } = paths.word.letters;

    const has = (d: string, ...ends: Array<[number, number]>) => {
      for (const [x, y] of ends) {
        expect(d).toMatch(new RegExp(`[ML]${x} ${y}(?=[LAZ])`));
      }
    };

    // Tip and heel are one stratum apart, up and along, like on the arms of the E.
    has(E, [5, 1.15], [4, 2.15]);
    has(S, [20.25, 1.15], [19.25, 2.15], [17.1, 5.15], [16.1, 6.15]);
    // The foot of the S comes as close to the J as the curve allows, but not under it.
    expect(Math.min(...points(S).map(([x]) => x))).toBe(Math.max(...points(J).map(([x]) => x)));
  });

  it('keeps the mark on whole units, so a tile of 16 pixels stays sharp', () => {
    for (const value of points(back + upper + middle).flat()) {
      expect(Number.isInteger(value)).toBe(true);
    }

    // The gap that makes the shadow a letter is as wide as a stroke.
    const right = Math.max(
      ...points(back)
        .filter(([, y]) => y < 5)
        .map(([x]) => x),
    );
    expect(Math.min(...points(upper + middle).map(([x]) => x)) - right).toBe(forms.stroke);
  });

  it('cuts the foot of the standing E at the angle of the mark', () => {
    const slope = (d: string, from: number, to: number) => {
      const [a = [0, 0], b = [0, 0]] = [points(d)[from], points(d)[to]];

      return (b[1] - a[1]) / (b[0] - a[0]);
    };

    expect(slope(paths.scene.letters.E, 1, 2)).toBeCloseTo(slope(back, 3, 4));
  });
});
