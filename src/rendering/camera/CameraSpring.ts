import { TAU } from '#math/utils';

import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';
import { closestAngle, poseKeys, requireFinite } from './cameraBehaviorMath';
import type { CameraState } from './CameraState';

/** Move toward the desired pose with a critically damped spring at the given frequency in Hz. */
export class CameraSpring implements CameraBehavior {
  public readonly phase = 'motion';
  private readonly _rate: number;

  public constructor(frequency: number) {
    requireFinite(frequency * TAU, 'spring angular frequency', Number.MIN_VALUE);
    this._rate = frequency * TAU;

    Object.freeze(this);
  }

  public readonly create = (): CameraBehaviorApply => {
    const rate = this._rate;
    const velocity: CameraState = { x: 0, y: 0, rotation: 0, zoom: 0 };

    return (pose, { base, delta }) => {
      const t = rate * delta;
      const decay = Math.exp(-t);

      for (const key of poseKeys) {
        if (decay === 0) {
          velocity[key] = 0;

          continue;
        }

        const start = base[key];
        const end = key === 'rotation' ? closestAngle(start, pose.rotation) : pose[key];
        const error = start - end;
        const movement = velocity[key] * delta;

        // Closed-form critical damping keeps the same trajectory when a fixed goal's time step is subdivided.
        pose[key] = end + (error * (1 + t) + movement) * decay;
        velocity[key] = (velocity[key] * (1 - t) - rate * error * t) * decay;
      }

      if (pose.zoom < 0.0001) {
        pose.zoom = 0.0001;
        velocity.zoom = 0;
      }
    };
  };
}
