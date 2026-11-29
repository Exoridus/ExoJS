import type { Seconds } from '#core/units';

import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';
import { closestAngle, poseKeys, requireFinite } from './cameraBehaviorMath';

/** Close half the difference to a stationary desired pose after each half-life. A zero half-life snaps. */
export class CameraDamping implements CameraBehavior {
  public readonly phase = 'motion';
  public readonly create: () => CameraBehaviorApply;

  public constructor(halfLife: Seconds) {
    requireFinite(halfLife, 'damping half-life', 0);

    const apply: CameraBehaviorApply = (pose, { base, delta }) => {
      if (halfLife === 0) {
        return;
      }

      const alpha = -Math.expm1((-Math.LN2 * delta) / halfLife);

      for (const key of poseKeys) {
        const start = base[key];
        const end = key === 'rotation' ? closestAngle(start, pose.rotation) : pose[key];

        pose[key] = start + (end - start) * alpha;
      }
    };

    this.create = () => apply;
    Object.freeze(this);
  }
}
