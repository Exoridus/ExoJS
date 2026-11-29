import type { Seconds } from '#core/units';

import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';
import { requireFinite } from './cameraBehaviorMath';

/** Predict the target's future position from consecutive samples. Omit the distance to leave the world-space lead uncapped. */
export class CameraLookAhead implements CameraBehavior {
  public readonly phase = 'framing';
  private readonly _duration: Seconds;
  private readonly _maxDistance: number;

  public constructor(duration: Seconds, maxDistance?: number) {
    maxDistance = maxDistance === undefined ? Infinity : maxDistance;
    requireFinite(duration, 'look-ahead duration', 0);

    if (maxDistance !== Infinity) {
      requireFinite(maxDistance, 'look-ahead distance', 0);
    }

    this._duration = duration;
    this._maxDistance = maxDistance;
    Object.freeze(this);
  }

  public readonly create = (): CameraBehaviorApply => {
    const duration = this._duration;
    const maxDistance = this._maxDistance;

    let previousX = 0;
    let previousY = 0;
    let hasSample = false;

    return (pose, { target, delta }) => {
      if (target === null) {
        hasSample = false;

        return;
      }

      if (hasSample && delta > 0) {
        const dx = target.x - previousX;
        const dy = target.y - previousY;
        const distance = Math.hypot(dx, dy);

        if (distance > 0) {
          const factor = Math.min(duration / delta, maxDistance / distance);

          pose.x += dx * factor;
          pose.y += dy * factor;
        }
      }

      previousX = target.x;
      previousY = target.y;
      hasSample = true;
    };
  };
}
