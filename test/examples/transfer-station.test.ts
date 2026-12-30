import { expect, it } from 'vitest';

import { TransferStation } from '../../examples/shared/transfer';

it('carries both loads through repeated reversals and releases the rider for a jump', () => {
  const rig = new TransferStation();
  let peak = 0,
    travel = 0,
    low = 0,
    high = 0,
    ground = 0;

  for (let i = 0; i < 600; i++) {
    if (i === 90) {
      rig.jump();
    }

    rig.step(1 / 60);
    const { belt, rider, cargo } = rig;

    if (rider.groundBody === belt) {
      ground++;
    }

    peak = Math.max(peak, rider.position.y - belt.position.y);
    low = Math.min(low, belt.position.x);
    high = Math.max(high, belt.position.x);
    travel = Math.max(travel, cargo.position.x - belt.position.x - 0.65);
    expect(cargo.position.y - belt.position.y).toBeCloseTo(0.38, 1);
    expect(Math.abs(belt.rotation.z)).toBeLessThan(0.005);
    expect(rider.stuck).toBe(false);
  }

  expect(ground).toBeGreaterThan(545);
  expect(peak).toBeGreaterThan(0.67);
  expect(low).toBeLessThan(-0.7);
  expect(high).toBeGreaterThan(0.7);
  expect(travel).toBeGreaterThan(0.5);
  rig.world.destroy();
});
