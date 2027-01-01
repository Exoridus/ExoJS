import assert from 'node:assert/strict';
import test from 'node:test';
import { Rescue, routes, sail } from './mission.ts';
import { schema } from './session.ts';
import { VoiceTickets } from './VoiceTickets.ts';
import { World } from './world.ts';

test('a different pilot must hold each relay and only the active lead can restart', () => {
  const sea = new World();
  const a = sea.spawn('Kite', 'A', 300, 300),
    b = sea.spawn('Gull', 'B', 320, 400);
  const rescue = new Rescue();
  for (const [i, [lead, wing]] of routes.entries()) {
    sea.set(a, lead);
    sea.set(b, wing);
    for (let n = 0; n < 45; n++) rescue.advance([sea.read(a)!]);
    assert.equal(rescue.stage, i);
    for (let n = 0; n < 39; n++) rescue.advance(sea.visible(a));
    assert.equal(rescue.stage, i);
    rescue.advance(sea.visible(a));
    assert.equal(rescue.stage, i + 1);
    assert.equal(rescue.restart(b, sea.visible(a)), false);
  }
  assert.equal(rescue.restart(a, sea.visible(a)), true);
  assert.equal(rescue.stage, 0);
});

test('rejects invalid targets and predicts the same bounded step as the authority', () => {
  const sea = new World();
  const key = sea.spawn('A', 'crew', 110, 150);
  for (const bad of [[1, 950, 44], [1, Infinity, 200], [-1, 240, 240], [1, 220, 220, key], { key, x: 0, y: 0 }])
    assert.throws(() => schema.sample.decode(bad));
  const destination = { x: 550, y: 395 };
  const predicted = sail(sea.read(key)!, destination, 3);
  sea.steer(key, destination);
  for (let n = 0; n < 3; n++) sea.advance(50);
  const actual = sea.read(key)!;
  assert.ok(Math.hypot(actual.x - predicted.x, actual.y - predicted.y) < 1e-8);
});

test('one-use tickets stay within capacity and cannot follow a move to a new room', () => {
  const sea = new World();
  const a = sea.spawn('A', 'crew', 80, 80),
    b = sea.spawn('B', 'crew', 90, 90);
  const tickets = new VoiceTickets(key => sea.read(key), 1);
  const grant = tickets.issue(a);
  assert.throws(() => tickets.issue(b));
  sea.set(a, { room: 'away' });
  assert.equal(tickets.redeem(grant), undefined);
  const other = tickets.issue(b);
  tickets.revoke(b);
  assert.equal(tickets.redeem(other), undefined);
});
