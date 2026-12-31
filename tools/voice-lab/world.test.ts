import assert from 'node:assert/strict';
import test from 'node:test';
import { World } from './world.ts';

test('admission binds once and expires on removal, stale ownership cannot be recycled', () => {
  const world = new World();
  const key = world.spawn('A', 'one', 120, 180);
  const old = world.issue(key),
    ticket = world.issue(key);
  assert.equal(world.redeem(old), undefined);
  assert.equal(world.redeem(ticket), key);
  assert.equal(world.redeem(ticket), undefined);
  const unspent = world.issue(key);
  world.remove(key);
  assert.notEqual(world.spawn('A', 'one', 120, 180), key);
  assert.equal(world.redeem(unspent), undefined);
  assert.equal(world.read(key), undefined);
});

test('server controls movement and limits visible state', () => {
  const world = new World();
  const key = world.spawn('A', 'one', 120, 180);
  const other = world.spawn('B', 'two', 130, 180);
  assert.equal(world.visible(key).length, 2);
  world.set(other, { hidden: true });
  assert.equal(world.visible(key).length, 1);
  world.set(other, { hidden: false, room: 'other' });
  assert.equal(world.visible(key).length, 1);
  assert.throws(() => world.steer(key, { x: Infinity, y: 0 }));
  world.steer(key, { x: 4000, y: 180 });
  world.advance(50);
  assert.equal(world.read(key)?.x, 128);
});

test('delegated buoys lose their grants when the controlling pilot loses publishing access', () => {
  const world = new World();
  const owner = world.spawn('A', 'one', 120, 180);
  const buoy = world.spawn('Buoy', 'two', 150, 180, owner);
  assert.equal(world.redeem(world.issue(buoy)), buoy);
  for (const patch of [{ hidden: true }, { publish: false }, { room: 'away' }]) {
    const pending = world.issue(buoy);
    world.set(owner, patch);
    assert.equal(world.read(buoy)?.publish, false);
    assert.throws(() => world.issue(buoy));
    world.set(owner, { hidden: false, publish: true, room: 'inlet' });
    assert.equal(world.redeem(pending), undefined);
    assert.equal(world.read(buoy)?.publish, true);
  }
  world.remove(owner);
  assert.throws(() => world.issue(buoy));
});
