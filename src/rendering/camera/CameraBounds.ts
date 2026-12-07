import type { Rectangle } from '#math/Rectangle';
import { clamp, degreesToRadians } from '#math/utils';

import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';
import { requireFinite } from './cameraBehaviorMath';

const boundedCenter = (center: number, start: number, end: number, extent: number): number => {
  const min = start + extent;
  const max = end - extent;

  return min <= max ? clamp(center, min, max) : start / 2 + end / 2;
};

/**
 * Keep the rotated visible area inside a fixed world rectangle. An axis centers when the view is too large to fit.
 * The constructor snapshots the rectangle.
 */
export class CameraBounds implements CameraBehavior {
  public readonly phase = 'constraint';
  public readonly create: () => CameraBehaviorApply;

  public constructor(bounds: Pick<Rectangle, 'x' | 'y' | 'width' | 'height'>) {
    const { x, y, width: boundsWidth, height: boundsHeight } = bounds;

    requireFinite(x, 'bounds x');
    requireFinite(y, 'bounds y');
    requireFinite(boundsWidth, 'bounds width', 0);
    requireFinite(boundsHeight, 'bounds height', 0);
    const right = x + boundsWidth;
    const bottom = y + boundsHeight;

    const apply: CameraBehaviorApply = (pose, { width, height }) => {
      const radians = degreesToRadians(pose.rotation);
      const cos = Math.abs(Math.cos(radians));
      const sin = Math.abs(Math.sin(radians));
      const halfWidth = (width * cos + height * sin) / (2 * pose.zoom);
      const halfHeight = (width * sin + height * cos) / (2 * pose.zoom);

      pose.x = boundedCenter(pose.x, x, right, halfWidth);
      pose.y = boundedCenter(pose.y, y, bottom, halfHeight);
    };

    this.create = () => apply;
    Object.freeze(this);
  }
}
