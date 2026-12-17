import { expect, it } from 'vitest';

import { Body } from '../../src/3d/Body';
import { Manifold } from '../../src/3d/Manifold';
import { ContactScratch, Pair } from '../../src/3d/Pair';
import { sphere } from './fixtures';

it('keeps witness identity through reordering and rejects recycled surface patches', () => {
  const a = new Body({ shape: sphere(1) }),
    b = new Body({ shape: sphere(1) });
  const pair = new Pair(a, b);
  const scratch = new ContactScratch();
  const m = new Manifold();
  m.normal.set(0, 1, 0);

  const prepare = (first: number, second: number) => {
    m.count = 0;
    m.point(0.01, first).set(first, 0, 0);
    m.point(0.01, second).set(second, 0, 0);
    pair.capture(m);
    pair.prepare(1 / 60, 1, scratch);
  };

  prepare(0, 1);
  const id = pair.points[0]!.id;
  pair.points[0]!.normal.impulse = 4;
  prepare(1, 0);
  expect(pair.points[1]!.id).toBe(id);
  expect(pair.points[1]!.normal.impulse).toBe(4);
  expect(pair.points[1]!.triangle).toBe(0);
  const base = new Pair(a, b);
  base.patches = [pair];
  base.patchCount = 1;
  base.invalidate();
  prepare(0, 1);
  expect(pair.points[0]!.id).not.toBe(id);
  expect(pair.points[0]!.normal.impulse).toBe(0);
});
