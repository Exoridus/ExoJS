import { clamp, degreesToRadians } from '#math/utils';

import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';
import { requireFinite } from './cameraBehaviorMath';

/** Keep the framed point inside a centered rectangle sized in unzoomed view units. */
export class CameraDeadZone implements CameraBehavior {
  public readonly phase = 'framing';
  public readonly create: () => CameraBehaviorApply;

  public constructor(width: number, height: number) {
    requireFinite(width, 'dead zone width', 0);
    requireFinite(height, 'dead zone height', 0);

    const apply: CameraBehaviorApply = (pose, { target, base }) => {
      if (target === null) {
        return;
      }

      const radians = degreesToRadians(pose.rotation);
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      const halfWidth = width / (2 * pose.zoom);
      const halfHeight = height / (2 * pose.zoom);
      const dx = pose.x - base.x;
      const dy = pose.y - base.y;
      const screenX = dx * cos + dy * sin;
      const screenY = -dx * sin + dy * cos;
      const excessX = screenX - clamp(screenX, -halfWidth, halfWidth);
      const excessY = screenY - clamp(screenY, -halfHeight, halfHeight);

      pose.x = base.x + excessX * cos - excessY * sin;
      pose.y = base.y + excessX * sin + excessY * cos;
    };

    this.create = () => apply;
    Object.freeze(this);
  }
}
