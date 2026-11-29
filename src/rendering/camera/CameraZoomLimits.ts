import { clamp } from '#math/utils';

import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';
import { requireFinite } from './cameraBehaviorMath';

/** Clamp the camera zoom. Place before world bounds so they use the clamped zoom. */
export class CameraZoomLimits implements CameraBehavior {
  public readonly phase = 'constraint';
  public readonly create: () => CameraBehaviorApply;

  public constructor(min: number, max: number) {
    requireFinite(min, 'minimum zoom', 0.0001);
    requireFinite(max, 'maximum zoom', min);

    const apply: CameraBehaviorApply = pose => {
      pose.zoom = clamp(pose.zoom, min, max);
    };

    this.create = () => apply;
    Object.freeze(this);
  }
}
