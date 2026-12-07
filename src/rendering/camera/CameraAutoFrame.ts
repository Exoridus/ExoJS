import { clamp, degreesToRadians } from '#math/utils';

import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';
import { requireFinite } from './cameraBehaviorMath';

/**
 * Fit all available targets around the framed center. Padding is in world units on each side and defaults to zero.
 * The zoom cap avoids magnifying tightly grouped targets without limit. Defaults to `1`.
 */
export class CameraAutoFrame implements CameraBehavior {
  public readonly phase = 'framing';
  public readonly create: () => CameraBehaviorApply;

  public constructor(padding?: number, maxZoom?: number) {
    padding = padding === undefined ? 0 : padding;
    maxZoom = maxZoom === undefined ? 1 : maxZoom;
    requireFinite(padding, 'frame padding', 0);
    requireFinite(maxZoom, 'frame zoom cap', 0.0001);

    const apply: CameraBehaviorApply = (pose, { targets, width, height }) => {
      if (targets.length === 0 || width <= 0 || height <= 0) {
        return;
      }

      const radians = degreesToRadians(pose.rotation);
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      let extentX = 0;
      let extentY = 0;

      for (const target of targets) {
        const dx = target.x - pose.x;
        const dy = target.y - pose.y;

        extentX = Math.max(extentX, Math.abs(dx * cos + dy * sin));
        extentY = Math.max(extentY, Math.abs(-dx * sin + dy * cos));
      }

      pose.zoom = clamp(Math.min(width / (2 * (extentX + padding)), height / (2 * (extentY + padding))), 0.0001, maxZoom);
    };

    this.create = () => apply;
    Object.freeze(this);
  }
}
