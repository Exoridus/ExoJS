import { MotionWarp3D, SpatialAnimationClip } from '@codexo/exojs/animation';
import { Vector3 } from '@codexo/exojs/math';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { expect, it } from 'vitest';

const clip = new SpatialAnimationClip({
  channels: [{ nodeIndex: 1, path: 'translation', itemSize: 3, times: [0, 1], values: [2, 0, 0, 3, 0, 0] }],
});
const limits = { begin: 0.25, end: 0.75, maxCorrection: 1, maxCorrectionSpeed: 2, maxSpeed: 6, maxYaw: 1, maxYawSpeed: 2 };

it('warps from a frozen basis without accumulating samples, preserving lead and tail', () => {
  const parent = new Node3D().setScale(2);
  const warp = new MotionWarp3D(clip, 1, limits, parent.getWorldMatrix());
  parent.setScale(4);
  const start = new Vector3(1);
  const end = new Vector3(3.5);
  const path = warp.match(start, end, -0.5)!;
  start.x = end.x = 9;

  for (const time of [0.5, 1, 0.1, 0.5, 0.9]) {
    const f = time <= 0.25 ? 0 : time >= 0.75 ? 1 : 0.5;
    expect(path.position(time).x).toBeCloseTo(1 + time * 2 + f * 0.5, 8);
    expect(path.yaw(time)).toBeCloseTo(-0.5 * f, 8);
  }

  expect(path.correction).toBeCloseTo(0.5);
  expect(() => path.position(-1)).toThrow();
  expect(() => path.yaw(NaN)).toThrow();
  expect(warp.match(new Vector3(), new Vector3(2.8))).toBeNull();
  expect(warp.match(new Vector3(), new Vector3(2), 0.8)).toBeNull();
  expect(warp.match(new Vector3(), new Vector3(NaN))).toBeNull();
  expect(() => new MotionWarp3D(clip, 0, limits)).toThrow();
  expect(() => new MotionWarp3D(clip, 1, { ...limits, end: 1.1 })).toThrow();
});
