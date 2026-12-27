import assert from 'node:assert/strict';
import test from 'node:test';
import { type Member, select } from './relevance.ts';

const member = (key: string, x = 0): Member => ({
  key,
  x,
  y: 0,
  room: 'a',
  team: 'one',
  teamOnly: false,
  hidden: false,
  listen: true,
  publish: true,
});
const a = member('a', -1);
const b = member('b', 199);
const pair = select([a, b], new Map());

test('hysteresis spans grid boundaries and has a hard outer limit', () => {
  assert.deepEqual([...pair.get('a')!], ['b']);
  const edge = { ...b, x: 229 };
  assert.equal(select([a, edge], new Map()).get('a')!.size, 0);
  assert.equal(select([a, edge], pair).get('a')!.size, 1);
  assert.equal(select([a, { ...edge, x: 229.1 }], pair).get('a')!.size, 0);
  assert.equal(select([a, { ...b, y: NaN }], pair).get('a')!.size, 0);
});
test('policy changes drop retained edges without waiting for the admission budget', () => {
  for (const deny of [{ room: 'elsewhere' }, { hidden: true }, { teamOnly: true, team: 'two' }, { publish: false }]) {
    assert.equal(select([a, { ...b, ...deny }], pair).get('a')!.size, 0);
  }
  assert.equal(select([{ ...a, listen: false }, b], pair).get('a')!.size, 0);
  assert.equal(select([a, b], pair, () => false).get('a')!.size, 0);
  assert.throws(() => select([a, a], pair));
});
test('deterministic ties, sticky cap, bounded additions and immediate removal', () => {
  const all = [a, ...Array.from('fedcba'.slice(0, 5), k => member(k))];
  const first = select(all, new Map());
  assert.deepEqual([...first.get('a')!], ['b', 'c']);
  const full = select(all.reverse(), first);
  assert.deepEqual([...full.get('a')!], ['b', 'c', 'd', 'e']);
  assert.deepEqual([...select([...all, member('g', -1)], full).get('a')!], ['b', 'c', 'd', 'e']);
  assert.equal(select(all, full, () => false).get('a')!.size, 0);
});
