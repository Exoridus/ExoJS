import { degreesToRadians } from '#math/utils';

import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';

/** Place the framed point at normalized viewport coordinates, measured from the top left. */
export class CameraScreenAnchor implements CameraBehavior {
  public readonly phase = 'framing';
  public readonly create: () => CameraBehaviorApply;

  public constructor(x: number, y: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
      throw new RangeError('Camera screen anchor coordinates must be within [0, 1].');
    }

    const apply: CameraBehaviorApply = (pose, { target, width, height }) => {
      if (target === null) {
        return;
      }

      const radians = degreesToRadians(pose.rotation);
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      const dx = ((x - 0.5) * width) / pose.zoom;
      const dy = ((y - 0.5) * height) / pose.zoom;

      pose.x -= dx * cos - dy * sin;
      pose.y -= dx * sin + dy * cos;
    };

    this.create = () => apply;
    Object.freeze(this);
  }
}
